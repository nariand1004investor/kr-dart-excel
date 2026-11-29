import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

import { fetchSingleAccountAll, getListedCorps } from "../src/lib/dart/client";
import { fetchTenYearFinancials } from "../src/lib/dart/fetcher";
import { normalizeAccountName, parseDartAmount } from "../src/lib/dart/normalizer";
import type {
  CorpItem,
  DartRawAccountRow,
  FinancialsResult,
  FsDiv,
  FsMode,
  NormalizedRow,
} from "../src/lib/dart/types";
import { buildFinancialsWorkbook } from "../src/lib/excel/builder";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

interface PresetEntry {
  stockCode: string;
  category: string;
}

const DIVERSE_PRESET: PresetEntry[] = [
  { stockCode: "005930", category: "대형주" },
  { stockCode: "005380", category: "대형주" },
  { stockCode: "035420", category: "대형주(CIS단일)" },
  { stockCode: "079940", category: "코스닥중소형" },
  { stockCode: "130580", category: "코스닥중소형" },
  { stockCode: "036800", category: "코스닥중소형" },
  { stockCode: "214150", category: "코스닥중소형" },
  { stockCode: "003550", category: "지주사" },
  { stockCode: "034730", category: "지주사" },
  { stockCode: "000100", category: "제약/바이오" },
  { stockCode: "207940", category: "제약/바이오" },
  { stockCode: "068270", category: "제약/바이오" },
  { stockCode: "000720", category: "건설" },
  { stockCode: "006360", category: "건설" },
  { stockCode: "002960", category: "별도전용" },
  { stockCode: "058470", category: "별도전용" },
  { stockCode: "004310", category: "비12월결산(11월)" },
  { stockCode: "005800", category: "비12월결산(9월)" },
  { stockCode: "105560", category: "금융업(유동/비유동미구분)" },
  { stockCode: "001720", category: "금융업/비12월결산(3월)" },
];

type SelectionMode = "preset" | "count" | "tickers";

interface CliOptions {
  selectionMode: SelectionMode;
  count: number;
  seed: number;
  tickers: string[];
  delayMs: number;
  timeoutMs: number;
  fsMode: FsMode;
}

type AuditStatus = "PASS" | "WARN" | "FAIL";

interface StockAuditRecord {
  index: number;
  total: number;
  stockCode: string;
  corpCode: string;
  corpName: string;
  category?: string;
  status: AuditStatus;
  bsRows: number;
  isRows: number;
  cfRows: number;
  yearsCount: number;
  effectiveFsSummary: string;
  elapsedSec: number;
  fails: string[];
  warns: string[];
}

function printHelp(): void {
  console.log(`사용법: npx tsx scripts/stress-test-dart.ts [옵션]

옵션:
  --count=<숫자>          시드 기반 층화 무작위 N개 상장사 추출 테스트 (기본: 20)
  --preset=diverse        성격이 다른 대표 20종목 프리셋 테스트
  --tickers=005930,...    지정 종목코드 쉼표 구분 목록 테스트
  --seed=<숫자>           무작위 추출 시드 (기본: 20261129)
  --delay=<ms>            종목 간 대기 시간 ms (기본: 500)
  --timeout=<ms>          종목당 제한 시간 ms (기본: 45000)
  --fs=AUTO|CFS|OFS       재무제표 구분 (기본: AUTO)
  --help                  도움말 출력`);
}

function parsePositiveInt(raw: string, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${flag} 값은 1 이상의 정수여야 합니다: "${raw}"`);
  }
  return n;
}

function parseNonNegativeInt(raw: string, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${flag} 값은 0 이상의 정수여야 합니다: "${raw}"`);
  }
  return n;
}

function parseCliArgs(argv: string[]): CliOptions {
  let selectionMode: SelectionMode = "count";
  let count = 20;
  let seed = 20261129;
  let tickers: string[] = [];
  let delayMs = 500;
  let timeoutMs = 45000;
  let fsMode: FsMode = "AUTO";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }

    const eqIdx = arg.indexOf("=");
    const key = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;
    const readVal = (): string => {
      if (inlineVal !== undefined) return inlineVal;
      const next = argv[++i];
      if (!next) {
        throw new Error(`${key} 옵션에 값이 필요합니다.`);
      }
      return next;
    };

    if (key === "--preset") {
      const val = readVal().toLowerCase();
      if (val !== "diverse") {
        throw new Error(`지원하지 않는 --preset 값입니다: ${val}`);
      }
      selectionMode = "preset";
    } else if (key === "--count") {
      count = parsePositiveInt(readVal(), "--count");
      selectionMode = "count";
    } else if (key === "--tickers") {
      tickers = readVal()
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      if (tickers.length === 0) {
        throw new Error("--tickers 목록이 비어 있습니다.");
      }
      selectionMode = "tickers";
    } else if (key === "--seed") {
      seed = parseNonNegativeInt(readVal(), "--seed");
    } else if (key === "--delay") {
      delayMs = parseNonNegativeInt(readVal(), "--delay");
    } else if (key === "--timeout") {
      timeoutMs = parsePositiveInt(readVal(), "--timeout");
    } else if (key === "--fs") {
      const val = readVal().toUpperCase();
      if (val !== "AUTO" && val !== "CFS" && val !== "OFS") {
        throw new Error(`--fs 값은 AUTO, CFS, OFS 중 하나여야 합니다: ${val}`);
      }
      fsMode = val;
    } else {
      throw new Error(`알 수 없는 옵션입니다: ${arg}`);
    }
  }

  return { selectionMode, count, seed, tickers, delayMs, timeoutMs, fsMode };
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`요청 타임아웃 (${timeoutMs}ms 초과): ${label}`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function formatKstTimestamp(now: Date = new Date()): {
  fileStamp: string;
  readable: string;
} {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  const hh = String(kst.getUTCHours()).padStart(2, "0");
  const mm = String(kst.getUTCMinutes()).padStart(2, "0");
  const ss = String(kst.getUTCSeconds()).padStart(2, "0");
  return {
    fileStamp: `${y}${m}${d}-${hh}${mm}${ss}`,
    readable: `${y}-${m}-${d} ${hh}:${mm}:${ss} KST`,
  };
}

interface TargetCompany {
  corp: CorpItem;
  category?: string;
  missingFromIndex?: boolean;
}

function selectTargets(options: CliOptions): TargetCompany[] {
  const corps = getListedCorps();
  const byStockCode = new Map(corps.map((c) => [c.stock_code, c]));

  if (options.selectionMode === "preset") {
    return DIVERSE_PRESET.map((item) => {
      const corp = byStockCode.get(item.stockCode);
      if (!corp) {
        return {
          corp: { corp_code: "", corp_name: item.stockCode, stock_code: item.stockCode },
          category: item.category,
          missingFromIndex: true,
        };
      }
      return { corp, category: item.category };
    });
  }

  if (options.selectionMode === "tickers") {
    return options.tickers.map((ticker) => {
      const corp = byStockCode.get(ticker);
      if (!corp) {
        return {
          corp: { corp_code: "", corp_name: ticker, stock_code: ticker },
          missingFromIndex: true,
        };
      }
      return { corp };
    });
  }

  const eligible = corps
    .filter(
      (c) =>
        /^\d{6}$/.test(c.stock_code) &&
        !/스팩|기업인수목적|리츠|부동산투자회사/.test(c.corp_name)
    )
    .sort((a, b) => a.stock_code.localeCompare(b.stock_code));

  const targetCount = Math.min(options.count, eligible.length);
  const rng = createMulberry32(options.seed);
  const selected: TargetCompany[] = [];
  const usedCodes = new Set<string>();

  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor((i * eligible.length) / targetCount);
    const end = Math.floor(((i + 1) * eligible.length) / targetCount);
    const span = Math.max(1, end - start);
    const pick = eligible[start + Math.floor(rng() * span)];
    if (pick && !usedCodes.has(pick.corp_code)) {
      usedCodes.add(pick.corp_code);
      selected.push({ corp: pick });
    }
  }

  while (selected.length < targetCount && selected.length < eligible.length) {
    const pick = eligible[Math.floor(rng() * eligible.length)];
    if (pick && !usedCodes.has(pick.corp_code)) {
      usedCodes.add(pick.corp_code);
      selected.push({ corp: pick });
    }
  }

  return selected;
}

function findBsSectionIdx(
  rows: NormalizedRow[],
  ids: string[],
  exactNormNames: string[]
): number {
  const idSet = new Set(ids);
  const nameSet = new Set(exactNormNames);
  const byId = rows.findIndex((r) => r.accountId && idSet.has(r.accountId));
  if (byId !== -1) return byId;
  return rows.findIndex((r) => nameSet.has(normalizeAccountName(r.accountName)));
}

function auditBsSectionSums(
  result: FinancialsResult,
  fails: string[]
): void {
  const bs = result.statements.BS.rows;
  const caIdx = findBsSectionIdx(bs, ["ifrs-full_CurrentAssets", "ifrs_CurrentAssets"], ["유동자산", "유동자산합계"]);
  const ncaIdx = findBsSectionIdx(bs, ["ifrs-full_NoncurrentAssets", "ifrs_NoncurrentAssets"], ["비유동자산", "비유동자산합계"]);
  const aIdx = findBsSectionIdx(bs, ["ifrs-full_Assets", "ifrs_Assets"], ["자산총계", "자산합계", "총자산"]);
  const clIdx = findBsSectionIdx(bs, ["ifrs-full_CurrentLiabilities", "ifrs_CurrentLiabilities"], ["유동부채", "유동부채합계"]);
  const nclIdx = findBsSectionIdx(bs, ["ifrs-full_NoncurrentLiabilities", "ifrs_NoncurrentLiabilities"], ["비유동부채", "비유동부채합계"]);
  const lIdx = findBsSectionIdx(bs, ["ifrs-full_Liabilities", "ifrs_Liabilities"], ["부채총계", "부채합계", "총부채"]);

  // Financial institutions typically do not classify BS into Current/Noncurrent sections.
  if (caIdx === -1 && ncaIdx === -1 && clIdx === -1 && nclIdx === -1) {
    return;
  }

  const slices: Array<{ name: string; startIdx: number; endIdx: number }> = [];
  if (caIdx !== -1 && ncaIdx !== -1 && caIdx < ncaIdx) {
    slices.push({ name: "유동자산", startIdx: caIdx, endIdx: ncaIdx });
  } else if (caIdx !== -1 && ncaIdx === -1 && aIdx !== -1 && caIdx < aIdx) {
    slices.push({ name: "유동자산", startIdx: caIdx, endIdx: aIdx });
  }
  if (ncaIdx !== -1 && aIdx !== -1 && ncaIdx < aIdx) {
    slices.push({ name: "비유동자산", startIdx: ncaIdx, endIdx: aIdx });
  }
  if (clIdx !== -1 && nclIdx !== -1 && clIdx < nclIdx) {
    slices.push({ name: "유동부채", startIdx: clIdx, endIdx: nclIdx });
  } else if (clIdx !== -1 && nclIdx === -1 && lIdx !== -1 && clIdx < lIdx) {
    slices.push({ name: "유동부채", startIdx: clIdx, endIdx: lIdx });
  }
  if (nclIdx !== -1 && lIdx !== -1 && nclIdx < lIdx) {
    slices.push({ name: "비유동부채", startIdx: nclIdx, endIdx: lIdx });
  }

  for (const slice of slices) {
    for (const year of result.years) {
      const total = bs[slice.startIdx].values[year];
      if (total === null || total === undefined) continue;

      let childCount = 0;
      let sum = 0;
      for (let i = slice.startIdx + 1; i < slice.endIdx; i++) {
        const val = bs[i].values[year];
        if (val !== null && val !== undefined) {
          childCount++;
          sum += val;
        }
      }

      if (childCount === 0 && total !== 0) continue;

      const tolerance = Math.max(10, Math.abs(total) * 1e-5);
      const diff = sum - total;
      if (Math.abs(diff) > tolerance) {
        fails.push(
          `BS ${slice.name} 합계 불일치 (${year}년: 행합=${sum.toLocaleString()} vs 총계=${total.toLocaleString()}, 차이=${diff.toLocaleString()})`
        );
      }
    }
  }
}

interface CoreMetricSpec {
  label: string;
  statement: "BS" | "IS";
  rawDivs: Array<"BS" | "IS" | "CIS">;
  rawIds: string[];
  normIds: string[];
  exactNames: string[];
  excludeNamePattern?: RegExp;
}

function findRawMetricAmount(
  rows: DartRawAccountRow[],
  spec: CoreMetricSpec
): number | null {
  for (const sjDiv of spec.rawDivs) {
    const divRows = rows.filter(
      (r) => (r.sj_div ?? "").trim().toUpperCase() === sjDiv
    );
    if (divRows.length === 0) continue;

    const idSet = new Set(spec.rawIds);
    for (const r of divRows) {
      const id = (r.account_id ?? "").trim();
      if (!idSet.has(id)) continue;
      const val = parseDartAmount(r.thstrm_amount);
      if (val !== null) return val;
    }

    const nameSet = new Set(spec.exactNames);
    for (const r of divRows) {
      const norm = normalizeAccountName(r.account_nm ?? "");
      if (spec.excludeNamePattern?.test(norm)) continue;
      if (!nameSet.has(norm)) continue;
      const val = parseDartAmount(r.thstrm_amount);
      if (val !== null) return val;
    }
  }
  return null;
}

function findNormalizedMetricAmount(
  rows: NormalizedRow[],
  year: number,
  spec: CoreMetricSpec
): number | null {
  const idSet = new Set(spec.normIds);
  for (const r of rows) {
    if (!r.accountId || !idSet.has(r.accountId)) continue;
    const val = r.values[year];
    if (val !== null && val !== undefined) return val;
  }

  const nameSet = new Set(spec.exactNames);
  for (const r of rows) {
    const norm = normalizeAccountName(r.accountName);
    if (spec.excludeNamePattern?.test(norm)) continue;
    if (!nameSet.has(norm)) continue;
    const val = r.values[year];
    if (val !== null && val !== undefined) return val;
  }

  return null;
}

async function auditRawVsNormalizedFiveMetrics(
  result: FinancialsResult,
  fsMode: FsMode,
  fails: string[]
): Promise<void> {
  const latestYear = result.latestYear;
  const fsDiv: FsDiv =
    result.yearFsDiv[latestYear] ?? (fsMode === "OFS" ? "OFS" : "CFS");
  const rawRes = await fetchSingleAccountAll({
    corpCode: result.corp.corp_code,
    bsnsYear: latestYear,
    fsDiv,
  });

  if (rawRes.status !== "000" || rawRes.list.length === 0) {
    fails.push(`원본 OpenDART 재조회 실패 (${latestYear}년 ${fsDiv})`);
    return;
  }

  const isSrc = result.incomeStatementSource[latestYear];
  const isRawDivOrder: Array<"IS" | "CIS"> =
    isSrc === "CIS" ? ["CIS"] : ["IS", "CIS"];

  const specs: CoreMetricSpec[] = [
    {
      label: "자산총계",
      statement: "BS",
      rawDivs: ["BS"],
      rawIds: ["ifrs-full_Assets", "ifrs_Assets"],
      normIds: ["ifrs-full_Assets"],
      exactNames: ["자산총계", "자산합계", "총자산"],
    },
    {
      label: "자본총계",
      statement: "BS",
      rawDivs: ["BS"],
      rawIds: ["ifrs-full_Equity", "ifrs_Equity"],
      normIds: ["ifrs-full_Equity"],
      exactNames: ["자본총계", "자본합계", "총자본"],
      excludeNamePattern: /지배|비지배/,
    },
    {
      label: "매출액",
      statement: "IS",
      rawDivs: isRawDivOrder,
      rawIds: [
        "ifrs-full_Revenue",
        "ifrs_Revenue",
        "dart_OperatingRevenue",
        "dart_RevenueFromContractsWithCustomers",
      ],
      normIds: ["ifrs-full_Revenue", "dart_OperatingRevenue"],
      exactNames: ["매출액", "영업수익", "수익매출액", "수익", "매출"],
    },
    {
      label: "영업이익",
      statement: "IS",
      rawDivs: isRawDivOrder,
      rawIds: ["dart_OperatingIncomeLoss", "ifrs-full_OperatingIncomeLoss"],
      normIds: ["dart_OperatingIncomeLoss", "ifrs-full_OperatingIncomeLoss"],
      exactNames: ["영업이익", "영업이익손실", "영업손익"],
    },
    {
      label: "당기순이익",
      statement: "IS",
      rawDivs: isRawDivOrder,
      rawIds: ["ifrs-full_ProfitLoss", "ifrs_ProfitLoss"],
      normIds: ["ifrs-full_ProfitLoss"],
      exactNames: ["당기순이익", "당기순이익손실", "당기순손익", "연결당기순이익"],
      excludeNamePattern: /지배|비지배|계속|중단|총포괄|기타포괄/,
    },
  ];

  for (const spec of specs) {
    const rawVal = findRawMetricAmount(rawRes.list, spec);
    if (rawVal === null) continue;

    const targetRows = result.statements[spec.statement].rows;
    const normVal = findNormalizedMetricAmount(targetRows, latestYear, spec);
    if (normVal === null) {
      fails.push(
        `원본 5대 지표 누락 (${latestYear}년 ${spec.label}: 원본=${rawVal.toLocaleString()})`
      );
    } else if (normVal !== rawVal) {
      fails.push(
        `원본 5대 지표 수치 불일치 (${latestYear}년 ${spec.label}: 원본=${rawVal.toLocaleString()} vs 정규화=${normVal.toLocaleString()})`
      );
    }
  }
}

function auditStatementsContinuity(
  result: FinancialsResult,
  fails: string[],
  warns: string[]
): void {
  const { BS, IS, CF } = result.statements;
  if (BS.rows.length === 0) fails.push("재무상태표(BS) 행이 0개입니다.");
  if (IS.rows.length === 0) fails.push("손익계산서(IS) 행이 0개입니다.");
  if (CF.rows.length === 0) fails.push("현금흐름표(CF) 행이 0개입니다.");

  if (result.years.length < 10) {
    warns.push(`공시 연도 10개년 미만 (${result.years.length}개년: ${result.years[0]}~${result.years[result.years.length - 1]})`);
  }

  const latest = result.latestYear;
  const hasAny = (
    rows: NormalizedRow[],
    ids: string[],
    exactNames: string[]
  ): boolean => {
    const idSet = new Set(ids);
    const nameSet = new Set(exactNames);
    return rows.some((r) => {
      const val = r.values[latest];
      if (val === null || val === undefined) return false;
      if (r.accountId && idSet.has(r.accountId)) return true;
      return nameSet.has(normalizeAccountName(r.accountName));
    });
  };

  if (
    IS.rows.length > 0 &&
    !hasAny(IS.rows, ["ifrs-full_Revenue", "dart_OperatingRevenue"], [
      "매출액",
      "영업수익",
      "수익매출액",
      "수익",
      "매출",
    ])
  ) {
    warns.push(`IS 주요 계정 누락 (${latest}년 매출액/영업수익 미확인)`);
  }
  if (
    IS.rows.length > 0 &&
    !hasAny(IS.rows, ["ifrs-full_ProfitLoss"], [
      "당기순이익",
      "당기순이익손실",
      "당기순손익",
      "연결당기순이익",
    ])
  ) {
    warns.push(`IS 주요 계정 누락 (${latest}년 당기순이익 미확인)`);
  }

  const cfChecks = [
    {
      label: "영업활동현금흐름",
      ids: ["ifrs-full_CashFlowsFromUsedInOperatingActivities"],
      names: ["영업활동현금흐름", "영업활동으로인한현금흐름", "영업활동순현금흐름"],
    },
    {
      label: "투자활동현금흐름",
      ids: ["ifrs-full_CashFlowsFromUsedInInvestingActivities"],
      names: ["투자활동현금흐름", "투자활동으로인한현금흐름", "투자활동순현금흐름"],
    },
    {
      label: "재무활동현금흐름",
      ids: ["ifrs-full_CashFlowsFromUsedInFinancingActivities"],
      names: ["재무활동현금흐름", "재무활동으로인한현금흐름", "재무활동순현금흐름"],
    },
  ];
  if (CF.rows.length > 0) {
    for (const chk of cfChecks) {
      if (!hasAny(CF.rows, chk.ids, chk.names)) {
        warns.push(`CF 주요 계정 누락 (${latest}년 ${chk.label} 미확인)`);
      }
    }
  }

  for (const div of ["BS", "IS", "CF"] as const) {
    for (const row of result.statements[div].rows) {
      if (!row.isSummary) continue;
      if (row.values[latest] === null || row.values[latest] === undefined) continue;

      let firstNonNull = -1;
      for (let i = 0; i < result.years.length; i++) {
        const val = row.values[result.years[i]];
        if (val !== null && val !== undefined) {
          firstNonNull = i;
          break;
        }
      }
      if (firstNonNull === -1) continue;

      const gapYears: number[] = [];
      for (let i = firstNonNull + 1; i < result.years.length; i++) {
        const y = result.years[i];
        const val = row.values[y];
        if (val === null || val === undefined) {
          gapYears.push(y);
        }
      }

      if (gapYears.length > 0) {
        warns.push(
          `${div} 주요 계정 단절 경고 ('${row.accountName}': ${gapYears.join(", ")}년 공백)`
        );
      }
    }
  }
}

async function auditSingleCompany(
  target: TargetCompany,
  index: number,
  total: number,
  options: CliOptions
): Promise<StockAuditRecord> {
  const startedAt = Date.now();
  const { corp, category } = target;
  const fails: string[] = [];
  const warns: string[] = [];

  if (target.missingFromIndex) {
    return {
      index,
      total,
      stockCode: corp.stock_code,
      corpCode: corp.corp_code,
      corpName: corp.corp_name,
      category,
      status: "FAIL",
      bsRows: 0,
      isRows: 0,
      cfRows: 0,
      yearsCount: 0,
      effectiveFsSummary: "-",
      elapsedSec: (Date.now() - startedAt) / 1000,
      fails: [`data/listed_corps.json에서 종목코드 ${corp.stock_code}를 찾을 수 없습니다.`],
      warns: [],
    };
  }

  try {
    const result = await withTimeout(
      fetchTenYearFinancials(corp.corp_code, options.fsMode),
      options.timeoutMs,
      `${corp.corp_name}(${corp.stock_code})`
    );

    // 1) Balance sheet accounting identity validation
    for (const year of result.years) {
      const v = result.validation[year];
      if (!v || v.status === "MISMATCH") {
        fails.push(`BS 대차평균 불일치 (${year}년: diff=${v?.diff ?? "unknown"}원)`);
      } else if (v.status === "UNKNOWN") {
        warns.push(`BS 대차평균 확인불가 (${year}년)`);
      }
    }

    // 2) BS section sum validation (automatically skips financial companies)
    auditBsSectionSums(result, fails);

    // 3) OpenDART raw JSON vs normalized 5 core metrics
    await withTimeout(
      auditRawVsNormalizedFiveMetrics(result, options.fsMode, fails),
      options.timeoutMs,
      `${corp.corp_name} raw comparison`
    );

    // 4) IS/CF core line checks & summary continuity
    auditStatementsContinuity(result, fails, warns);

    // 5) Excel workbook generation check
    try {
      const buffer = await buildFinancialsWorkbook(result, {
        unit: 100000000,
        order: "asc",
      });
      if (!Buffer.isBuffer(buffer) || buffer.length < 1000 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        fails.push("엑셀 버퍼 생성 실패 (유효한 ZIP/XLSX 헤더가 아님)");
      }
    } catch (excelErr) {
      fails.push(
        `엑셀 버퍼 생성 오류: ${excelErr instanceof Error ? excelErr.message : String(excelErr)}`
      );
    }

    const status: AuditStatus =
      fails.length > 0 ? "FAIL" : warns.length > 0 ? "WARN" : "PASS";

    return {
      index,
      total,
      stockCode: corp.stock_code,
      corpCode: corp.corp_code,
      corpName: corp.corp_name,
      category,
      status,
      bsRows: result.statements.BS.rows.length,
      isRows: result.statements.IS.rows.length,
      cfRows: result.statements.CF.rows.length,
      yearsCount: result.years.length,
      effectiveFsSummary: result.effectiveFsSummary,
      elapsedSec: (Date.now() - startedAt) / 1000,
      fails,
      warns,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const isMissingFiling =
      err instanceof Error &&
      "code" in err &&
      (err as { code?: unknown }).code === "013";

    if (isMissingFiling && options.selectionMode === "count") {
      warns.push(`최근 2개년 사업보고서 미공시 (013): ${errMsg}`);
      return {
        index,
        total,
        stockCode: corp.stock_code,
        corpCode: corp.corp_code,
        corpName: corp.corp_name,
        category,
        status: "WARN",
        bsRows: 0,
        isRows: 0,
        cfRows: 0,
        yearsCount: 0,
        effectiveFsSummary: "-",
        elapsedSec: (Date.now() - startedAt) / 1000,
        fails: [],
        warns,
      };
    }

    fails.push(`조회/정규화 예외: ${errMsg}`);
    return {
      index,
      total,
      stockCode: corp.stock_code,
      corpCode: corp.corp_code,
      corpName: corp.corp_name,
      category,
      status: "FAIL",
      bsRows: 0,
      isRows: 0,
      cfRows: 0,
      yearsCount: 0,
      effectiveFsSummary: "-",
      elapsedSec: (Date.now() - startedAt) / 1000,
      fails,
      warns,
    };
  }
}

function buildReportMarkdown(
  records: StockAuditRecord[],
  options: CliOptions,
  totalSec: number,
  timestampReadable: string
): string {
  const passCount = records.filter((r) => r.status === "PASS").length;
  const warnCount = records.filter((r) => r.status === "WARN").length;
  const failCount = records.filter((r) => r.status === "FAIL").length;
  const flagged = records.filter((r) => r.status !== "PASS");

  const lines: string[] = [
    "# OpenDART 스트레스 & 회계 감사 리포트",
    "",
    `- **실행 시각**: ${timestampReadable}`,
    `- **실행 모드**: ${options.selectionMode}${options.selectionMode === "count" ? ` (count=${options.count}, seed=${options.seed})` : ""}`,
    `- **조회 옵션**: fsMode=${options.fsMode}, delay=${options.delayMs}ms, timeout=${options.timeoutMs}ms`,
    `- **총 소요 시간**: ${totalSec.toFixed(1)}s`,
    `- **결과 요약**: 총 ${records.length}종목 — PASS **${passCount}** / WARN **${warnCount}** / FAIL **${failCount}**`,
    "",
  ];

  if (flagged.length === 0) {
    lines.push("## 상세 내역", "", "모든 테스트 종목이 경고 및 실패 없이 `PASS`했습니다.");
    return lines.join("\n") + "\n";
  }

  const failRecords = flagged.filter((r) => r.status === "FAIL");
  const warnRecords = flagged.filter((r) => r.status === "WARN");

  if (failRecords.length > 0) {
    lines.push(`## FAIL 종목 (${failRecords.length}건)`, "");
    for (const r of failRecords) {
      lines.push(
        `### ${r.corpName} (${r.stockCode})${r.category ? ` · ${r.category}` : ""}`,
        `- **상태**: FAIL | **연도수**: ${r.yearsCount} (${r.effectiveFsSummary}) | **행 수**: BS:${r.bsRows} IS:${r.isRows} CF:${r.cfRows} | **소요**: ${r.elapsedSec.toFixed(1)}s`
      );
      for (const f of r.fails) lines.push(`- [FAIL] ${f}`);
      for (const w of r.warns) lines.push(`- [WARN] ${w}`);
      lines.push("");
    }
  }

  if (warnRecords.length > 0) {
    lines.push(`## WARN 종목 (${warnRecords.length}건)`, "");
    for (const r of warnRecords) {
      lines.push(
        `### ${r.corpName} (${r.stockCode})${r.category ? ` · ${r.category}` : ""}`,
        `- **상태**: WARN | **연도수**: ${r.yearsCount} (${r.effectiveFsSummary}) | **행 수**: BS:${r.bsRows} IS:${r.isRows} CF:${r.cfRows} | **소요**: ${r.elapsedSec.toFixed(1)}s`
      );
      for (const w of r.warns) lines.push(`- [WARN] ${w}`);
      lines.push("");
    }
  }

  return lines.join("\n");
}

async function run(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const targets = selectTargets(options);
  const startedAll = Date.now();
  const stamp = formatKstTimestamp();

  console.log(
    `=== OpenDART 스트레스 테스트 시작 (모드=${options.selectionMode}, 대상=${targets.length}종목, delay=${options.delayMs}ms) ===`
  );

  const records: StockAuditRecord[] = [];
  for (let i = 0; i < targets.length; i++) {
    if (i > 0 && options.delayMs > 0) {
      await sleep(options.delayMs);
    }

    const record = await auditSingleCompany(targets[i], i + 1, targets.length, options);
    records.push(record);

    const detailSuffix =
      record.status === "FAIL"
        ? ` | ${record.fails[0] ?? ""}`
        : record.status === "WARN"
          ? ` | ${record.warns[0] ?? ""}`
          : "";
    console.log(
      `[${record.index}/${record.total}] ${record.corpName}(${record.stockCode}) | ${record.status} | BS:${record.bsRows} IS:${record.isRows} CF:${record.cfRows} | ${record.elapsedSec.toFixed(1)}s${detailSuffix}`
    );
  }

  const totalSec = (Date.now() - startedAll) / 1000;
  const passCount = records.filter((r) => r.status === "PASS").length;
  const warnCount = records.filter((r) => r.status === "WARN").length;
  const failCount = records.filter((r) => r.status === "FAIL").length;

  const reportsDir = path.resolve(process.cwd(), "scripts", "reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, `stress-report-${stamp.fileStamp}.md`);
  fs.writeFileSync(
    reportPath,
    buildReportMarkdown(records, options, totalSec, stamp.readable),
    "utf8"
  );

  console.log(
    `\n=== 완료 (${totalSec.toFixed(1)}s): PASS ${passCount} / WARN ${warnCount} / FAIL ${failCount} ===`
  );
  console.log(`리포트 저장: ${path.relative(process.cwd(), reportPath)}`);

  if (failCount > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("스트레스 테스트 실행 오류:", err);
  process.exit(1);
});
