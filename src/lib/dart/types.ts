export interface CorpItem {
  corp_code: string;
  corp_name: string;
  stock_code: string;
}

export type FsMode = "AUTO" | "CFS" | "OFS";
export type FsDiv = "CFS" | "OFS";
export type StatementDiv = "BS" | "IS" | "CF";
export type RawStatementDiv = "BS" | "IS" | "CIS" | "CF" | "SCE";
export type IncomeStatementSource = "IS" | "CIS";

export type ExcelUnit = 1 | 1000000 | 100000000;
export type YearOrder = "asc" | "desc";

export interface DartRawAccountRow {
  rcept_no?: string;
  reprt_code?: string;
  bsns_year?: string;
  corp_code?: string;
  sj_div?: string;
  sj_nm?: string;
  account_id?: string;
  account_nm?: string;
  account_detail?: string;
  thstrm_nm?: string;
  thstrm_amount?: string;
  thstrm_add_amount?: string;
  frmtrm_nm?: string;
  frmtrm_amount?: string;
  frmtrm_q_nm?: string;
  frmtrm_q_amount?: string;
  frmtrm_add_amount?: string;
  bfefrmtrm_nm?: string;
  bfefrmtrm_amount?: string;
  ord?: string;
  currency?: string;
}

export interface DartSingleAccountResponse {
  status: string;
  message: string;
  list?: DartRawAccountRow[];
}

export interface FetchedReport {
  reportYear: number;
  fsDiv: FsDiv;
  rows: DartRawAccountRow[];
}

export interface NormalizedRow {
  key: string;
  accountId: string | null;
  isStandard: boolean;
  accountName: string;
  isSummary: boolean;
  isPerShare: boolean;
  values: Record<number, number | null>;
}

export interface NormalizedStatement {
  div: StatementDiv;
  name: string;
  rows: NormalizedRow[];
}

export type BalanceSheetValidationStatus = "VALID" | "MISMATCH" | "UNKNOWN";

export interface BalanceSheetValidation {
  status: BalanceSheetValidationStatus;
  label: "일치" | "차이 발생" | "확인불가";
  assets: number | null;
  liabilities: number | null;
  equity: number | null;
  liabilitiesAndEquity: number | null;
  diff: number | null;
}

export interface FinancialsResult {
  corp: CorpItem;
  fsMode: FsMode;
  effectiveFsSummary: "연결" | "별도" | "혼합";
  latestYear: number;
  years: number[];
  requestedYearRange: {
    start: number;
    end: number;
  };
  yearFsDiv: Record<number, FsDiv | null>;
  incomeStatementSource: Record<number, IncomeStatementSource | null>;
  validation: Record<number, BalanceSheetValidation>;
  statements: Record<StatementDiv, NormalizedStatement>;
  warnings: string[];
}

export interface DownloadQuotaInfo {
  limit: number;
  used: number;
  remaining: number;
  resetAt: string;
}
