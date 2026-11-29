import listedCorpsJson from "../../../data/listed_corps.json";
import type {
  CorpItem,
  DartRawAccountRow,
  DartSingleAccountResponse,
  FsDiv,
} from "./types";

const OPENDART_SINGLE_ACNT_ALL_URL =
  "https://opendart.fss.or.kr/api/fnlttSinglAcntAll.json";
const REPORT_CODE_ANNUAL = "11011";
const REQUEST_TIMEOUT_MS = 10000;
const RETRY_DELAYS_MS = [300, 800];

export class DartApiError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly userMessage: string;

  constructor(code: string, statusCode: number, userMessage: string, detail?: string) {
    super(detail ? `[${code}] ${userMessage} (${detail})` : `[${code}] ${userMessage}`);
    this.name = "DartApiError";
    this.code = code;
    this.statusCode = statusCode;
    this.userMessage = userMessage;
  }
}

const DART_ERROR_MAP: Record<string, { statusCode: number; userMessage: string }> = {
  "010": {
    statusCode: 500,
    userMessage: "OpenDART 인증키가 등록되지 않았거나 유효하지 않습니다.",
  },
  "011": {
    statusCode: 500,
    userMessage: "사용할 수 없는 OpenDART 인증키입니다.",
  },
  "012": {
    statusCode: 500,
    userMessage: "접근 권한이 제한된 OpenDART 인증키입니다.",
  },
  "013": {
    statusCode: 404,
    userMessage: "조회된 사업보고서 재무제표 데이터가 없습니다.",
  },
  "014": {
    statusCode: 404,
    userMessage: "요청한 파일이 존재하지 않습니다.",
  },
  "020": {
    statusCode: 429,
    userMessage: "OpenDART API 일일 요청 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.",
  },
  "021": {
    statusCode: 400,
    userMessage: "조회 가능한 기업 수 제한을 초과했습니다.",
  },
  "100": {
    statusCode: 400,
    userMessage: "요청 파라미터(고유번호 또는 연도)가 올바르지 않습니다.",
  },
  "101": {
    statusCode: 400,
    userMessage: "부적절한 접근입니다.",
  },
  "800": {
    statusCode: 503,
    userMessage: "OpenDART 시스템 점검 중입니다. 잠시 후 다시 시도해 주세요.",
  },
  "900": {
    statusCode: 502,
    userMessage: "OpenDART API에서 정의되지 않은 오류가 발생했습니다.",
  },
  "901": {
    statusCode: 403,
    userMessage: "OpenDART 사용자 계정의 사용이 제한되었습니다.",
  },
};

export function mapDartStatusToError(code: string, message?: string): DartApiError {
  const mapped = DART_ERROR_MAP[code];
  if (mapped) {
    return new DartApiError(code, mapped.statusCode, mapped.userMessage, message);
  }
  return new DartApiError(
    code,
    502,
    `OpenDART API 호출 중 오류가 발생했습니다. (코드: ${code})`,
    message
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getApiKey(): string {
  const apiKey = process.env.DART_API_KEY?.trim();
  if (!apiKey) {
    throw new DartApiError(
      "010",
      500,
      "서버 환경 변수 DART_API_KEY가 설정되어 있지 않습니다."
    );
  }
  return apiKey;
}

export async function fetchSingleAccountAll(params: {
  corpCode: string;
  bsnsYear: number;
  fsDiv: FsDiv;
}): Promise<{ status: "000" | "013"; list: DartRawAccountRow[] }> {
  const apiKey = getApiKey();
  const searchParams = new URLSearchParams({
    crtfc_key: apiKey,
    corp_code: params.corpCode,
    bsns_year: String(params.bsnsYear),
    reprt_code: REPORT_CODE_ANNUAL,
    fs_div: params.fsDiv,
  });

  const url = `${OPENDART_SINGLE_ACNT_ALL_URL}?${searchParams.toString()}`;
  let lastTransientError: unknown = null;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const response = await fetch(url, {
        // OpenDART returns HTTP 200 even for error codes (e.g. 020, 800), so never cache raw HTTP responses.
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status >= 500) {
        const httpError = new Error(
          `OpenDART HTTP ${response.status} ${response.statusText}`
        );
        lastTransientError = httpError;
        if (attempt < RETRY_DELAYS_MS.length) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw new DartApiError(
          "HTTP_5XX",
          502,
          "OpenDART 서버가 일시적으로 응답하지 않습니다. 잠시 후 다시 시도해 주세요.",
          httpError.message
        );
      }

      if (!response.ok) {
        throw new DartApiError(
          `HTTP_${response.status}`,
          502,
          `OpenDART API 요청에 실패했습니다. (HTTP ${response.status})`
        );
      }

      const rawText = await response.text();
      let data: DartSingleAccountResponse;
      try {
        data = JSON.parse(rawText) as DartSingleAccountResponse;
      } catch {
        const snippet = rawText.trim().slice(0, 120);
        const parseErr = new Error(
          snippet
            ? `OpenDART non-JSON response: ${snippet}`
            : "OpenDART returned an empty response"
        );
        lastTransientError = parseErr;
        if (attempt < RETRY_DELAYS_MS.length) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw new DartApiError(
          "INVALID_JSON",
          502,
          "OpenDART 서버에서 올바르지 않은 응답을 반환했습니다. 잠시 후 다시 시도해 주세요.",
          parseErr.message
        );
      }
      const status = data?.status ?? "900";

      if (status === "013") {
        return { status: "013", list: [] };
      }

      if (status !== "000") {
        throw mapDartStatusToError(status, data?.message);
      }

      return {
        status: "000",
        list: Array.isArray(data.list) ? data.list : [],
      };
    } catch (error) {
      if (error instanceof DartApiError) {
        throw error;
      }

      lastTransientError = error;
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
    }
  }

  const detail =
    lastTransientError instanceof Error
      ? lastTransientError.message
      : String(lastTransientError);

  throw new DartApiError(
    "NETWORK_ERROR",
    504,
    "OpenDART API 연결 시간 초과 또는 네트워크 오류가 발생했습니다.",
    detail
  );
}

let cachedCorps: CorpItem[] | null = null;
let cachedCorpByCode: Map<string, CorpItem> | null = null;

export function getListedCorps(): CorpItem[] {
  if (cachedCorps) {
    return cachedCorps;
  }

  const parsed = listedCorpsJson as CorpItem[];
  cachedCorps = parsed;
  cachedCorpByCode = new Map(parsed.map((item) => [item.corp_code, item]));
  return cachedCorps;
}

export function findCorpByCode(corpCode: string): CorpItem | undefined {
  getListedCorps();
  return cachedCorpByCode?.get(corpCode);
}

export function searchListedCorps(query: string, limit = 15): CorpItem[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }

  const corps = getListedCorps();
  const normalizedQuery = trimmed.toLowerCase();
  const isDigitsOnly = /^\d+$/.test(trimmed);

  const exactMatches: CorpItem[] = [];
  const prefixMatches: CorpItem[] = [];
  const partialMatches: CorpItem[] = [];

  for (const corp of corps) {
    const nameLower = corp.corp_name.toLowerCase();

    if (isDigitsOnly) {
      if (corp.stock_code === trimmed) {
        exactMatches.push(corp);
      } else if (corp.stock_code.startsWith(trimmed)) {
        prefixMatches.push(corp);
      } else if (nameLower.includes(normalizedQuery)) {
        partialMatches.push(corp);
      }
      continue;
    }

    if (nameLower === normalizedQuery) {
      exactMatches.push(corp);
    } else if (nameLower.startsWith(normalizedQuery)) {
      prefixMatches.push(corp);
    } else if (nameLower.includes(normalizedQuery)) {
      partialMatches.push(corp);
    }
  }

  return [...exactMatches, ...prefixMatches, ...partialMatches].slice(0, limit);
}
