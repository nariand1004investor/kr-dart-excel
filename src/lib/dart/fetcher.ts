import {
  DartApiError,
  fetchSingleAccountAll,
  findCorpByCode,
} from "./client";
import {
  extractYearSlicesFromReport,
  normalizeFinancials,
} from "./normalizer";
import type {
  FetchedReport,
  FinancialsResult,
  FsMode,
} from "./types";

const MIN_DART_XBRL_YEAR = 2015;

function hasAnyValidStatementData(report: FetchedReport): boolean {
  const slices = extractYearSlicesFromReport(report);
  for (const slice of slices.values()) {
    if (
      slice.bs.length > 0 ||
      slice.is.length > 0 ||
      slice.cf.length > 0
    ) {
      return true;
    }
  }
  return false;
}

async function fetchReportForYear(
  corpCode: string,
  year: number,
  fsMode: FsMode
): Promise<FetchedReport | null> {
  if (year < MIN_DART_XBRL_YEAR) {
    return null;
  }

  if (fsMode === "CFS" || fsMode === "OFS") {
    const res = await fetchSingleAccountAll({
      corpCode,
      bsnsYear: year,
      fsDiv: fsMode,
    });
    if (res.status === "013" || res.list.length === 0) {
      return null;
    }
    const report: FetchedReport = {
      reportYear: year,
      fsDiv: fsMode,
      rows: res.list,
    };
    return hasAnyValidStatementData(report) ? report : null;
  }

  // AUTO mode: try CFS first, fallback to OFS on 013 or empty valid statement rows
  const cfsRes = await fetchSingleAccountAll({
    corpCode,
    bsnsYear: year,
    fsDiv: "CFS",
  });

  if (cfsRes.status === "000" && cfsRes.list.length > 0) {
    const cfsReport: FetchedReport = {
      reportYear: year,
      fsDiv: "CFS",
      rows: cfsRes.list,
    };
    if (hasAnyValidStatementData(cfsReport)) {
      return cfsReport;
    }
  }

  const ofsRes = await fetchSingleAccountAll({
    corpCode,
    bsnsYear: year,
    fsDiv: "OFS",
  });

  if (ofsRes.status === "013" || ofsRes.list.length === 0) {
    return null;
  }

  const ofsReport: FetchedReport = {
    reportYear: year,
    fsDiv: "OFS",
    rows: ofsRes.list,
  };
  return hasAnyValidStatementData(ofsReport) ? ofsReport : null;
}

export async function detectLatestYear(
  corpCode: string,
  fsMode: FsMode
): Promise<{ latestYear: number; latestReport: FetchedReport }> {
  const currentYear = new Date().getFullYear();
  const candidates = [currentYear - 1, currentYear - 2];

  for (const year of candidates) {
    const report = await fetchReportForYear(corpCode, year, fsMode);
    if (report) {
      return { latestYear: year, latestReport: report };
    }
  }

  throw new DartApiError(
    "013",
    404,
    "최근 사업보고서(최근 2개년 기준) 재무제표 데이터를 찾을 수 없습니다."
  );
}

export async function fetchTenYearFinancials(
  corpCode: string,
  fsMode: FsMode = "AUTO"
): Promise<FinancialsResult> {
  const { latestYear, latestReport } = await detectLatestYear(corpCode, fsMode);
  const startYear = latestYear - 9;

  const anchorYears = [latestYear - 3, latestYear - 6, latestYear - 9].filter(
    (y) => y >= MIN_DART_XBRL_YEAR
  );

  const fetchedReportYears = new Set<number>([latestYear, ...anchorYears]);
  const anchorReports = await Promise.all(
    anchorYears.map((y) => fetchReportForYear(corpCode, y, fsMode))
  );

  const reports: FetchedReport[] = [latestReport];
  for (const rep of anchorReports) {
    if (rep) {
      reports.push(rep);
    }
  }

  // Inspect coverage across [latestYear - 9 .. latestYear] to identify gap years
  const coverage = new Map<
    number,
    { hasBS: boolean; hasIS: boolean; hasCF: boolean }
  >();
  for (let y = startYear; y <= latestYear; y++) {
    coverage.set(y, { hasBS: false, hasIS: false, hasCF: false });
  }

  for (const rep of reports) {
    const slices = extractYearSlicesFromReport(rep);
    for (const [y, slice] of slices.entries()) {
      const cov = coverage.get(y);
      if (!cov) {
        continue;
      }
      if (slice.bs.length > 0) cov.hasBS = true;
      if (slice.is.length > 0) cov.hasIS = true;
      if (slice.cf.length > 0) cov.hasCF = true;
    }
  }

  const gapYears: number[] = [];
  for (let y = startYear; y <= latestYear; y++) {
    if (y < MIN_DART_XBRL_YEAR || fetchedReportYears.has(y)) {
      continue;
    }
    const cov = coverage.get(y)!;
    // Fetch gap-fill only if any of the 3 statements is completely empty for year y
    if (!cov.hasBS || !cov.hasIS || !cov.hasCF) {
      gapYears.push(y);
    }
  }

  if (gapYears.length > 0) {
    const gapReports = await Promise.all(
      gapYears.map((y) => fetchReportForYear(corpCode, y, fsMode))
    );
    for (const rep of gapReports) {
      if (rep) {
        reports.push(rep);
      }
    }
  }

  const corp = findCorpByCode(corpCode) ?? {
    corp_code: corpCode,
    corp_name: corpCode,
    stock_code: "",
  };

  return normalizeFinancials({
    corp,
    fsMode,
    latestYear,
    reports,
  });
}
