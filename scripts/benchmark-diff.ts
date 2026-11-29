import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

import { getListedCorps } from "../src/lib/dart/client";
import { fetchTenYearFinancials } from "../src/lib/dart/fetcher";
import type {
  BalanceSheetValidationStatus,
  FinancialsResult,
  FsDiv,
  IncomeStatementSource,
  StatementDiv,
} from "../src/lib/dart/types";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

interface BenchmarkTarget {
  stockCode: string;
  role: string;
}

const BENCHMARK_STOCKS: BenchmarkTarget[] = [
  { stockCode: "005930", role: "대형 연결" },
  { stockCode: "035420", role: "CIS 단일 공시" },
  { stockCode: "002960", role: "별도 전용" },
  { stockCode: "130580", role: "코스닥 병합" },
  { stockCode: "036800", role: "코스닥 혼합·IS/CF 세부" },
  { stockCode: "079940", role: "BS 다단계 롤업 정리" },
  { stockCode: "003550", role: "지주사" },
  { stockCode: "000100", role: "제약/바이오" },
  { stockCode: "000720", role: "건설" },
  { stockCode: "004310", role: "비12월 결산(11월)" },
];

const SNAPSHOT_FILE = path.resolve(
  process.cwd(),
  "scripts",
  "snapshots",
  "benchmarks.json"
);

interface CliOptions {
  update: boolean;
  tickers: string[] | null;
  delayMs: number;
  timeoutMs: number;
}

interface BenchmarkRowSnapshot {
  key: string;
  accountName: string;
  accountId: string | null;
  isSummary: boolean;
  isPerShare: boolean;
  values: Record<string, number | null>;
}

interface BenchmarkCompanySnapshot {
  stockCode: string;
  corpCode: string;
  corpName: string;
  role: string;
  effectiveFsSummary: string;
  latestYear: number;
  years: number[];
  yearFsDiv: Record<string, FsDiv | null>;
  incomeStatementSource: Record<string, IncomeStatementSource | null>;
  validation: Record<
    string,
    { status: BalanceSheetValidationStatus; diff: number | null }
  >;
  statements: Record<StatementDiv, BenchmarkRowSnapshot[]>;
}

interface BenchmarkSuiteFile {
  schemaVersion: 1;
  updatedAt: string;
  benchmarks: Record<string, BenchmarkCompanySnapshot>;
}

function printHelp(): void {
  console.log(`사용법: npx tsx scripts/benchmark-diff.ts [옵션]

옵션:
  --update                10개 벤치마크 기준 스냅샷(scripts/snapshots/benchmarks.json) 생성·갱신
  --tickers=005930,...    일부 벤치마크 종목코드만 선택 실행
  --delay=<ms>            종목 간 대기 시간 ms (기본: 500)
  --timeout=<ms>          종목당 제한 시간 ms (기본: 45000)
  --help                  도움말 출력`);
}

function parseNonNegativeInt(raw: string, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${flag} 값은 0 이상의 정수여야 합니다: "${raw}"`);
  }
  return n;
}

function parsePositiveInt(raw: string, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${flag} 값은 1 이상의 정수여야 합니다: "${raw}"`);
  }
  return n;
}

function parseCliArgs(argv: string[]): CliOptions {
  let update = false;
  let tickers: string[] | null = null;
  let delayMs = 500;
  let timeoutMs = 45000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }

    if (arg === "--update") {
      update = true;
      continue;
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

    if (key === "--tickers") {
      tickers = readVal()
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      if (tickers.length === 0) {
        throw new Error("--tickers 목록이 비어 있습니다.");
      }
    } else if (key === "--delay") {
      delayMs = parseNonNegativeInt(readVal(), "--delay");
    } else if (key === "--timeout") {
      timeoutMs = parsePositiveInt(readVal(), "--timeout");
    } else {
      throw new Error(`알 수 없는 옵션입니다: ${arg}`);
    }
  }

  return { update, tickers, delayMs, timeoutMs };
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
  iso: string;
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
    iso: `${y}-${m}-${d}T${hh}:${mm}:${ss}+09:00`,
  };
}

function serializeResult(
  result: FinancialsResult,
  role: string
): BenchmarkCompanySnapshot {
  const years = [...result.years];

  const yearFsDiv: Record<string, FsDiv | null> = {};
  const incomeStatementSource: Record<string, IncomeStatementSource | null> = {};
  const validation: Record<
    string,
    { status: BalanceSheetValidationStatus; diff: number | null }
  > = {};

  for (const y of years) {
    yearFsDiv[String(y)] = result.yearFsDiv[y] ?? null;
    incomeStatementSource[String(y)] = result.incomeStatementSource[y] ?? null;
    const v = result.validation[y];
    validation[String(y)] = {
      status: v?.status ?? "UNKNOWN",
      diff: v?.diff ?? null,
    };
  }

  const statements = {} as Record<StatementDiv, BenchmarkRowSnapshot[]>;
  for (const div of ["BS", "IS", "CF"] as const) {
    statements[div] = result.statements[div].rows.map((row) => {
      const values: Record<string, number | null> = {};
      for (const y of years) {
        values[String(y)] = row.values[y] ?? null;
      }
      return {
        key: row.key,
        accountName: row.accountName,
        accountId: row.accountId,
        isSummary: row.isSummary,
        isPerShare: Boolean(row.isPerShare),
        values,
      };
    });
  }

  return {
    stockCode: result.corp.stock_code,
    corpCode: result.corp.corp_code,
    corpName: result.corp.corp_name,
    role,
    effectiveFsSummary: result.effectiveFsSummary,
    latestYear: result.latestYear,
    years,
    yearFsDiv,
    incomeStatementSource,
    validation,
    statements,
  };
}

function compareSnapshots(
  baseline: BenchmarkCompanySnapshot,
  actual: BenchmarkCompanySnapshot
): string[] {
  const diffs: string[] = [];

  if (baseline.effectiveFsSummary !== actual.effectiveFsSummary) {
    diffs.push(
      `effectiveFsSummary 변경: '${baseline.effectiveFsSummary}' -> '${actual.effectiveFsSummary}'`
    );
  }
  if (baseline.latestYear !== actual.latestYear) {
    diffs.push(
      `latestYear 변경: ${baseline.latestYear} -> ${actual.latestYear}`
    );
  }
  if (baseline.years.join(",") !== actual.years.join(",")) {
    diffs.push(
      `years 목록 변경: [${baseline.years.join(",")}] -> [${actual.years.join(",")}]`
    );
  }

  const allYears = Array.from(new Set([...baseline.years, ...actual.years])).sort(
    (a, b) => a - b
  );

  for (const y of allYears) {
    const key = String(y);
    if (baseline.yearFsDiv[key] !== actual.yearFsDiv[key]) {
      diffs.push(
        `yearFsDiv[${y}] 변경: ${baseline.yearFsDiv[key]} -> ${actual.yearFsDiv[key]}`
      );
    }
    if (baseline.incomeStatementSource[key] !== actual.incomeStatementSource[key]) {
      diffs.push(
        `incomeStatementSource[${y}] 변경: ${baseline.incomeStatementSource[key]} -> ${actual.incomeStatementSource[key]}`
      );
    }
    const baseVal = baseline.validation[key];
    const actVal = actual.validation[key];
    if (
      baseVal?.status !== actVal?.status ||
      baseVal?.diff !== actVal?.diff
    ) {
      diffs.push(
        `validation[${y}] 변경: ${baseVal?.status}(${baseVal?.diff}) -> ${actVal?.status}(${actVal?.diff})`
      );
    }
  }

  for (const div of ["BS", "IS", "CF"] as const) {
    const baseRows = baseline.statements[div];
    const actRows = actual.statements[div];

    if (baseRows.length !== actRows.length) {
      diffs.push(
        `${div} 행 수 변경: ${baseRows.length}행 -> ${actRows.length}행`
      );
    }

    const baseByKey = new Map(baseRows.map((r, idx) => [r.key, { row: r, idx }]));
    const actByKey = new Map(actRows.map((r, idx) => [r.key, { row: r, idx }]));

    for (const [key, entry] of baseByKey.entries()) {
      if (!actByKey.has(key)) {
        diffs.push(`${div} 행 삭제됨: [${entry.row.accountName}] (${key})`);
      }
    }

    for (const [key, entry] of actByKey.entries()) {
      if (!baseByKey.has(key)) {
        diffs.push(`${div} 행 추가됨: [${entry.row.accountName}] (${key})`);
      }
    }

    for (const [key, baseEntry] of baseByKey.entries()) {
      const actEntry = actByKey.get(key);
      if (!actEntry) continue;

      if (baseEntry.idx !== actEntry.idx) {
        diffs.push(
          `${div} 행 순서 변경 [${baseEntry.row.accountName}]: #${baseEntry.idx + 1} -> #${actEntry.idx + 1}`
        );
      }

      const b = baseEntry.row;
      const a = actEntry.row;
      if (b.accountName !== a.accountName) {
        diffs.push(`${div} 계정명 변경 (${key}): '${b.accountName}' -> '${a.accountName}'`);
      }
      if (b.accountId !== a.accountId) {
        diffs.push(`${div} XBRL ID 변경 [${b.accountName}]: ${b.accountId} -> ${a.accountId}`);
      }
      if (b.isSummary !== a.isSummary || b.isPerShare !== a.isPerShare) {
        diffs.push(
          `${div} 속성 변경 [${b.accountName}]: isSummary=${b.isSummary}->${a.isSummary}, isPerShare=${b.isPerShare}->${a.isPerShare}`
        );
      }

      for (const y of allYears) {
        const yKey = String(y);
        const bv = b.values[yKey] ?? null;
        const av = a.values[yKey] ?? null;
        if (bv !== av) {
          diffs.push(
            `${div} 수치 변경 [${b.accountName} / ${y}년]: ${bv ?? "null"} -> ${av ?? "null"}`
          );
        }
      }
    }
  }

  return diffs;
}

async function run(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const corps = getListedCorps();
  const byStockCode = new Map(corps.map((c) => [c.stock_code, c]));
  const stamp = formatKstTimestamp();

  const targets = options.tickers
    ? options.tickers.map((t) => {
        const presetMatch = BENCHMARK_STOCKS.find((b) => b.stockCode === t);
        return { stockCode: t, role: presetMatch?.role ?? "사용자 지정" };
      })
    : BENCHMARK_STOCKS;

  let baselineFile: BenchmarkSuiteFile | null = null;
  if (fs.existsSync(SNAPSHOT_FILE)) {
    baselineFile = JSON.parse(
      fs.readFileSync(SNAPSHOT_FILE, "utf8")
    ) as BenchmarkSuiteFile;
  }

  if (!options.update && !baselineFile) {
    console.error(
      `기준 스냅샷 파일이 없습니다: ${path.relative(process.cwd(), SNAPSHOT_FILE)}\n먼저 'npm run test:benchmark:update'를 실행해 기준 스냅샷을 생성해 주세요.`
    );
    process.exit(1);
  }

  console.log(
    options.update
      ? `=== 벤치마크 기준 스냅샷 갱신 시작 (${targets.length}종목) ===`
      : `=== 벤치마크 0-DIFF 회귀 검증 시작 (${targets.length}종목) ===`
  );

  const startedAll = Date.now();
  const nextBenchmarks: Record<string, BenchmarkCompanySnapshot> =
    options.update && options.tickers && baselineFile
      ? { ...baselineFile.benchmarks }
      : {};

  let totalDiffs = 0;
  let errorCount = 0;
  const companyDiffReports: Array<{
    corpName: string;
    stockCode: string;
    role: string;
    diffs: string[];
  }> = [];

  for (let i = 0; i < targets.length; i++) {
    if (i > 0 && options.delayMs > 0) {
      await sleep(options.delayMs);
    }

    const target = targets[i];
    const corp = byStockCode.get(target.stockCode);
    if (!corp) {
      errorCount++;
      console.error(
        `[${i + 1}/${targets.length}] ${target.stockCode} | ERROR | listed_corps.json에 종목이 없습니다.`
      );
      continue;
    }

    const t0 = Date.now();
    try {
      const result = await withTimeout(
        fetchTenYearFinancials(corp.corp_code, "AUTO"),
        options.timeoutMs,
        `${corp.corp_name}(${corp.stock_code})`
      );
      const snapshot = serializeResult(result, target.role);
      const elapsedSec = (Date.now() - t0) / 1000;

      if (options.update) {
        nextBenchmarks[target.stockCode] = snapshot;
        console.log(
          `[${i + 1}/${targets.length}] ${corp.corp_name}(${corp.stock_code}) [${target.role}] | SAVED | BS:${snapshot.statements.BS.length} IS:${snapshot.statements.IS.length} CF:${snapshot.statements.CF.length} | ${elapsedSec.toFixed(1)}s`
        );
        continue;
      }

      const baseline = baselineFile!.benchmarks[target.stockCode];
      if (!baseline) {
        errorCount++;
        console.error(
          `[${i + 1}/${targets.length}] ${corp.corp_name}(${corp.stock_code}) | MISSING_BASELINE | 스냅샷에 종목이 없습니다.`
        );
        continue;
      }

      const diffs = compareSnapshots(baseline, snapshot);
      if (diffs.length === 0) {
        console.log(
          `[${i + 1}/${targets.length}] ${corp.corp_name}(${corp.stock_code}) [${target.role}] | 0-DIFF | BS:${snapshot.statements.BS.length} IS:${snapshot.statements.IS.length} CF:${snapshot.statements.CF.length} | ${elapsedSec.toFixed(1)}s`
        );
      } else {
        totalDiffs += diffs.length;
        companyDiffReports.push({
          corpName: corp.corp_name,
          stockCode: corp.stock_code,
          role: target.role,
          diffs,
        });
        console.log(
          `[${i + 1}/${targets.length}] ${corp.corp_name}(${corp.stock_code}) [${target.role}] | DIFF (${diffs.length}건) | BS:${snapshot.statements.BS.length} IS:${snapshot.statements.IS.length} CF:${snapshot.statements.CF.length} | ${elapsedSec.toFixed(1)}s`
        );
        for (const d of diffs.slice(0, 20)) {
          console.log(`    - ${d}`);
        }
        if (diffs.length > 20) {
          console.log(`    ... 외 ${diffs.length - 20}건`);
        }
      }
    } catch (err) {
      errorCount++;
      const elapsedSec = (Date.now() - t0) / 1000;
      console.error(
        `[${i + 1}/${targets.length}] ${corp.corp_name}(${corp.stock_code}) | ERROR | ${elapsedSec.toFixed(1)}s | ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const totalSec = (Date.now() - startedAll) / 1000;

  if (options.update) {
    if (errorCount > 0) {
      console.error(`\n❌ ${errorCount}개 종목 수집 실패로 스냅샷을 저장하지 않았습니다.`);
      process.exit(1);
    }

    fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
    const out: BenchmarkSuiteFile = {
      schemaVersion: 1,
      updatedAt: stamp.iso,
      benchmarks: nextBenchmarks,
    };
    fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(out, null, 2) + "\n", "utf8");
    console.log(
      `\n✅ 벤치마크 스냅샷 저장 완료 (${Object.keys(nextBenchmarks).length}종목, ${totalSec.toFixed(1)}s): ${path.relative(process.cwd(), SNAPSHOT_FILE)}`
    );
    return;
  }

  if (companyDiffReports.length > 0) {
    const reportsDir = path.resolve(process.cwd(), "scripts", "reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    const diffReportPath = path.join(
      reportsDir,
      `benchmark-diff-${stamp.fileStamp}.md`
    );
    const mdLines = [
      "# OpenDART 벤치마크 회귀 DIFF 리포트",
      "",
      `- **실행 시각**: ${stamp.iso}`,
      `- **총 DIFF 건수**: ${totalDiffs}건 (${companyDiffReports.length}종목)`,
      "",
    ];
    for (const rep of companyDiffReports) {
      mdLines.push(`## ${rep.corpName} (${rep.stockCode}) · ${rep.role} (${rep.diffs.length}건)`, "");
      for (const d of rep.diffs) mdLines.push(`- ${d}`);
      mdLines.push("");
    }
    fs.writeFileSync(diffReportPath, mdLines.join("\n"), "utf8");
    console.log(`\nDIFF 상세 리포트 저장: ${path.relative(process.cwd(), diffReportPath)}`);
  }

  console.log(
    `\n=== 벤치마크 비교 완료 (${totalSec.toFixed(1)}s): DIFF ${totalDiffs}건, 오류 ${errorCount}건 ===`
  );

  if (totalDiffs > 0 || errorCount > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("벤치마크 실행 오류:", err);
  process.exit(1);
});
