import { unstable_cache } from "next/cache";
import { DartApiError } from "./client";
import { fetchTenYearFinancials } from "./fetcher";
import type { FinancialsResult, FsMode } from "./types";

export const FINANCIALS_CACHE_VERSION = "v2";
const CACHE_REVALIDATE_SECONDS = 86400; // 24 hours

async function fetchVerifiedFinancials(
  corpCode: string,
  fsMode: FsMode
): Promise<FinancialsResult> {
  const result = await fetchTenYearFinancials(corpCode, fsMode);

  const hasAnyStatementRows =
    result.statements.BS.rows.length > 0 ||
    result.statements.IS.rows.length > 0 ||
    result.statements.CF.rows.length > 0;

  if (result.years.length === 0 || !hasAnyStatementRows) {
    throw new DartApiError(
      "013",
      404,
      "조회된 사업보고서 재무제표 데이터가 없습니다."
    );
  }

  return result;
}

const getCachedFinancialsInternal = unstable_cache(
  async (corpCode: string, fsMode: FsMode): Promise<FinancialsResult> => {
    return fetchVerifiedFinancials(corpCode, fsMode);
  },
  ["dart-financials", FINANCIALS_CACHE_VERSION],
  { revalidate: CACHE_REVALIDATE_SECONDS }
);

function isNextCacheContextError(error: unknown): boolean {
  if (error instanceof DartApiError || !(error instanceof Error)) {
    return false;
  }

  const msg = error.message;
  return (
    msg.includes("incrementalCache") ||
    msg.includes("unstable_cache") ||
    msg.includes("static generation store") ||
    msg.includes("workStore") ||
    msg.includes("Invariant:")
  );
}

export async function getCachedFinancials(
  corpCode: string,
  fsMode: FsMode = "AUTO"
): Promise<FinancialsResult> {
  try {
    return await getCachedFinancialsInternal(corpCode, fsMode);
  } catch (error) {
    if (isNextCacheContextError(error)) {
      return fetchVerifiedFinancials(corpCode, fsMode);
    }
    throw error;
  }
}
