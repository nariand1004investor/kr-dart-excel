"use client";

import { useMemo, useState } from "react";
import type {
  DownloadQuotaInfo,
  ExcelUnit,
  FinancialsResult,
  FsDiv,
  StatementDiv,
  YearOrder,
} from "@/lib/dart/types";

interface FinancialsResultViewProps {
  data: FinancialsResult;
  unit: ExcelUnit;
  order: YearOrder;
  isDownloading: boolean;
  downloadError: string | null;
  downloadQuota: DownloadQuotaInfo | null;
  isQuotaExhaustedBannerVisible: boolean;
  onDownloadExcel: () => void;
}

const STATEMENT_TABS: Array<{ div: StatementDiv; label: string }> = [
  { div: "BS", label: "재무상태표" },
  { div: "IS", label: "손익계산서" },
  { div: "CF", label: "현금흐름표" },
];

const UNIT_LABEL: Record<ExcelUnit, string> = {
  1: "원",
  1000000: "백만원",
  100000000: "억원",
};

function formatScaledValue(
  rawValue: number | null | undefined,
  unit: ExcelUnit,
  isPerShare = false
): { text: string; isNegative: boolean; isEmpty: boolean } {
  if (rawValue === null || rawValue === undefined) {
    return { text: "-", isNegative: false, isEmpty: true };
  }

  if (isPerShare || unit === 1) {
    const rounded = Math.round(rawValue);
    const cleaned = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
    return {
      text: cleaned.toLocaleString("ko-KR"),
      isNegative: cleaned < 0,
      isEmpty: false,
    };
  }

  const rawScaled = rawValue / unit;
  if (rawScaled < 0 && Math.abs(rawScaled) < 0.05) {
    return {
      text: (0).toLocaleString("ko-KR", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
      isNegative: false,
      isEmpty: false,
    };
  }

  const scaled = Number(rawScaled.toFixed(1));
  const normalized = Object.is(scaled, -0) || scaled === 0 ? 0 : scaled;
  return {
    text: normalized.toLocaleString("ko-KR", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
    isNegative: normalized < 0,
    isEmpty: false,
  };
}

function isRowPerShare(row: {
  isPerShare?: boolean;
  accountId: string | null;
  accountName: string;
}): boolean {
  if (typeof row.isPerShare === "boolean") {
    return row.isPerShare;
  }
  if (row.accountId && /Earnings(?:Loss)?PerShare/i.test(row.accountId)) {
    return true;
  }
  return /주당이익|주당손익|주당순이익|주당순손실|주당순손익/.test(
    row.accountName
  );
}

export default function FinancialsResultView({
  data,
  unit,
  order,
  isDownloading,
  downloadError,
  downloadQuota,
  isQuotaExhaustedBannerVisible,
  onDownloadExcel,
}: FinancialsResultViewProps) {
  const [activeTab, setActiveTab] = useState<StatementDiv>("BS");
  const [accountFilter, setAccountFilter] = useState("");
  const [showXbrlCode, setShowXbrlCode] = useState(false);

  const isQuotaExhausted =
    downloadQuota !== null && downloadQuota.remaining <= 0;
  const isQuotaLow =
    downloadQuota !== null &&
    downloadQuota.remaining > 0 &&
    downloadQuota.remaining <= 5;

  const isMixed = useMemo(() => {
    const seen = new Set<FsDiv>();
    for (const y of data.years) {
      const div = data.yearFsDiv[y];
      if (div === "CFS" || div === "OFS") {
        seen.add(div);
      }
    }
    return seen.size > 1 || data.effectiveFsSummary === "혼합";
  }, [data.years, data.yearFsDiv, data.effectiveFsSummary]);

  const orderedYears = useMemo(
    () => (order === "desc" ? [...data.years].reverse() : [...data.years]),
    [data.years, order]
  );

  const validationSummary = useMemo(() => {
    let validCount = 0;
    const mismatchYears: number[] = [];
    let unknownCount = 0;

    for (const year of data.years) {
      const status = data.validation[year]?.status ?? "UNKNOWN";
      if (status === "VALID") {
        validCount++;
      } else if (status === "MISMATCH") {
        mismatchYears.push(year);
      } else {
        unknownCount++;
      }
    }

    if (mismatchYears.length > 0) {
      return {
        tone: "red" as const,
        label: `대차평균 차이 발생 (${mismatchYears.length}개년)`,
        detail: `불일치 연도: ${mismatchYears.join(", ")}`,
      };
    }

    if (validCount === data.years.length && data.years.length > 0) {
      return {
        tone: "emerald" as const,
        label: "대차평균 전 연도 일치",
        detail: `${validCount}개년 모두 자산 = 부채 + 자본 일치`,
      };
    }

    return {
      tone: "gray" as const,
      label: `대차평균 일치 ${validCount}/${data.years.length}개년`,
      detail:
        unknownCount > 0
          ? `${unknownCount}개년은 합계 계정 미공시로 확인불가`
          : undefined,
    };
  }, [data.years, data.validation]);

  const hasCisYears = useMemo(
    () => data.years.some((y) => data.incomeStatementSource[y] === "CIS"),
    [data.years, data.incomeStatementSource]
  );

  const activeStatement = data.statements[activeTab];

  const filteredRows = useMemo(() => {
    const q = accountFilter.trim().toLowerCase();
    if (!q) {
      return activeStatement.rows;
    }
    return activeStatement.rows.filter(
      (row) =>
        row.accountName.toLowerCase().includes(q) ||
        (row.accountId && row.accountId.toLowerCase().includes(q))
    );
  }, [activeStatement.rows, accountFilter]);

  const startYear =
    data.years.length > 0 ? data.years[0] : data.requestedYearRange.start;
  const endYear =
    data.years.length > 0
      ? data.years[data.years.length - 1]
      : data.requestedYearRange.end;

  return (
    <div className="space-y-4">
      {/* Company Summary Card */}
      <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-2xs">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-extrabold tracking-tight text-gray-900">
                {data.corp.corp_name}
              </h2>
              {data.corp.stock_code && (
                <span className="rounded-md bg-gray-100 px-2 py-0.5 font-mono text-xs font-semibold text-gray-700">
                  {data.corp.stock_code}
                </span>
              )}
              <span className="text-xs font-medium text-gray-500">
                {startYear} ~ {endYear} ({data.years.length}개년)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  data.effectiveFsSummary === "연결"
                    ? "bg-blue-50 text-blue-700 border border-blue-200"
                    : data.effectiveFsSummary === "별도"
                      ? "bg-slate-100 text-slate-700 border border-slate-200"
                      : "bg-amber-50 text-amber-800 border border-amber-200"
                }`}
              >
                기준: {data.effectiveFsSummary}
              </span>

              {isMixed && (
                <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                  연결·별도 혼합 공시 기간 포함
                </span>
              )}

              <span
                title={validationSummary.detail}
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  validationSummary.tone === "emerald"
                    ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                    : validationSummary.tone === "red"
                      ? "border border-red-200 bg-red-50 text-red-700"
                      : "border border-gray-200 bg-gray-50 text-gray-600"
                }`}
              >
                {validationSummary.label}
              </span>

              {hasCisYears && (
                <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-700">
                  포괄손익계산서(CIS) 통합
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col items-stretch sm:items-end gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onDownloadExcel}
              disabled={isDownloading || isQuotaExhausted}
              className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold shadow-xs transition-colors ${
                isQuotaExhausted
                  ? "cursor-not-allowed bg-gray-200 text-gray-500"
                  : "cursor-pointer bg-blue-600 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
              }`}
            >
              {isDownloading ? (
                <>
                  <svg
                    className="h-4 w-4 animate-spin"
                    viewBox="0 0 24 24"
                    fill="none"
                  >
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                    />
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                    />
                  </svg>
                  엑셀 생성 중...
                </>
              ) : isQuotaExhausted ? (
                "오늘 다운로드 한도 소진"
              ) : (
                <>
                  <svg
                    className="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3"
                    />
                  </svg>
                  엑셀 다운로드 (.xlsx)
                </>
              )}
            </button>

            {downloadQuota !== null && (
              <p
                className={`text-center sm:text-right text-xs tabular-nums ${
                  isQuotaExhausted
                    ? "font-semibold text-red-600"
                    : isQuotaLow
                      ? "font-semibold text-orange-600"
                      : "font-medium text-gray-500"
                }`}
              >
                오늘 남은 다운로드: {downloadQuota.remaining} /{" "}
                {downloadQuota.limit}회
              </p>
            )}
          </div>
        </div>

        {(data.warnings.length > 0 ||
          downloadError ||
          isQuotaExhaustedBannerVisible) && (
          <div className="mt-3.5 space-y-1.5 border-t border-gray-100 pt-3">
            {isQuotaExhaustedBannerVisible && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs font-medium text-amber-900"
              >
                <span className="mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                <span>
                  오늘의 엑셀 다운로드 한도({downloadQuota?.limit ?? 30}회)에
                  도달했습니다. 내일 자정(KST 00:00)에 초기화됩니다. 웹에서
                  재무제표 조회는 계속 이용하실 수 있습니다.
                </span>
              </div>
            )}
            {data.warnings.map((warning, idx) => (
              <p
                key={idx}
                className="flex items-start gap-1.5 text-xs text-amber-700"
              >
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                <span>{warning}</span>
              </p>
            ))}
            {downloadError && (
              <p className="flex items-start gap-1.5 text-xs font-medium text-red-600">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
                <span>{downloadError}</span>
              </p>
            )}
          </div>
        )}
      </section>

      {/* Tabs + Table Controls */}
      <section className="rounded-2xl border border-gray-200 bg-white shadow-2xs overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-gray-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="inline-flex rounded-lg bg-gray-100 p-1">
            {STATEMENT_TABS.map((tab) => {
              const active = activeTab === tab.div;
              const count = data.statements[tab.div].rows.length;
              return (
                <button
                  key={tab.div}
                  type="button"
                  onClick={() => setActiveTab(tab.div)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-all ${
                    active
                      ? "bg-white font-bold text-blue-600 shadow-xs"
                      : "font-medium text-gray-600 hover:text-gray-900"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded px-1.5 py-0.2 text-[10px] ${
                      active
                        ? "bg-blue-50 text-blue-600"
                        : "bg-gray-200/70 text-gray-500"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-gray-600 select-none">
              <input
                type="checkbox"
                checked={showXbrlCode}
                onChange={(e) => setShowXbrlCode(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <span>XBRL 코드 표시</span>
            </label>

            <div className="relative">
              <input
                type="text"
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                placeholder="계정과목 필터..."
                className="w-44 rounded-lg border border-gray-200 bg-white py-1.5 pl-3 pr-7 text-xs text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 sm:w-52"
              />
              {accountFilter && (
                <button
                  type="button"
                  onClick={() => setAccountFilter("")}
                  aria-label="필터 초기화"
                  className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-xs text-gray-400 hover:text-gray-600"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Data Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs sm:text-[13px]">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-gray-700">
                <th className="sticky left-0 z-20 min-w-[210px] max-w-[300px] border-r border-gray-200 bg-gray-50 px-4 py-3 text-left font-bold">
                  계정과목{" "}
                  <span className="font-normal text-gray-400">
                    ({UNIT_LABEL[unit]})
                  </span>
                </th>
                {showXbrlCode && (
                  <th className="min-w-[180px] border-r border-gray-100 bg-gray-50 px-3 py-3 text-left font-semibold text-gray-500">
                    표준코드(XBRL)
                  </th>
                )}
                {orderedYears.map((year) => {
                  const fsDiv = data.yearFsDiv[year];
                  return (
                    <th
                      key={year}
                      className="min-w-[104px] whitespace-nowrap px-3.5 py-2.5 text-right font-bold text-gray-800"
                    >
                      <div className="flex flex-col items-end gap-0.5">
                        <span className="tabular-nums">{year}</span>
                        {isMixed && fsDiv && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                              fsDiv === "CFS"
                                ? "border border-blue-200 bg-blue-50 text-blue-700"
                                : "border border-amber-200 bg-amber-50 text-amber-700"
                            }`}
                          >
                            {fsDiv === "CFS" ? "연결" : "별도"}
                          </span>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody className="divide-y divide-gray-100">
              {filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={
                      orderedYears.length + (showXbrlCode ? 2 : 1)
                    }
                    className="px-4 py-10 text-center text-xs text-gray-500"
                  >
                    {accountFilter
                      ? `"${accountFilter}"에 해당하는 계정과목이 없습니다.`
                      : "표시할 재무제표 데이터가 없습니다."}
                    {accountFilter && (
                      <button
                        type="button"
                        onClick={() => setAccountFilter("")}
                        className="ml-2 cursor-pointer font-semibold text-blue-600 hover:underline"
                      >
                        필터 초기화
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const perShare = isRowPerShare(row);
                  const displayAccountName =
                    perShare && !row.accountName.includes("(원)")
                      ? `${row.accountName} (원)`
                      : row.accountName;
                  const stickyBg = row.isSummary
                    ? "bg-slate-50 group-hover:bg-slate-100"
                    : "bg-white group-hover:bg-blue-50/40";
                  const rowBg = row.isSummary
                    ? "bg-slate-50 hover:bg-slate-100/80"
                    : "bg-white hover:bg-blue-50/40";

                  return (
                    <tr
                      key={row.key}
                      className={`group transition-colors ${rowBg}`}
                    >
                      <td
                        className={`sticky left-0 z-10 border-r border-gray-200 px-4 py-2.5 text-left transition-colors ${stickyBg} ${
                          row.isSummary
                            ? "font-bold text-gray-900"
                            : "font-medium text-gray-700"
                        }`}
                      >
                        {displayAccountName}
                      </td>
                      {showXbrlCode && (
                        <td className="border-r border-gray-100 px-3 py-2.5 font-mono text-[11px] text-gray-400">
                          {row.accountId ?? "-"}
                        </td>
                      )}
                      {orderedYears.map((year) => {
                        const formatted = formatScaledValue(
                          row.values[year],
                          unit,
                          perShare
                        );
                        return (
                          <td
                            key={year}
                            className={`whitespace-nowrap px-3.5 py-2.5 text-right tabular-nums ${
                              row.isSummary ? "font-bold" : "font-normal"
                            } ${
                              formatted.isEmpty
                                ? "text-gray-300"
                                : formatted.isNegative
                                  ? "text-red-600"
                                  : "text-gray-900"
                            }`}
                          >
                            {formatted.text}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
