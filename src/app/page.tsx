"use client";

import { useCallback, useRef, useState } from "react";
import FinancialsResultView from "@/components/FinancialsResultView";
import LoadingSkeleton from "@/components/LoadingSkeleton";
import SearchBar from "@/components/SearchBar";
import SettingsModal from "@/components/SettingsModal";
import type {
  CorpItem,
  ExcelUnit,
  FinancialsResult,
  FsMode,
  YearOrder,
} from "@/lib/dart/types";

const BLOG_URL = "https://blog.naver.com/jiniand1004";
const BOOK_URL = "https://www.yes24.com/product/goods/124838987";

const FS_MODE_OPTIONS: Array<{ value: FsMode; label: string }> = [
  { value: "AUTO", label: "자동 (연결 우선)" },
  { value: "CFS", label: "연결 (CFS)" },
  { value: "OFS", label: "별도 (OFS)" },
];

const UNIT_DISPLAY_LABEL: Record<ExcelUnit, string> = {
  100000000: "억원",
  1000000: "백만원",
  1: "원",
};

function parseFilenameFromDisposition(
  headerValue: string | null,
  fallback: string
): string {
  if (!headerValue) return fallback;
  const utf8Match = headerValue.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return fallback;
    }
  }
  const plainMatch = headerValue.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1] || fallback;
}

function formatNonJsonErrorMessage(status: number): string {
  return `서버 응답 시간이 초과되었거나 일시적인 오류가 발생했습니다. 잠시 후 다시 시도해 주세요. (HTTP ${status})`;
}

async function parseJsonObject(res: Response): Promise<Record<string, unknown>> {
  const rawText = await res.text();
  if (!rawText.trim()) {
    throw new Error(formatNonJsonErrorMessage(res.status));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(formatNonJsonErrorMessage(res.status));
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(formatNonJsonErrorMessage(res.status));
  }

  return parsed as Record<string, unknown>;
}

function extractErrorMessage(
  record: Record<string, unknown>,
  fallback: string
): string {
  return typeof record.error === "string" && record.error.trim()
    ? record.error
    : fallback;
}

async function readSafeJsonResponse<T>(
  res: Response,
  defaultErrorMessage: string
): Promise<T> {
  const record = await parseJsonObject(res);
  if (!res.ok) {
    throw new Error(extractErrorMessage(record, defaultErrorMessage));
  }
  return record as T;
}

async function readSafeErrorResponse(
  res: Response,
  defaultErrorMessage: string
): Promise<string> {
  try {
    const record = await parseJsonObject(res);
    return extractErrorMessage(record, defaultErrorMessage);
  } catch (err) {
    return err instanceof Error
      ? err.message
      : formatNonJsonErrorMessage(res.status);
  }
}

export default function HomePage() {
  const [query, setQuery] = useState("");
  const [selectedCorp, setSelectedCorp] = useState<CorpItem | null>(null);
  const [fsMode, setFsMode] = useState<FsMode>("AUTO");
  const [unit, setUnit] = useState<ExcelUnit>(100000000);
  const [order, setOrder] = useState<YearOrder>("asc");

  const [data, setData] = useState<FinancialsResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const financialsAbortRef = useRef<AbortController | null>(null);

  const loadFinancials = useCallback(
    async (corp: CorpItem, targetFsMode: FsMode) => {
      financialsAbortRef.current?.abort();
      const controller = new AbortController();
      financialsAbortRef.current = controller;

      setIsLoading(true);
      setError(null);
      setDownloadError(null);

      try {
        const res = await fetch(
          `/api/financials?corpCode=${encodeURIComponent(corp.corp_code)}&fsMode=${targetFsMode}`,
          { signal: controller.signal }
        );

        const body = await readSafeJsonResponse<FinancialsResult>(
          res,
          "재무제표를 불러오는 중 오류가 발생했습니다."
        );

        setData(body);
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          return;
        }
        setData(null);
        setError(
          err instanceof Error
            ? err.message
            : "재무제표 조회 중 알 수 없는 오류가 발생했습니다."
        );
      } finally {
        if (financialsAbortRef.current === controller) {
          setIsLoading(false);
        }
      }
    },
    []
  );

  const handleDownloadExcel = useCallback(
    async (corpOverride?: CorpItem, modeOverride?: FsMode) => {
      const targetCorp = corpOverride ?? data?.corp ?? selectedCorp;
      if (!targetCorp) return;

      const targetMode = modeOverride ?? fsMode;
      setIsDownloading(true);
      setDownloadError(null);

      try {
        const params = new URLSearchParams({
          corpCode: targetCorp.corp_code,
          fsMode: targetMode,
          unit: String(unit),
          order,
        });
        const res = await fetch(`/api/export?${params.toString()}`);

        if (!res.ok) {
          throw new Error(
            await readSafeErrorResponse(
              res,
              "엑셀 파일 생성 중 오류가 발생했습니다."
            )
          );
        }

        const contentType = (
          res.headers.get("content-type") ?? ""
        ).toLowerCase();
        if (
          contentType.includes("application/json") ||
          contentType.includes("text/html") ||
          contentType.includes("text/plain")
        ) {
          throw new Error(
            await readSafeErrorResponse(
              res,
              "엑셀 파일 생성 중 오류가 발생했습니다."
            )
          );
        }

        const blob = await res.blob();
        const fallbackName = `${targetCorp.corp_name}_${targetCorp.stock_code}_재무제표.xlsx`;
        const filename = parseFilenameFromDisposition(
          res.headers.get("content-disposition"),
          fallbackName
        );

        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      } catch (err) {
        setDownloadError(
          err instanceof Error
            ? err.message
            : "엑셀 다운로드 중 오류가 발생했습니다."
        );
      } finally {
        setIsDownloading(false);
      }
    },
    [data?.corp, selectedCorp, fsMode, unit, order]
  );

  const handleSelectCorp = useCallback(
    (corp: CorpItem) => {
      setSelectedCorp(corp);
      setQuery(`${corp.corp_name} (${corp.stock_code})`);
      void loadFinancials(corp, fsMode);
    },
    [fsMode, loadFinancials]
  );

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      setQuery(nextQuery);
      if (
        selectedCorp &&
        nextQuery.trim() !==
          `${selectedCorp.corp_name} (${selectedCorp.stock_code})`
      ) {
        setSelectedCorp(null);
      }
    },
    [selectedCorp]
  );

  const handleSubmitAction = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;

      // If current company is already analyzed with the active fsMode, download directly
      if (
        selectedCorp &&
        data &&
        data.corp.corp_code === selectedCorp.corp_code &&
        data.fsMode === fsMode
      ) {
        await handleDownloadExcel(selectedCorp, fsMode);
        return;
      }

      if (selectedCorp) {
        await loadFinancials(selectedCorp, fsMode);
        return;
      }

      setIsLoading(true);
      setError(null);
      setDownloadError(null);

      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(trimmed)}`
        );
        const json = await readSafeJsonResponse<{ items?: CorpItem[] }>(
          res,
          "기업 검색 중 오류가 발생했습니다."
        );

        const items = Array.isArray(json.items) ? json.items : [];
        if (items.length === 0) {
          setData(null);
          setIsLoading(false);
          setError(
            `"${trimmed}"에 해당하는 국내 상장기업을 찾을 수 없습니다. 종목명이나 6자리 종목코드를 확인해 주세요.`
          );
          return;
        }

        const lower = trimmed.toLowerCase();
        const exact =
          items.find(
            (item) =>
              item.stock_code === trimmed ||
              item.corp_name.toLowerCase() === lower
          ) ?? items[0];

        setSelectedCorp(exact);
        setQuery(`${exact.corp_name} (${exact.stock_code})`);
        await loadFinancials(exact, fsMode);
      } catch (err) {
        setData(null);
        setIsLoading(false);
        setError(
          err instanceof Error
            ? err.message
            : "기업 검색 중 알 수 없는 오류가 발생했습니다."
        );
      }
    },
    [selectedCorp, data, fsMode, handleDownloadExcel, loadFinancials]
  );

  const handleChangeFsMode = useCallback(
    (nextMode: FsMode) => {
      if (nextMode === fsMode) return;
      setFsMode(nextMode);
      const activeCorp = selectedCorp ?? data?.corp ?? null;
      if (activeCorp) {
        void loadFinancials(activeCorp, nextMode);
      }
    },
    [fsMode, selectedCorp, data?.corp, loadFinancials]
  );

  const handleResetHome = useCallback(() => {
    financialsAbortRef.current?.abort();
    setQuery("");
    setSelectedCorp(null);
    setData(null);
    setError(null);
    setDownloadError(null);
    setIsLoading(false);
  }, []);

  const hasActivity = Boolean(data || isLoading || error);

  return (
    <div className="min-h-screen flex flex-col bg-white text-gray-900">
      {/* Top Header */}
      <header className="w-full">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 border-b border-gray-100 px-4 py-4 sm:px-6">
          <button
            type="button"
            onClick={handleResetHome}
            className="flex cursor-pointer items-center gap-2.5 text-left transition-opacity hover:opacity-80"
          >
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-blue-600" />
            <span className="text-sm font-bold tracking-tight text-gray-900 sm:text-base">
              OpenDART 10-Year Analyzer
            </span>
          </button>

          <div className="flex items-center gap-2">
            <a
              href={BLOG_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-blue-100 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-600 transition-colors hover:bg-blue-100/80"
            >
              <span>Made by 현명한직장인</span>
              <span aria-hidden="true">↗</span>
            </a>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50"
            >
              <svg
                className="h-3.5 w-3.5 text-gray-500"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span>환경설정 (조회 옵션)</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex flex-1 flex-col w-full">
        {/* Hero Section */}
        <section
          className={
            hasActivity
              ? "mx-auto flex w-full max-w-5xl flex-col items-center px-4 pt-8 pb-6 sm:px-6"
              : "flex flex-1 flex-col items-center justify-center px-4 py-12 sm:px-6"
          }
        >
          <h1 className="text-center text-2xl font-extrabold tracking-tight text-gray-900 sm:text-4xl">
            국내 상장기업{" "}
            <span className="text-blue-600">10년 재무제표</span> 엑셀 변환
          </h1>
          <p className="mt-3 max-w-lg text-center text-xs leading-relaxed text-gray-500 sm:text-sm">
            최근 공시 사업보고서 기준 과거 10개년도 재무상태표·손익계산서·현금흐름표를
            OpenDART에서 추출하여 엑셀로 내려받습니다.
          </p>

          <div className="mt-7 flex w-full flex-col items-center">
            <SearchBar
              query={query}
              onQueryChange={handleQueryChange}
              selectedCorp={selectedCorp}
              isLoading={isLoading}
              onSelectCorp={handleSelectCorp}
              onSubmitAction={handleSubmitAction}
            />

            {/* Mini Segmented Toggle for CFS / OFS */}
            <div
              role="group"
              aria-label="재무제표 구분 선택"
              className="mt-3.5 inline-flex items-center rounded-lg bg-gray-100 p-1 text-xs"
            >
              {FS_MODE_OPTIONS.map((opt) => {
                const active = fsMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleChangeFsMode(opt.value)}
                    className={`cursor-pointer rounded-md px-3 py-1 transition-all ${
                      active
                        ? "bg-white font-semibold text-blue-600 shadow-xs"
                        : "font-medium text-gray-500 hover:text-gray-800"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Results Section */}
        {hasActivity && (
          <section className="mx-auto w-full max-w-5xl px-4 pb-12 sm:px-6">
            {isLoading && <LoadingSkeleton />}

            {!isLoading && error && (
              <div className="rounded-2xl border border-red-200 bg-red-50/60 p-6 text-center">
                <p className="text-sm font-semibold text-red-700">{error}</p>
                {(selectedCorp || data?.corp) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedCorp ?? data?.corp;
                      if (target) {
                        void loadFinancials(target, fsMode);
                      }
                    }}
                    className="mt-4 inline-flex cursor-pointer items-center rounded-lg border border-red-200 bg-white px-4 py-2 text-xs font-semibold text-red-700 transition-colors hover:bg-red-50"
                  >
                    다시 시도
                  </button>
                )}
              </div>
            )}

            {!isLoading && !error && data && (
              <FinancialsResultView
                data={data}
                unit={unit}
                order={order}
                isDownloading={isDownloading}
                downloadError={downloadError}
                onDownloadExcel={() => void handleDownloadExcel()}
              />
            )}
          </section>
        )}
      </main>

      {/* Bottom Footer */}
      <footer className="mt-auto w-full">
        <div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-2.5 border-t border-gray-100 px-4 py-5 sm:px-6">
          <a
            href={BOOK_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100/70"
          >
            <svg
              className="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"
              />
            </svg>
            <span>실전 재무제표 분석방법 도서 구매</span>
            <span aria-hidden="true">↗</span>
          </a>

          <p className="text-center text-xs text-gray-400">
            단위: {UNIT_DISPLAY_LABEL[unit]} (환경설정에서 변경 가능) · 데이터
            출처: 금융감독원 OpenDART API
          </p>
        </div>
      </footer>

      <SettingsModal
        open={settingsOpen}
        unit={unit}
        order={order}
        onChangeUnit={setUnit}
        onChangeOrder={setOrder}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
