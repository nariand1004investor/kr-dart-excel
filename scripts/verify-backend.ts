import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import ExcelJS from "exceljs";
import { NextRequest } from "next/server";

import { GET as searchGet } from "../src/app/api/search/route";
import { GET as financialsGet } from "../src/app/api/financials/route";
import { GET as exportGet } from "../src/app/api/export/route";
import { GET as quotaGet } from "../src/app/api/export/quota/route";
import {
  fetchSingleAccountAll,
  getListedCorps,
} from "../src/lib/dart/client";
import { normalizeAccountName } from "../src/lib/dart/normalizer";
import type { CorpItem, FinancialsResult } from "../src/lib/dart/types";
import {
  buildExcelFilename,
  buildFinancialsWorkbook,
} from "../src/lib/excel/builder";
import {
  DAILY_DOWNLOAD_LIMIT,
  QUOTA_COOKIE_NAME,
  consumeDownloadQuota,
  getDownloadQuota,
  getKstQuotaWindow,
  signQuotaCookieValue,
  verifyQuotaCookieValue,
} from "../src/lib/rate-limit/download-quota";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

async function callRouteJson<T>(
  handler: (req: NextRequest) => Promise<Response>,
  url: string
): Promise<{ status: number; body: T }> {
  const res = await handler(new NextRequest(url));
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function run() {
  console.log("=== [Check 0] 상장사 인덱스 및 /api/search 검증 ===");
  const corps = getListedCorps();
  assert(corps.length > 2000, `상장기업 수가 너무 적습니다: ${corps.length}`);
  console.log(`- listed_corps.json 건수: ${corps.length}`);

  const searchByName = await callRouteJson<{ items: CorpItem[] }>(
    searchGet,
    "http://localhost/api/search?q=" + encodeURIComponent("삼성전자")
  );
  assert.equal(searchByName.status, 200);
  assert(searchByName.body.items.length <= 15);
  assert(
    searchByName.body.items.some(
      (c) => c.corp_code === "00126380" && c.stock_code === "005930"
    ),
    "삼성전자 검색 결과 누락"
  );

  const searchByCode = await callRouteJson<{ items: CorpItem[] }>(
    searchGet,
    "http://localhost/api/search?q=005930"
  );
  assert.equal(searchByCode.status, 200);
  assert.equal(searchByCode.body.items[0]?.corp_code, "00126380");

  const invalidRes = await callRouteJson<{ error: string }>(
    financialsGet,
    "http://localhost/api/financials?corpCode=bad"
  );
  assert.equal(invalidRes.status, 400);
  console.log("- /api/search 및 입력값 검증 통과");

  console.log("\n=== [Scenario 1] 대형 연결 기업: 삼성전자 (005930) ===");
  const samsungRes = await callRouteJson<FinancialsResult>(
    financialsGet,
    "http://localhost/api/financials?corpCode=00126380&fsMode=AUTO"
  );
  assert.equal(samsungRes.status, 200);
  const samsung = samsungRes.body;
  assert.equal(samsung.years.length, 10, `삼성전자 연도 수 불일치: ${samsung.years.length}`);
  assert(samsung.statements.BS.rows.length > 0, "BS 행이 비어 있음");
  assert(samsung.statements.IS.rows.length > 0, "IS 행이 비어 있음");
  assert(samsung.statements.CF.rows.length > 0, "CF 행이 비어 있음");
  assert(!("SCE" in samsung.statements), "SCE가 결과에 포함되어 있음");

  for (const year of samsung.years) {
    assert.equal(
      samsung.validation[year]?.status,
      "VALID",
      `삼성전자 ${year}년 대차평균 검증 실패: ${JSON.stringify(samsung.validation[year])}`
    );
  }

  for (const div of ["BS", "IS", "CF"] as const) {
    for (const row of samsung.statements[div].rows) {
      assert(
        !row.key.includes("표준계정코드 미사용"),
        `비표준 계정 키 오류: ${row.key}`
      );
      if (!row.isStandard) {
        assert(
          row.key.startsWith("custom:"),
          `비표준 계정 키는 custom: 접두어여야 함: ${row.key}`
        );
      }
    }
  }
  console.log(
    `- 삼성전자 통과: ${samsung.years[0]}~${samsung.years[9]} (${samsung.effectiveFsSummary}), BS=${samsung.statements.BS.rows.length}행, IS=${samsung.statements.IS.rows.length}행, CF=${samsung.statements.CF.rows.length}행, 전 연도 대차평균 VALID`
  );

  console.log("\n=== [Scenario 2] CIS 단일 공시 기업 탐지 및 검증 ===");
  const cisCandidates = [
    "035420", // NAVER
    "035720", // 카카오
    "005380", // 현대차
    "000660", // SK하이닉스
    "051910", // LG화학
    "068270", // 셀트리온
    "000270", // 기아
    "012330", // 현대모비스
    "207940", // 삼성바이오로직스
    "005490", // POSCO홀딩스
  ];

  let cisTarget: CorpItem | null = null;
  for (const stockCode of cisCandidates) {
    const corp = corps.find((c) => c.stock_code === stockCode);
    if (!corp) continue;
    const raw = await fetchSingleAccountAll({
      corpCode: corp.corp_code,
      bsnsYear: samsung.latestYear,
      fsDiv: "CFS",
    });
    if (raw.status !== "000") continue;
    const isRows = raw.list.filter((r) => r.sj_div === "IS");
    const cisRows = raw.list.filter((r) => r.sj_div === "CIS");
    if (isRows.length === 0 && cisRows.length > 0) {
      cisTarget = corp;
      console.log(
        `- CIS 단일 공시 기업 발견: ${corp.corp_name} (${corp.stock_code}, raw IS=0, CIS=${cisRows.length})`
      );
      break;
    }
  }
  assert(cisTarget, "CIS 단일 공시 기업을 후보군에서 찾지 못했습니다.");

  const cisRes = await callRouteJson<FinancialsResult>(
    financialsGet,
    `http://localhost/api/financials?corpCode=${cisTarget.corp_code}&fsMode=AUTO`
  );
  assert.equal(cisRes.status, 200);
  const cisData = cisRes.body;
  assert.equal(
    cisData.incomeStatementSource[cisData.latestYear],
    "CIS",
    `최근 연도 손익계산서 출처가 CIS가 아님: ${cisData.incomeStatementSource[cisData.latestYear]}`
  );
  assert(cisData.statements.IS.rows.length > 0, "CIS 매핑 후 IS 행이 비어 있음");
  const cisNonNullCount = cisData.statements.IS.rows.filter(
    (r) => r.values[cisData.latestYear] !== null
  ).length;
  assert(cisNonNullCount > 0, "CIS 매핑 후 최근 연도 금액 행이 없음");
  console.log(
    `- CIS 단일 공시 검증 통과: ${cisTarget.corp_name}, IS 매핑 행=${cisData.statements.IS.rows.length}행 (${cisData.years.length}개년)`
  );

  console.log("\n=== [Scenario 3] 별도 재무제표 전용 기업 (CFS 013 → OFS 폴백) 검증 ===");
  const ofsCandidates = [
    "002960", // 한국쉘석유
    "058470", // 리노공업
    "010620", // HD현대미포
    "000400", // 롯데손해보험
    "000540", // 흥국화재
    "029780", // 삼성카드
    "051600", // 한전KPS
    "012750", // 에스원
    "035250", // 강원랜드
    "034950", // 한국기업평가
    "002810", // 삼영무역
  ];

  let ofsTarget: CorpItem | null = null;
  let ofsCandidateFallback: CorpItem | null = null;
  for (const stockCode of ofsCandidates) {
    const corp = corps.find((c) => c.stock_code === stockCode);
    if (!corp) continue;
    const cfsRaw = await fetchSingleAccountAll({
      corpCode: corp.corp_code,
      bsnsYear: samsung.latestYear,
      fsDiv: "CFS",
    });
    if (cfsRaw.status !== "013") continue;
    const ofsRaw = await fetchSingleAccountAll({
      corpCode: corp.corp_code,
      bsnsYear: samsung.latestYear,
      fsDiv: "OFS",
    });
    if (ofsRaw.status === "000" && ofsRaw.list.length > 0) {
      if (!ofsCandidateFallback) ofsCandidateFallback = corp;
      // Check also 9 years ago to prefer a pure 10-year OFS company if available
      const olderCfs = await fetchSingleAccountAll({
        corpCode: corp.corp_code,
        bsnsYear: samsung.latestYear - 6,
        fsDiv: "CFS",
      });
      if (olderCfs.status === "013") {
        ofsTarget = corp;
        console.log(
          `- 별도 전용 기업 발견: ${corp.corp_name} (${corp.stock_code}, CFS=013 → OFS=${ofsRaw.list.length}행)`
        );
        break;
      }
    }
  }
  ofsTarget = ofsTarget ?? ofsCandidateFallback;
  assert(ofsTarget, "별도 재무제표 전용 기업을 후보군에서 찾지 못했습니다.");

  const ofsRes = await callRouteJson<FinancialsResult>(
    financialsGet,
    `http://localhost/api/financials?corpCode=${ofsTarget.corp_code}&fsMode=AUTO`
  );
  assert.equal(ofsRes.status, 200);
  const ofsData = ofsRes.body;
  assert.equal(
    ofsData.yearFsDiv[ofsData.latestYear],
    "OFS",
    `최근 연도 fsDiv가 OFS가 아님: ${ofsData.yearFsDiv[ofsData.latestYear]}`
  );
  assert(ofsData.statements.BS.rows.length > 0, "별도 기업 BS 행 누락");
  assert(ofsData.statements.IS.rows.length > 0, "별도 기업 IS 행 누락");
  assert(ofsData.statements.CF.rows.length > 0, "별도 기업 CF 행 누락");
  assert.equal(
    ofsData.validation[ofsData.latestYear]?.status,
    "VALID",
    `별도 기업 대차평균 검증 실패: ${JSON.stringify(ofsData.validation[ofsData.latestYear])}`
  );
  console.log(
    `- 별도 폴백 검증 통과: ${ofsTarget.corp_name} (effectiveFsSummary=${ofsData.effectiveFsSummary}, latestYear=${ofsData.latestYear} -> ${ofsData.yearFsDiv[ofsData.latestYear]})`
  );

  console.log("\n=== [Scenario 4] 엑셀(.xlsx) 생성·시트 구성·숫자 셀 타입 검증 ===");
  const exportRes = await exportGet(
    new NextRequest(
      "http://localhost/api/export?corpCode=00126380&fsMode=AUTO&unit=100000000&order=asc"
    )
  );
  assert.equal(exportRes.status, 200);
  assert.equal(
    exportRes.headers.get("content-type"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  const disposition = exportRes.headers.get("content-disposition") ?? "";
  const expectedFilename = `삼성전자_005930_연결_${samsung.years[0]}-${samsung.years[9]}_재무제표.xlsx`;
  assert(
    disposition.includes(encodeURIComponent(expectedFilename)),
    `파일명 헤더 불일치: ${disposition} (기대: ${expectedFilename})`
  );

  const arrayBuf = await exportRes.arrayBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(arrayBuf);

  const sheetNames = workbook.worksheets.map((ws) => ws.name);
  assert.deepEqual(sheetNames, ["기업요약", "재무상태표", "손익계산서", "현금흐름표"]);
  assert(!sheetNames.some((n) => n.includes("SCE") || n.includes("자본변동표")));

  let totalNumericCellsChecked = 0;
  for (const name of ["재무상태표", "손익계산서", "현금흐름표"]) {
    const ws = workbook.getWorksheet(name)!;
    assert.equal(ws.views[0]?.state, "frozen");
    assert.equal(ws.views[0]?.xSplit, 1);
    assert.equal(ws.views[0]?.ySplit, 1);

    assert.equal(ws.getRow(1).getCell(1).value, "계정과목");
    assert.notEqual(ws.getRow(1).getCell(2).value, "표준코드(XBRL)");
    assert.equal(ws.columnCount, 1 + samsung.years.length);

    const headerYears = [];
    for (let col = 2; col <= 1 + samsung.years.length; col++) {
      headerYears.push(String(ws.getRow(1).getCell(col).value));
    }
    assert.deepEqual(
      headerYears,
      samsung.years.map((y) => String(y))
    );

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      for (let col = 2; col <= 1 + samsung.years.length; col++) {
        const val = row.getCell(col).value;
        if (val !== null && val !== undefined) {
          assert.equal(
            typeof val,
            "number",
            `${name} 시트 (${r}, ${col}) 셀 타입이 number가 아님: ${typeof val} (${String(val)})`
          );
          assert(Number.isFinite(val as number), `${name} 시트 (${r}, ${col}) 비정상 숫자`);
          assert(!Object.is(val, -0), `${name} 시트 (${r}, ${col}) 음수 영(-0) 발견`);
          totalNumericCellsChecked++;
        }
      }
    }
  }

  // Test desc + unit=1 export
  const exportDescRes = await exportGet(
    new NextRequest(
      "http://localhost/api/export?corpCode=00126380&fsMode=AUTO&unit=1&order=desc"
    )
  );
  assert.equal(exportDescRes.status, 200);
  const descWb = new ExcelJS.Workbook();
  await descWb.xlsx.load(await exportDescRes.arrayBuffer());
  const descBs = descWb.getWorksheet("재무상태표")!;
  assert.equal(descBs.getRow(1).getCell(2).value, String(samsung.years[9]));
  assert.equal(
    descBs.getRow(1).getCell(1 + samsung.years.length).value,
    String(samsung.years[0])
  );

  // Verify single-basis OFS company keeps plain year headers (e.g. "2016" .. "2025")
  const ofsBuffer = await buildFinancialsWorkbook(ofsData, {
    unit: 100000000,
    order: "asc",
  });
  const ofsWb = new ExcelJS.Workbook();
  await ofsWb.xlsx.load(ofsBuffer as unknown as ArrayBuffer);
  const ofsBs = ofsWb.getWorksheet("재무상태표")!;
  const ofsHeaders: string[] = [];
  for (let col = 2; col <= 1 + ofsData.years.length; col++) {
    ofsHeaders.push(String(ofsBs.getRow(1).getCell(col).value));
  }
  assert.deepEqual(
    ofsHeaders,
    ofsData.years.map((y) => String(y))
  );

  // Verify .gitignore includes .env.local
  const gitignore = fs.readFileSync(
    path.resolve(process.cwd(), ".gitignore"),
    "utf8"
  );
  assert(gitignore.includes(".env.local"), ".gitignore에 .env.local 누락");

  console.log(
    `- 엑셀 검증 통과: 시트=${sheetNames.join(", ")}, 검증된 숫자 셀=${totalNumericCellsChecked}개, XBRL 열 제거 및 desc+원 단위 정렬 확인`
  );

  console.log("\n=== [Scenario 5] 연결/별도 혼합 기업 열 헤더 표기 규칙 검증 ===");
  const mixedYears = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
  const mixedYearFsDiv: FinancialsResult["yearFsDiv"] = {
    2016: "OFS",
    2017: "OFS",
    2018: "OFS",
    2019: "OFS",
    2020: "CFS",
    2021: "CFS",
    2022: "CFS",
    2023: "CFS",
    2024: "CFS",
    2025: "CFS",
  };
  const mixedResult: FinancialsResult = {
    ...samsung,
    corp: {
      corp_code: "99999999",
      corp_name: "혼합테스트기업",
      stock_code: "999999",
    },
    effectiveFsSummary: "혼합",
    years: mixedYears,
    yearFsDiv: mixedYearFsDiv,
  };

  assert(
    buildExcelFilename(mixedResult).includes("_혼합_"),
    "혼합 기업 엑셀 파일명에 _혼합_ 누락"
  );

  const mixedAscBuf = await buildFinancialsWorkbook(mixedResult, {
    unit: 100000000,
    order: "asc",
  });
  const mixedAscWb = new ExcelJS.Workbook();
  await mixedAscWb.xlsx.load(mixedAscBuf as unknown as ArrayBuffer);

  const expectedMixedHeadersAsc = [
    "2016(별도)",
    "2017(별도)",
    "2018(별도)",
    "2019(별도)",
    "2020(연결)",
    "2021(연결)",
    "2022(연결)",
    "2023(연결)",
    "2024(연결)",
    "2025(연결)",
  ];
  for (const name of ["재무상태표", "손익계산서", "현금흐름표"]) {
    const ws = mixedAscWb.getWorksheet(name)!;
    const headers: string[] = [];
    for (let col = 2; col <= 1 + mixedYears.length; col++) {
      headers.push(String(ws.getRow(1).getCell(col).value));
    }
    assert.deepEqual(headers, expectedMixedHeadersAsc);
  }

  const mixedDescBuf = await buildFinancialsWorkbook(mixedResult, {
    unit: 100000000,
    order: "desc",
  });
  const mixedDescWb = new ExcelJS.Workbook();
  await mixedDescWb.xlsx.load(mixedDescBuf as unknown as ArrayBuffer);
  const mixedDescBs = mixedDescWb.getWorksheet("재무상태표")!;
  const descHeaders: string[] = [];
  for (let col = 2; col <= 1 + mixedYears.length; col++) {
    descHeaders.push(String(mixedDescBs.getRow(1).getCell(col).value));
  }
  assert.deepEqual(descHeaders, [...expectedMixedHeadersAsc].reverse());
  console.log(
    `- 혼합 기업 엑셀 열 헤더 검증 통과: ${expectedMixedHeadersAsc[3]} → ${expectedMixedHeadersAsc[4]} (asc/desc 모두 확인)`
  );

  console.log(
    "\n=== [Scenario 6] 나이스디앤비(130580) & 나이스정보통신(036800) 병합·회계정렬·EPS·엑셀 검증 ==="
  );

  const findRowIdx = (
    rows: FinancialsResult["statements"]["BS"]["rows"],
    matcher: (r: FinancialsResult["statements"]["BS"]["rows"][number]) => boolean,
    label: string
  ): number => {
    const idx = rows.findIndex(matcher);
    assert(idx !== -1, `행을 찾을 수 없음: ${label}`);
    return idx;
  };

  const assertAllYearsNonNull = (
    row: FinancialsResult["statements"]["BS"]["rows"][number],
    years: number[],
    label: string
  ) => {
    const missing = years.filter(
      (y) => row.values[y] === null || row.values[y] === undefined
    );
    assert.equal(
      missing.length,
      0,
      `${label} (${row.accountName}) 누락 연도 발생: ${missing.join(", ")}`
    );
  };

  // 6-A: 나이스디앤비 (130580 / 00606293)
  const niceDnbRes = await callRouteJson<FinancialsResult>(
    financialsGet,
    "http://localhost/api/financials?corpCode=00606293&fsMode=AUTO"
  );
  assert.equal(niceDnbRes.status, 200);
  const niceDnb = niceDnbRes.body;
  assert.equal(niceDnb.years.length, 10);
  for (const y of niceDnb.years) {
    assert.equal(
      niceDnb.validation[y]?.status,
      "VALID",
      `나이스디앤비 ${y}년 대차평균 검증 실패`
    );
  }

  // BS checks
  const dnbBs = niceDnb.statements.BS.rows;
  const dnbCaRows = dnbBs.filter((r) => r.accountId === "ifrs-full_CurrentAssets");
  assert.equal(dnbCaRows.length, 1, "나이스디앤비 유동자산이 2줄 이상으로 분리됨");
  assertAllYearsNonNull(dnbCaRows[0], niceDnb.years, "나이스디앤비 유동자산");

  const dnbCashRows = dnbBs.filter(
    (r) => r.accountId === "ifrs-full_CashAndCashEquivalents"
  );
  assert.equal(dnbCashRows.length, 1, "나이스디앤비 현금및현금성자산이 분리됨");
  assertAllYearsNonNull(dnbCashRows[0], niceDnb.years, "나이스디앤비 현금및현금성자산");

  const dnbCaIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_CurrentAssets", "유동자산");
  const dnbCashIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_CashAndCashEquivalents", "현금및현금성자산");
  const dnbNcaIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_NoncurrentAssets", "비유동자산");
  const dnbAIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_Assets", "자산총계");
  const dnbClIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_CurrentLiabilities", "유동부채");
  const dnbNclIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_NoncurrentLiabilities", "비유동부채");
  const dnbLIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_Liabilities", "부채총계");
  const dnbEqIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_Equity", "자본총계");
  const dnbElIdx = findRowIdx(dnbBs, (r) => r.accountId === "ifrs-full_EquityAndLiabilities", "자본과부채총계");
  assert(
    dnbCaIdx < dnbCashIdx &&
      dnbCashIdx < dnbNcaIdx &&
      dnbNcaIdx < dnbAIdx &&
      dnbAIdx < dnbClIdx &&
      dnbClIdx < dnbNclIdx &&
      dnbNclIdx < dnbLIdx &&
      dnbLIdx < dnbEqIdx &&
      dnbEqIdx < dnbElIdx,
    `나이스디앤비 BS 순서 오류: CA=${dnbCaIdx}, Cash=${dnbCashIdx}, NCA=${dnbNcaIdx}, A=${dnbAIdx}, CL=${dnbClIdx}, NCL=${dnbNclIdx}, L=${dnbLIdx}, Eq=${dnbEqIdx}, EL=${dnbElIdx}`
  );

  // IS/CIS checks
  const dnbIs = niceDnb.statements.IS.rows;
  assert.equal(dnbIs[0]?.accountId, "ifrs-full_Revenue", `나이스디앤비 IS 1행이 영업수익이 아님: ${dnbIs[0]?.accountName}`);
  const dnbRevIdx = 0;
  const dnbExpIdx = findRowIdx(dnbIs, (r) => r.accountName.includes("영업비용"), "영업비용");
  const dnbOpIdx = findRowIdx(dnbIs, (r) => r.accountId === "dart_OperatingIncomeLoss", "영업이익");
  const dnbPbtIdx = findRowIdx(dnbIs, (r) => r.accountId === "ifrs-full_ProfitLossBeforeTax", "법인세비용차감전순이익");
  const dnbNiIdx = findRowIdx(dnbIs, (r) => r.accountId === "ifrs-full_ProfitLoss", "당기순이익");
  const dnbCiIdx = findRowIdx(dnbIs, (r) => r.accountId === "ifrs-full_ComprehensiveIncome", "총포괄손익");
  const dnbEpsIdx = findRowIdx(dnbIs, (r) => r.isPerShare, "기본주당이익");
  assert(
    dnbRevIdx < dnbExpIdx &&
      dnbExpIdx < dnbOpIdx &&
      dnbOpIdx < dnbPbtIdx &&
      dnbPbtIdx < dnbNiIdx &&
      dnbNiIdx < dnbCiIdx &&
      dnbCiIdx < dnbEpsIdx,
    `나이스디앤비 IS 순서 오류: Rev=${dnbRevIdx}, Exp=${dnbExpIdx}, Op=${dnbOpIdx}, PBT=${dnbPbtIdx}, NI=${dnbNiIdx}, CI=${dnbCiIdx}, EPS=${dnbEpsIdx}`
  );
  assertAllYearsNonNull(dnbIs[dnbRevIdx], niceDnb.years, "나이스디앤비 영업수익");
  assertAllYearsNonNull(dnbIs[dnbOpIdx], niceDnb.years, "나이스디앤비 영업이익");
  assertAllYearsNonNull(dnbIs[dnbPbtIdx], niceDnb.years, "나이스디앤비 법인세차감전순이익");
  assertAllYearsNonNull(dnbIs[dnbNiIdx], niceDnb.years, "나이스디앤비 당기순이익");
  assertAllYearsNonNull(dnbIs[dnbCiIdx], niceDnb.years, "나이스디앤비 총포괄손익");
  assertAllYearsNonNull(dnbIs[dnbEpsIdx], niceDnb.years, "나이스디앤비 기본주당이익");

  // Confirm IS operating expense sub-items are NOT stripped by BS roll-up deduplication
  assert(
    dnbIs.some((r) => r.accountName.includes("종업원급여비용")) &&
      dnbIs.some((r) => r.accountName.includes("데이터구매비")) &&
      dnbIs.some((r) => r.accountName.includes("지급수수료")),
    "나이스디앤비 IS 영업비용 세부 항목이 누락됨"
  );

  // CF checks
  const dnbCf = niceDnb.statements.CF.rows;
  const dnbOpCfIdx = findRowIdx(dnbCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInOperatingActivities", "영업활동현금흐름");
  const dnbCfNiIdx = findRowIdx(dnbCf, (r) => r.accountName.includes("당기순이익"), "CF 당기순이익");
  const dnbCfAdjIdx = findRowIdx(dnbCf, (r) => r.accountId === "ifrs-full_AdjustmentsForReconcileProfitLoss", "당기순이익조정 가감");
  const dnbCfWcIdx = findRowIdx(dnbCf, (r) => r.accountId === "dart_AdjustmentsForAssetsLiabilitiesOfOperatingActivities", "영업활동 자산부채 변동");
  const dnbInvCfIdx = findRowIdx(dnbCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInInvestingActivities", "투자활동현금흐름");
  const dnbFinCfIdx = findRowIdx(dnbCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInFinancingActivities", "재무활동현금흐름");
  const dnbDivIdx = findRowIdx(dnbCf, (r) => r.accountId === "ifrs-full_DividendsPaidClassifiedAsFinancingActivities", "배당금지급");
  const dnbBegCashIdx = findRowIdx(dnbCf, (r) => r.accountId === "dart_CashAndCashEquivalentsAtBeginningOfPeriodCf", "기초현금및현금성자산");
  const dnbEndCashIdx = findRowIdx(dnbCf, (r) => r.accountId === "dart_CashAndCashEquivalentsAtEndOfPeriodCf", "기말현금및현금성자산");
  assert(
    dnbOpCfIdx === 0 &&
      dnbOpCfIdx < dnbCfNiIdx &&
      dnbCfNiIdx < dnbCfAdjIdx &&
      dnbCfAdjIdx < dnbCfWcIdx &&
      dnbCfWcIdx < dnbInvCfIdx &&
      dnbInvCfIdx < dnbFinCfIdx &&
      dnbFinCfIdx < dnbDivIdx &&
      dnbDivIdx < dnbBegCashIdx &&
      dnbBegCashIdx < dnbEndCashIdx,
    `나이스디앤비 CF 순서 오류: Op=${dnbOpCfIdx}, NI=${dnbCfNiIdx}, Adj=${dnbCfAdjIdx}, WC=${dnbCfWcIdx}, Inv=${dnbInvCfIdx}, Fin=${dnbFinCfIdx}, Div=${dnbDivIdx}, Beg=${dnbBegCashIdx}, End=${dnbEndCashIdx}`
  );
  assertAllYearsNonNull(dnbCf[dnbOpCfIdx], niceDnb.years, "나이스디앤비 영업활동현금흐름");
  assertAllYearsNonNull(dnbCf[dnbInvCfIdx], niceDnb.years, "나이스디앤비 투자활동현금흐름");
  assertAllYearsNonNull(dnbCf[dnbFinCfIdx], niceDnb.years, "나이스디앤비 재무활동현금흐름");
  assertAllYearsNonNull(dnbCf[dnbDivIdx], niceDnb.years, "나이스디앤비 배당금지급");
  assertAllYearsNonNull(dnbCf[dnbBegCashIdx], niceDnb.years, "나이스디앤비 기초현금");
  assertAllYearsNonNull(dnbCf[dnbEndCashIdx], niceDnb.years, "나이스디앤비 기말현금");

  // Confirm CF adjustment sub-items are NOT stripped by BS roll-up deduplication
  assert(
    dnbCf.some((r) => r.accountName.includes("감가상각비")) &&
      dnbCf.some((r) => r.accountName.includes("무형자산상각비")),
    "나이스디앤비 CF 영업활동 조정 세부 항목이 누락됨"
  );

  // Excel verification for 나이스디앤비 (unit=1e8): no XBRL column, EPS kept in won, no -0
  const dnbExportRes = await exportGet(
    new NextRequest(
      "http://localhost/api/export?corpCode=00606293&fsMode=AUTO&unit=100000000&order=asc"
    )
  );
  assert.equal(dnbExportRes.status, 200);
  const dnbWb = new ExcelJS.Workbook();
  await dnbWb.xlsx.load(await dnbExportRes.arrayBuffer());
  const dnbExcelIs = dnbWb.getWorksheet("손익계산서")!;
  assert.equal(dnbExcelIs.columnCount, 11);
  assert.equal(dnbExcelIs.getRow(1).getCell(2).value, "2016");
  assert.equal(dnbExcelIs.getRow(1).getCell(11).value, "2025");

  let foundEpsInExcel = false;
  for (let r = 2; r <= dnbExcelIs.rowCount; r++) {
    const label = String(dnbExcelIs.getRow(r).getCell(1).value ?? "");
    if (label.includes("기본주당이익")) {
      foundEpsInExcel = true;
      assert(label.includes("(원)"), `EPS 행 라벨에 (원) 미표기: ${label}`);
      const cell2025 = dnbExcelIs.getRow(r).getCell(11);
      assert.equal(typeof cell2025.value, "number");
      assert(
        (cell2025.value as number) > 100,
        `EPS가 억원으로 잘못 나뉘었음: ${String(cell2025.value)}`
      );
      assert.equal(cell2025.numFmt, '#,##0;-#,##0;"-"');
    }
    for (let col = 2; col <= 11; col++) {
      const v = dnbExcelIs.getRow(r).getCell(col).value;
      if (typeof v === "number") {
        assert(!Object.is(v, -0), "나이스디앤비 엑셀에 -0 값 존재");
      }
    }
  }
  assert(foundEpsInExcel, "나이스디앤비 엑셀에서 기본주당이익 행을 찾지 못함");

  // 6-B: 나이스정보통신 (036800 / 00264945)
  const niceInfoRes = await callRouteJson<FinancialsResult>(
    financialsGet,
    "http://localhost/api/financials?corpCode=00264945&fsMode=AUTO"
  );
  assert.equal(niceInfoRes.status, 200);
  const niceInfo = niceInfoRes.body;
  assert.equal(niceInfo.years.length, 10);
  for (const y of niceInfo.years) {
    assert.equal(
      niceInfo.validation[y]?.status,
      "VALID",
      `나이스정보통신 ${y}년 대차평균 검증 실패`
    );
  }
  const infoBs = niceInfo.statements.BS.rows;
  assert(
    findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_CurrentAssets", "유동자산") <
      findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_NoncurrentAssets", "비유동자산") &&
      findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_NoncurrentAssets", "비유동자산") <
        findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_Assets", "자산총계") &&
      findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_Assets", "자산총계") <
        findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_CurrentLiabilities", "유동부채") &&
      findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_Liabilities", "부채총계") <
        findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_Equity", "자본총계") &&
      findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_Equity", "자본총계") <
        findRowIdx(infoBs, (r) => r.accountId === "ifrs-full_EquityAndLiabilities", "자본과부채총계"),
    "나이스정보통신 BS 순서 오류"
  );
  const infoIs = niceInfo.statements.IS.rows;
  assert.equal(infoIs[0]?.accountId, "ifrs-full_Revenue", `나이스정보통신 IS 1행 오류: ${infoIs[0]?.accountName}`);
  assertAllYearsNonNull(infoIs[0], niceInfo.years, "나이스정보통신 매출액");
  assert(
    findRowIdx(infoIs, (r) => r.accountId === "ifrs-full_Revenue", "수익") <
      findRowIdx(infoIs, (r) => r.accountId === "ifrs-full_CostOfSales", "매출원가") &&
      findRowIdx(infoIs, (r) => r.accountId === "ifrs-full_GrossProfit", "매출총이익") <
        findRowIdx(infoIs, (r) => r.accountId === "dart_OperatingIncomeLoss", "영업이익") &&
      findRowIdx(infoIs, (r) => r.accountId === "dart_OperatingIncomeLoss", "영업이익") <
        findRowIdx(infoIs, (r) => r.accountId === "ifrs-full_ProfitLoss", "당기순이익"),
    "나이스정보통신 IS 순서 오류"
  );
  const infoCf = niceInfo.statements.CF.rows;
  assert(
    findRowIdx(infoCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInOperatingActivities", "영업활동CF") === 0 &&
      findRowIdx(infoCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInOperatingActivities", "영업활동CF") <
        findRowIdx(infoCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInInvestingActivities", "투자활동CF") &&
      findRowIdx(infoCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInInvestingActivities", "투자활동CF") <
        findRowIdx(infoCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInFinancingActivities", "재무활동CF") &&
      findRowIdx(infoCf, (r) => r.accountId === "ifrs-full_CashFlowsFromUsedInFinancingActivities", "재무활동CF") <
        findRowIdx(infoCf, (r) => r.accountId === "dart_CashAndCashEquivalentsAtBeginningOfPeriodCf", "기초현금") &&
      findRowIdx(infoCf, (r) => r.accountId === "dart_CashAndCashEquivalentsAtBeginningOfPeriodCf", "기초현금") <
        findRowIdx(infoCf, (r) => r.accountId === "dart_CashAndCashEquivalentsAtEndOfPeriodCf", "기말현금"),
    "나이스정보통신 CF 순서 오류"
  );

  console.log(
    `- 나이스디앤비(130580) & 나이스정보통신(036800) 검증 통과: 10개년 병합·표준 회계 순서·EPS 원 단위·XBRL 열 제거·IS/CF 세부 보존 확인`
  );

  console.log(
    "\n=== [Scenario 7] 가비아(079940) BS 중복 하위 내역 제거 & 합계 정합성 검증 ==="
  );
  const gabiaRes = await callRouteJson<FinancialsResult>(
    financialsGet,
    "http://localhost/api/financials?corpCode=00506294&fsMode=AUTO"
  );
  assert.equal(gabiaRes.status, 200);
  const gabia = gabiaRes.body;
  assert.equal(gabia.years.length, 10, `가비아 연도 수 불일치: ${gabia.years.length}`);

  const gabiaBs = gabia.statements.BS.rows;
  const gabiaCashRows = gabiaBs.filter(
    (r) => r.accountId === "ifrs-full_CashAndCashEquivalents"
  );
  assert.equal(gabiaCashRows.length, 1, "가비아 현금및현금성자산이 분리됨");
  assertAllYearsNonNull(gabiaCashRows[0], gabia.years, "가비아 현금및현금성자산");

  const forbiddenGabiaBsNames = new Set([
    "현금",
    "보유현금",
    "현금성자산",
    "예금잔액",
    "기타요구불예금",
    "유동당기손익인식지정금융자산",
    "대손충당금",
    "감가상각누계액",
    "감가상각누계액(사용권자산)",
    "평가충당금",
    "현재가치할인차금",
    "정부보조금",
    "보통주자본금",
    "이익준비금",
    "임의적립금",
    "미처분이익잉여금(미처리결손금)",
    "자기주식처분이익",
    "전환권대가",
    "자기주식",
    "매도가능금융자산평가이익",
    "매도가능금융자산평가손실",
    "지분법기타포괄손익변동",
  ]);
  for (const row of gabiaBs) {
    const norm = normalizeAccountName(row.accountName);
    assert(
      !forbiddenGabiaBsNames.has(norm),
      `가비아 BS에 중복 하위 내역 행이 남아 있음: ${row.accountName} (${row.key})`
    );
  }

  const gabiaFvtplRows = gabiaBs.filter(
    (r) =>
      r.accountId === "ifrs-full_CurrentFinancialAssetsAtFairValueThroughProfitOrLoss"
  );
  assert.equal(
    gabiaFvtplRows.length,
    1,
    `가비아 유동 FVTPL 행 수 이상: ${gabiaFvtplRows.length}`
  );
  for (const y of [2020, 2021, 2022, 2023, 2024, 2025]) {
    assert(
      gabiaFvtplRows[0].values[y] !== null && gabiaFvtplRows[0].values[y] !== undefined,
      `가비아 유동 FVTPL ${y}년 값 누락`
    );
  }

  const caIdx = findRowIdx(gabiaBs, (r) => r.accountId === "ifrs-full_CurrentAssets", "가비아 유동자산");
  const ncaIdx = findRowIdx(gabiaBs, (r) => r.accountId === "ifrs-full_NoncurrentAssets", "가비아 비유동자산");
  const aIdx = findRowIdx(gabiaBs, (r) => r.accountId === "ifrs-full_Assets", "가비아 자산총계");
  const clIdx = findRowIdx(gabiaBs, (r) => r.accountId === "ifrs-full_CurrentLiabilities", "가비아 유동부채");
  const nclIdx = findRowIdx(gabiaBs, (r) => r.accountId === "ifrs-full_NoncurrentLiabilities", "가비아 비유동부채");
  const lIdx = findRowIdx(gabiaBs, (r) => r.accountId === "ifrs-full_Liabilities", "가비아 부채총계");
  assert(
    caIdx < ncaIdx && ncaIdx < aIdx && aIdx < clIdx && clIdx < nclIdx && nclIdx < lIdx,
    "가비아 BS 대분류 순서 오류"
  );

  for (const y of gabia.years) {
    assert.equal(
      gabia.validation[y]?.status,
      "VALID",
      `가비아 ${y}년 대차평균 검증 실패: ${JSON.stringify(gabia.validation[y])}`
    );

    const caTotal = gabiaBs[caIdx].values[y]!;
    let caSum = 0;
    for (let i = caIdx + 1; i < ncaIdx; i++) {
      caSum += gabiaBs[i].values[y] ?? 0;
    }
    const caTol = Math.max(10, Math.abs(caTotal) * 1e-6);
    assert(
      Math.abs(caSum - caTotal) <= caTol,
      `가비아 ${y}년 유동자산 합계 불일치: sum=${caSum} vs 유동자산=${caTotal} (diff=${caSum - caTotal})`
    );

    const ncaTotal = gabiaBs[ncaIdx].values[y]!;
    let ncaSum = 0;
    for (let i = ncaIdx + 1; i < aIdx; i++) {
      ncaSum += gabiaBs[i].values[y] ?? 0;
    }
    const ncaTol = Math.max(10, Math.abs(ncaTotal) * 1e-6);
    assert(
      Math.abs(ncaSum - ncaTotal) <= ncaTol,
      `가비아 ${y}년 비유동자산 합계 불일치: sum=${ncaSum} vs 비유동자산=${ncaTotal} (diff=${ncaSum - ncaTotal})`
    );

    const clTotal = gabiaBs[clIdx].values[y]!;
    let clSum = 0;
    for (let i = clIdx + 1; i < nclIdx; i++) {
      clSum += gabiaBs[i].values[y] ?? 0;
    }
    assert(
      Math.abs(clSum - clTotal) <= Math.max(10, Math.abs(clTotal) * 1e-6),
      `가비아 ${y}년 유동부채 합계 불일치: sum=${clSum} vs 유동부채=${clTotal}`
    );

    const nclTotal = gabiaBs[nclIdx].values[y]!;
    let nclSum = 0;
    for (let i = nclIdx + 1; i < lIdx; i++) {
      nclSum += gabiaBs[i].values[y] ?? 0;
    }
    assert(
      Math.abs(nclSum - nclTotal) <= Math.max(10, Math.abs(nclTotal) * 1e-6),
      `가비아 ${y}년 비유동부채 합계 불일치: sum=${nclSum} vs 비유동부채=${nclTotal}`
    );
  }

  console.log(
    `- 가비아(079940) 검증 통과: BS=${gabiaBs.length}행, 전 연도(2016~2025) 유동/비유동자산 합계 일치 및 대차평균 VALID 확인`
  );

  console.log("\n=== [Scenario 8] 엑셀 다운로드 1일 30회 제한 및 쿼터 로직 검증 ===");
  const prevUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;

  try {
    const winBeforeMidnight = getKstQuotaWindow(new Date("2026-11-29T14:59:59.000Z"));
    assert.equal(winBeforeMidnight.dateKey, "2026-11-29");
    assert.equal(winBeforeMidnight.resetAt, "2026-11-30T00:00:00+09:00");
    assert.equal(winBeforeMidnight.ttlSeconds, 1);

    const winAtMidnight = getKstQuotaWindow(new Date("2026-11-29T15:00:00.000Z"));
    assert.equal(winAtMidnight.dateKey, "2026-11-30");
    assert.equal(winAtMidnight.resetAt, "2026-12-01T00:00:00+09:00");

    const winYearEnd = getKstQuotaWindow(new Date("2026-12-31T15:00:00.000Z"));
    assert.equal(winYearEnd.dateKey, "2027-01-01");
    assert.equal(winYearEnd.resetAt, "2027-01-02T00:00:00+09:00");

    const fixedNow = new Date("2026-11-29T02:00:00.000Z");
    const currentWin = getKstQuotaWindow(fixedNow);
    const validSigned = signQuotaCookieValue(currentWin.dateKey, 12);
    assert.equal(verifyQuotaCookieValue(validSigned, currentWin.dateKey), 12);

    const tamperedCount = validSigned.replace(`${currentWin.dateKey}:12`, `${currentWin.dateKey}:0`);
    assert.equal(verifyQuotaCookieValue(tamperedCount, currentWin.dateKey), 0);
    const tamperedSig = `${validSigned.slice(0, -1)}${validSigned.endsWith("A") ? "B" : "A"}`;
    assert.equal(verifyQuotaCookieValue(tamperedSig, currentWin.dateKey), 0);
    assert.equal(verifyQuotaCookieValue("malformed-cookie", currentWin.dateKey), 0);

    const staleSigned = signQuotaCookieValue("2020-01-01", 25);
    assert.equal(verifyQuotaCookieValue(staleSigned, currentWin.dateKey), 0);

    let cookiePair = "";
    for (let i = 1; i <= DAILY_DOWNLOAD_LIMIT; i++) {
      const checkReq = new Request("http://localhost/api/export", {
        headers: cookiePair ? { cookie: cookiePair } : undefined,
      });
      const before = await getDownloadQuota(checkReq, fixedNow);
      assert.equal(before.allowed, true, `${i}회차 조회가 거부됨`);
      assert.equal(before.used, i - 1);
      assert.equal(before.remaining, DAILY_DOWNLOAD_LIMIT - (i - 1));

      const after = await consumeDownloadQuota(checkReq, fixedNow);
      assert.equal(after.used, i);
      assert.equal(after.remaining, DAILY_DOWNLOAD_LIMIT - i);
      assert(after.setCookieHeader?.includes(`${QUOTA_COOKIE_NAME}=`), `${i}회차 Set-Cookie 누락`);
      cookiePair = after.setCookieHeader!.split(";")[0];
    }

    const blockedReq = new Request("http://localhost/api/export", {
      headers: { cookie: cookiePair },
    });
    const blockedState = await getDownloadQuota(blockedReq, fixedNow);
    assert.equal(blockedState.allowed, false, "31회차 사전 체크가 차단되지 않음");
    assert.equal(blockedState.used, DAILY_DOWNLOAD_LIMIT);
    assert.equal(blockedState.remaining, 0);
    assert(blockedState.setCookieHeader?.includes(`${QUOTA_COOKIE_NAME}=`), "차단 응답용 Set-Cookie 누락");

    const freshQuotaRes = await quotaGet(new NextRequest("http://localhost/api/export/quota"));
    assert.equal(freshQuotaRes.status, 200);
    assert.equal(freshQuotaRes.headers.get("cache-control"), "no-store");
    const freshQuotaJson = (await freshQuotaRes.json()) as {
      limit: number;
      used: number;
      remaining: number;
      resetAt: string;
    };
    assert.equal(freshQuotaJson.limit, 30);
    assert.equal(freshQuotaJson.used, 0);
    assert.equal(freshQuotaJson.remaining, 30);

    const liveWin = getKstQuotaWindow();
    const count25Cookie = `${QUOTA_COOKIE_NAME}=${signQuotaCookieValue(liveWin.dateKey, 25)}`;
    const used25QuotaRes = await quotaGet(
      new NextRequest("http://localhost/api/export/quota", {
        headers: { cookie: count25Cookie },
      })
    );
    assert.equal(used25QuotaRes.status, 200);
    const used25Json = (await used25QuotaRes.json()) as {
      limit: number;
      used: number;
      remaining: number;
    };
    assert.equal(used25Json.used, 25);
    assert.equal(used25Json.remaining, 5);

    const count5Cookie = `${QUOTA_COOKIE_NAME}=${signQuotaCookieValue(liveWin.dateKey, 5)}`;
    const badParamRes = await exportGet(
      new NextRequest("http://localhost/api/export?corpCode=bad", {
        headers: { cookie: count5Cookie },
      })
    );
    assert.equal(badParamRes.status, 400);
    assert.equal(badParamRes.headers.get("set-cookie"), null, "파라미터 오류 시 쿼터가 차감되면 안 됨");

    const notFoundExportRes = await exportGet(
      new NextRequest("http://localhost/api/export?corpCode=99999999", {
        headers: { cookie: count5Cookie },
      })
    );
    assert.equal(notFoundExportRes.status, 404);
    assert.equal(notFoundExportRes.headers.get("set-cookie"), null, "404 오류 시 쿼터가 차감되면 안 됨");

    const afterErrorQuotaRes = await quotaGet(
      new NextRequest("http://localhost/api/export/quota", {
        headers: { cookie: count5Cookie },
      })
    );
    const afterErrorQuotaJson = (await afterErrorQuotaRes.json()) as {
      used: number;
      remaining: number;
    };
    assert.equal(afterErrorQuotaJson.used, 5);
    assert.equal(afterErrorQuotaJson.remaining, 25);

    const count29Cookie = `${QUOTA_COOKIE_NAME}=${signQuotaCookieValue(liveWin.dateKey, 29)}`;
    const res30 = await exportGet(
      new NextRequest(
        "http://localhost/api/export?corpCode=00126380&fsMode=AUTO&unit=100000000&order=asc",
        { headers: { cookie: count29Cookie } }
      )
    );
    assert.equal(res30.status, 200);
    assert.equal(res30.headers.get("x-ratelimit-limit"), "30");
    assert.equal(res30.headers.get("x-ratelimit-remaining"), "0");
    assert(res30.headers.get("x-ratelimit-reset"), "X-RateLimit-Reset 헤더 누락");
    assert.equal(res30.headers.get("cache-control"), "no-store");
    const setCookie30 = res30.headers.get("set-cookie");
    assert(setCookie30?.startsWith(`${QUOTA_COOKIE_NAME}=`), "30회차 Set-Cookie 누락");

    const count30Cookie = setCookie30!.split(";")[0];
    const res31 = await exportGet(
      new NextRequest(
        "http://localhost/api/export?corpCode=00126380&fsMode=AUTO&unit=100000000&order=asc",
        { headers: { cookie: count30Cookie } }
      )
    );
    assert.equal(res31.status, 429);
    assert.equal(res31.headers.get("x-ratelimit-limit"), "30");
    assert.equal(res31.headers.get("x-ratelimit-remaining"), "0");
    assert(res31.headers.get("x-ratelimit-reset"), "429 응답 X-RateLimit-Reset 헤더 누락");
    assert.equal(res31.headers.get("cache-control"), "no-store");
    assert(res31.headers.get("set-cookie")?.startsWith(`${QUOTA_COOKIE_NAME}=`), "429 응답 Set-Cookie 누락");

    const res31Body = (await res31.json()) as {
      error: string;
      limit: number;
      used: number;
      remaining: number;
      resetAt: string;
    };
    assert.equal(
      res31Body.error,
      "오늘의 엑셀 다운로드 한도(30회)를 모두 사용했습니다. 내일 자정(00:00)에 초기화됩니다."
    );
    assert.equal(res31Body.limit, 30);
    assert.equal(res31Body.used, 30);
    assert.equal(res31Body.remaining, 0);
    assert(res31Body.resetAt.endsWith("+09:00"), `resetAt 포맷 오류: ${res31Body.resetAt}`);

    const previewResWhenExhausted = await financialsGet(
      new NextRequest("http://localhost/api/financials?corpCode=00126380&fsMode=AUTO", {
        headers: { cookie: count30Cookie },
      })
    );
    assert.equal(previewResWhenExhausted.status, 200, "쿼터 소진 후에도 웹 재무제표 조회는 허용되어야 함");

    console.log(
      "- 다운로드 쿼터 검증 통과: KST 자정 윈도우·HMAC 위변조 방어·30회 차감/31회 429 차단·실패 미차감·웹 조회 무제한 확인"
    );
  } finally {
    if (prevUpstashUrl !== undefined) {
      process.env.UPSTASH_REDIS_REST_URL = prevUpstashUrl;
    }
    if (prevUpstashToken !== undefined) {
      process.env.UPSTASH_REDIS_REST_TOKEN = prevUpstashToken;
    }
  }

  console.log("\n✅ 7절·혼합 헤더·나이스디앤비/나이스정보통신·가비아·다운로드 쿼터 모든 검증 시나리오 통과!");
}

run().catch((err) => {
  console.error("\n❌ 검증 실패:", err);
  process.exit(1);
});
