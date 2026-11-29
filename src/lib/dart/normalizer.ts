import type {
  BalanceSheetValidation,
  CorpItem,
  DartRawAccountRow,
  FetchedReport,
  FinancialsResult,
  FsDiv,
  FsMode,
  IncomeStatementSource,
  NormalizedRow,
  NormalizedStatement,
  StatementDiv,
} from "./types";

const STATEMENT_NAMES: Record<StatementDiv, string> = {
  BS: "재무상태표",
  IS: "손익계산서",
  CF: "현금흐름표",
};

const TARGET_RAW_DIVS = new Set(["BS", "IS", "CIS", "CF"]);

const SUMMARY_ACCOUNT_IDS = new Set([
  // BS
  "ifrs-full_Assets",
  "ifrs-full_CurrentAssets",
  "ifrs-full_NoncurrentAssets",
  "ifrs-full_Liabilities",
  "ifrs-full_CurrentLiabilities",
  "ifrs-full_NoncurrentLiabilities",
  "ifrs-full_Equity",
  "ifrs-full_EquityAndLiabilities",
  // IS / CIS
  "ifrs-full_Revenue",
  "dart_OperatingRevenue",
  "ifrs-full_OperatingExpense",
  "dart_OperatingExpenses",
  "dart_OperatingIncomeLoss",
  "ifrs-full_ProfitLoss",
  "ifrs-full_ProfitLossBeforeTax",
  "ifrs-full_GrossProfit",
  "ifrs-full_ComprehensiveIncome",
  // CF
  "ifrs-full_CashFlowsFromUsedInOperatingActivities",
  "ifrs-full_CashFlowsFromUsedInInvestingActivities",
  "ifrs-full_CashFlowsFromUsedInFinancingActivities",
]);

const SUMMARY_NORMALIZED_NAMES = new Set([
  // BS
  "자산총계",
  "자산합계",
  "총자산",
  "유동자산",
  "유동자산합계",
  "비유동자산",
  "비유동자산합계",
  "부채총계",
  "부채합계",
  "총부채",
  "유동부채",
  "유동부채합계",
  "비유동부채",
  "비유동부채합계",
  "자본총계",
  "자본합계",
  "총자본",
  "부채와자본총계",
  "자본과부채총계",
  "부채및자본총계",
  "자본및부채총계",
  // IS / CIS
  "매출액",
  "수익",
  "수익(매출액)",
  "매출",
  "영업수익",
  "영업비용",
  "매출총이익",
  "영업이익",
  "영업이익(손실)",
  "영업손익",
  "법인세비용차감전순이익",
  "법인세비용차감전순이익(손실)",
  "당기순이익",
  "당기순이익(손실)",
  "당기순손익",
  "연결당기순이익",
  "총포괄손익",
  "총포괄이익",
  "당기총포괄손익",
  // CF
  "영업활동현금흐름",
  "영업활동으로인한현금흐름",
  "영업활동순현금흐름",
  "투자활동현금흐름",
  "투자활동으로인한현금흐름",
  "투자활동순현금흐름",
  "재무활동현금흐름",
  "재무활동으로인한현금흐름",
  "재무활동순현금흐름",
]);

export function parseDartAmount(raw?: string | null): number | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const cleaned = String(raw).replace(/,/g, "").trim();
  if (!cleaned || cleaned === "-") {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function isStandardAccountId(accountId?: string | null): boolean {
  if (!accountId) {
    return false;
  }
  const trimmed = accountId.trim();
  if (!trimmed || trimmed === "-" || trimmed.includes("표준계정코드 미사용")) {
    return false;
  }
  return true;
}

export function normalizeAccountId(accountId?: string | null): string | null {
  if (!isStandardAccountId(accountId)) {
    return null;
  }
  return accountId!.trim().replace(/^ifrs_/, "ifrs-full_");
}

export function normalizeAccountName(name: string): string {
  let s = name.trim();
  if (!s) {
    return "";
  }

  const prefixPatterns: RegExp[] = [
    /^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹⅺⅻ]+[.)]?\s*/,
    /^\((?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\)\s*/i,
    /^(?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)[.)]\s*/i,
    /^(?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\s+/i,
    /^\(\d+\)\s*/,
    /^\[\d+\]\s*/,
    /^\d+[.)]\s*/,
    /^[①-⑳]\s*/,
    /^\([가-힣]\)\s*/,
    /^[가-힣][.)]\s*/,
    /^[·•]\s*/,
    /^-\s+/,
  ];

  let prev = "";
  while (prev !== s) {
    prev = s;
    for (const pattern of prefixPatterns) {
      s = s.replace(pattern, "").trimStart();
    }
  }

  const compact = s.replace(/\s+/g, "").toLowerCase();
  return compact || name.trim().replace(/\s+/g, "").toLowerCase();
}

export function isPerShareRow(
  accountId: string | null,
  accountName: string
): boolean {
  if (accountId && /Earnings(?:Loss)?PerShare/i.test(accountId)) {
    return true;
  }
  const norm = normalizeAccountName(accountName);
  return (
    norm.includes("주당이익") ||
    norm.includes("주당손익") ||
    norm.includes("주당순이익") ||
    norm.includes("주당순손실") ||
    norm.includes("주당순손익") ||
    norm === "eps"
  );
}

export interface ExtractedRowEntry {
  raw: DartRawAccountRow;
  amount: number;
  ord: number;
  originalIndex: number;
}

export interface ExtractedYearSlice {
  reportYear: number;
  fsDiv: FsDiv;
  bs: ExtractedRowEntry[];
  is: ExtractedRowEntry[];
  isSource: IncomeStatementSource | null;
  cf: ExtractedRowEntry[];
}

function parseOrd(rawOrd: string | undefined, fallbackIndex: number): number {
  if (!rawOrd) {
    return fallbackIndex;
  }
  const parsed = Number(rawOrd);
  return Number.isFinite(parsed) ? parsed : fallbackIndex;
}

export function extractYearSlicesFromReport(
  report: FetchedReport
): Map<number, ExtractedYearSlice> {
  const byYear = new Map<
    number,
    {
      bs: ExtractedRowEntry[];
      is: ExtractedRowEntry[];
      cis: ExtractedRowEntry[];
      cf: ExtractedRowEntry[];
    }
  >();

  const periodDefs: Array<{
    year: number;
    field: "thstrm_amount" | "frmtrm_amount" | "bfefrmtrm_amount";
  }> = [
    { year: report.reportYear, field: "thstrm_amount" },
    { year: report.reportYear - 1, field: "frmtrm_amount" },
    { year: report.reportYear - 2, field: "bfefrmtrm_amount" },
  ];

  for (const def of periodDefs) {
    byYear.set(def.year, { bs: [], is: [], cis: [], cf: [] });
  }

  report.rows.forEach((row, index) => {
    const sjDiv = (row.sj_div ?? "").trim().toUpperCase();
    // Explicitly ignore SCE (자본변동표) and any non-target statements
    if (!TARGET_RAW_DIVS.has(sjDiv)) {
      return;
    }

    const ord = parseOrd(row.ord, index);

    for (const def of periodDefs) {
      const amount = parseDartAmount(row[def.field]);
      if (amount === null) {
        continue;
      }

      const bucket = byYear.get(def.year)!;
      const entry: ExtractedRowEntry = {
        raw: row,
        amount,
        ord,
        originalIndex: index,
      };

      if (sjDiv === "BS") {
        bucket.bs.push(entry);
      } else if (sjDiv === "IS") {
        bucket.is.push(entry);
      } else if (sjDiv === "CIS") {
        bucket.cis.push(entry);
      } else if (sjDiv === "CF") {
        bucket.cf.push(entry);
      }
    }
  });

  const result = new Map<number, ExtractedYearSlice>();
  for (const [year, bucket] of byYear.entries()) {
    const hasIs = bucket.is.length > 0;
    const hasCis = bucket.cis.length > 0;

    result.set(year, {
      reportYear: report.reportYear,
      fsDiv: report.fsDiv,
      bs: bucket.bs,
      is: hasIs ? bucket.is : hasCis ? bucket.cis : [],
      isSource: hasIs ? "IS" : hasCis ? "CIS" : null,
      cf: bucket.cf,
    });
  }

  return result;
}

interface KeyedEntry {
  key: string;
  accountId: string | null;
  isStandard: boolean;
  displayName: string;
  amount: number;
  ord: number;
  originalIndex: number;
  section: number;
}

function isOwnersOfParentEquityName(norm: string): boolean {
  return (
    /^지배기업의?소유주?(?:에게귀속되는)?(?:지분|자본)$/.test(norm) ||
    norm === "지배기업지분"
  );
}

function classifyBsSection(
  accountId: string | null,
  displayName: string,
  currentCtx: number
): { section: number; nextCtx: number } {
  const id = accountId ?? "";
  const norm = normalizeAccountName(displayName).replace(/[ㆍ·\-]/g, "");

  if (id === "ifrs-full_CurrentAssets" || norm === "유동자산" || norm === "유동자산합계") {
    return { section: 10, nextCtx: 11 };
  }
  if (
    id === "ifrs-full_NoncurrentAssets" ||
    norm === "비유동자산" ||
    norm === "비유동자산합계"
  ) {
    return { section: 20, nextCtx: 21 };
  }
  if (
    id === "ifrs-full_Assets" ||
    norm === "자산총계" ||
    norm === "자산합계" ||
    norm === "총자산"
  ) {
    return { section: 30, nextCtx: currentCtx };
  }
  if (
    id === "ifrs-full_CurrentLiabilities" ||
    norm === "유동부채" ||
    norm === "유동부채합계"
  ) {
    return { section: 40, nextCtx: 41 };
  }
  if (
    id === "ifrs-full_NoncurrentLiabilities" ||
    norm === "비유동부채" ||
    norm === "비유동부채합계"
  ) {
    return { section: 50, nextCtx: 51 };
  }
  if (
    id === "ifrs-full_Liabilities" ||
    norm === "부채총계" ||
    norm === "부채합계" ||
    norm === "총부채"
  ) {
    return { section: 60, nextCtx: currentCtx };
  }
  if (
    id === "ifrs-full_Equity" ||
    norm === "자본총계" ||
    norm === "자본합계" ||
    norm === "총자본"
  ) {
    // In 2023+ XBRL, Equity total appears immediately before Equity children
    return { section: 80, nextCtx: 70 };
  }
  if (
    id === "ifrs-full_EquityAndLiabilities" ||
    norm === "자본과부채총계" ||
    norm === "부채와자본총계" ||
    norm === "부채및자본총계" ||
    norm === "자본및부채총계"
  ) {
    // In 2023+ XBRL, CurrentLiabilities may appear right after EquityAndLiabilities
    return { section: 90, nextCtx: 45 };
  }
  if (
    id === "ifrs-full_EquityAttributableToOwnersOfParent" ||
    id === "ifrs-full_IssuedCapital" ||
    id === "ifrs-full_SharePremium" ||
    id === "dart_CapitalSurplus" ||
    id === "dart_OtherCapitalSurplus" ||
    id === "ifrs-full_AdditionalPaidinCapital" ||
    id === "dart_ElementsOfOtherStockholdersEquity" ||
    id === "dart_OtherComprehensiveIncomeLossAccumulatedAmount" ||
    id === "ifrs-full_RetainedEarnings" ||
    id === "ifrs-full_NoncontrollingInterests" ||
    id === "dart_ContributedEquity" ||
    isOwnersOfParentEquityName(norm) ||
    norm === "자본금" ||
    norm === "주식발행초과금" ||
    norm === "자본잉여금" ||
    norm === "기타자본잉여금" ||
    norm === "기타불입자본" ||
    norm === "기타자본" ||
    norm === "기타자본구성요소" ||
    norm === "기타포괄손익누계액" ||
    norm === "자본조정" ||
    norm === "이익잉여금" ||
    norm === "이익잉여금(결손금)" ||
    norm === "비지배지분" ||
    norm === "납입자본"
  ) {
    return { section: 70, nextCtx: 70 };
  }

  return { section: currentCtx, nextCtx: currentCtx };
}

function tagBsSections(entries: KeyedEntry[]): void {
  let ctx = 15; // unclassified asset default before explicit headers

  for (const entry of entries) {
    const res = classifyBsSection(entry.accountId, entry.displayName, ctx);
    entry.section = res.section;
    ctx = res.nextCtx;
  }
}

function tagIsSections(entries: KeyedEntry[]): void {
  let ctx = 66;

  for (const entry of entries) {
    const id = entry.accountId ?? "";
    const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");

    // Per-share (EPS)
    if (isPerShareRow(entry.accountId, entry.displayName)) {
      if (/Basic/i.test(id) || norm.includes("기본")) {
        entry.section = 95.1;
      } else if (/Diluted/i.test(id) || norm.includes("희석")) {
        entry.section = 95.2;
      } else {
        entry.section = 95.3;
      }
      continue;
    }

    // Attribution rows (must distinguish ProfitLoss vs ComprehensiveIncome)
    if (id === "ifrs-full_ProfitLossAttributableToOwnersOfParent") {
      entry.section = 87.1;
      continue;
    }
    if (id === "ifrs-full_ProfitLossAttributableToNoncontrollingInterests") {
      entry.section = 87.2;
      continue;
    }
    if (id === "ifrs-full_ComprehensiveIncomeAttributableToOwnersOfParent") {
      entry.section = 88.1;
      continue;
    }
    if (id === "ifrs-full_ComprehensiveIncomeAttributableToNoncontrollingInterests") {
      entry.section = 88.2;
      continue;
    }

    // Total comprehensive income
    if (
      id === "ifrs-full_ComprehensiveIncome" ||
      norm === "총포괄손익" ||
      norm === "총포괄이익" ||
      norm === "당기총포괄손익"
    ) {
      entry.section = 85;
      ctx = 88;
      continue;
    }

    // OCI header
    if (
      id === "ifrs-full_OtherComprehensiveIncome" ||
      norm === "기타포괄손익" ||
      norm === "연결기타포괄손익"
    ) {
      entry.section = 82;
      ctx = 83;
      continue;
    }

    // OCI children (explicit ID/name guard so OCI tax never falls into section 75)
    if (
      id.includes("OtherComprehensiveIncome") ||
      id.includes("ExchangeDifferencesOnTranslation") ||
      id.includes("CashFlowHedges") ||
      norm.includes("기타포괄") ||
      norm.includes("재분류되지않는") ||
      norm.includes("재분류될수있는") ||
      norm.includes("재측정요소") ||
      norm.includes("재측정손익") ||
      norm.includes("해외사업") ||
      norm.includes("지분법자본변동") ||
      norm.includes("매도가능금융자산평가손익") ||
      norm.includes("자산재평가손익") ||
      (ctx === 83 && norm.includes("법인세효과"))
    ) {
      entry.section = 83;
      continue;
    }

    // Revenue
    if (
      id === "ifrs-full_Revenue" ||
      id === "dart_OperatingRevenue" ||
      norm === "매출액" ||
      norm === "영업수익" ||
      norm === "수익" ||
      norm === "수익(매출액)" ||
      norm === "매출"
    ) {
      entry.section = 10;
      ctx = 11;
      continue;
    }

    // Cost of sales
    if (id === "ifrs-full_CostOfSales" || norm === "매출원가") {
      entry.section = 20;
      ctx = 21;
      continue;
    }
    if (id.startsWith("dart_CostOfSalesFrom") || id.startsWith("ifrs-full_CostOf")) {
      entry.section = 21;
      continue;
    }

    // Operating expense (nature-of-expense header)
    if (
      id === "ifrs-full_OperatingExpense" ||
      id === "dart_OperatingExpenses" ||
      norm === "영업비용"
    ) {
      entry.section = 22;
      ctx = 23;
      continue;
    }

    // Gross profit
    if (id === "ifrs-full_GrossProfit" || norm === "매출총이익") {
      entry.section = 30;
      ctx = 41;
      continue;
    }

    // SG&A
    if (
      id === "dart_TotalSellingGeneralAdministrativeExpenses" ||
      norm === "판매비와관리비" ||
      norm === "판매비와관리비합계"
    ) {
      entry.section = 40;
      ctx = 41;
      continue;
    }

    // Operating income
    if (
      id === "dart_OperatingIncomeLoss" ||
      norm === "영업이익" ||
      norm === "영업이익(손실)" ||
      norm === "영업손익"
    ) {
      entry.section = 50;
      ctx = 66;
      continue;
    }

    // Operating expense sub-items (when under OperatingExpense 23 or after Revenue 11)
    if (
      ctx === 23 ||
      ((ctx === 11 || ctx === 21 || ctx === 41) &&
        (id === "ifrs-full_EmployeeBenefitsExpense" ||
          id === "ifrs-full_DepreciationExpense" ||
          id === "dart_DepreciationExpense" ||
          id === "ifrs-full_AmortisationExpense" ||
          id === "dart_AmortisationExpense" ||
          id === "ifrs-full_DepreciationAndAmortisationExpense" ||
          id === "dart_Commissions" ||
          id === "dart_OutsourcingExpenses" ||
          id === "dart_MiscellaneousExpenses" ||
          norm === "종업원급여비용" ||
          norm === "데이터구매비" ||
          norm === "지급수수료" ||
          norm === "외주용역비" ||
          norm === "감가상각비" ||
          norm === "무형자산상각비" ||
          norm === "기타영업비용"))
    ) {
      entry.section = ctx === 41 ? 41 : ctx === 21 ? 21 : 23;
      continue;
    }

    // Equity method profit/loss (non-OCI)
    if (
      id.includes("AssociatesAndJointVentures") ||
      norm.includes("지분법손익") ||
      norm.includes("지분법이익") ||
      norm.includes("지분법손실") ||
      norm.includes("지분법투자")
    ) {
      entry.section = 61;
      continue;
    }

    // Finance income & costs
    if (id === "ifrs-full_FinanceIncome" || norm === "금융수익") {
      entry.section = 62;
      continue;
    }
    if (
      id === "ifrs-full_FinanceCosts" ||
      norm === "금융비용" ||
      norm === "금융원가"
    ) {
      entry.section = 63;
      continue;
    }

    // Other gains/income and losses/expenses
    if (
      id === "dart_OtherGains" ||
      id === "dart_NonOperatingIncome" ||
      norm === "기타이익" ||
      norm === "기타수익" ||
      norm === "기타영업외수익" ||
      norm === "기타이익(손실)"
    ) {
      entry.section = 64;
      continue;
    }
    if (
      id === "dart_OtherLosses" ||
      id === "dart_NonOperatingExpense" ||
      id === "dart_AdjustmentsForLossesOnDisposalsofInvestmentsInAssociates" ||
      norm === "기타손실" ||
      norm === "기타비용" ||
      norm === "기타영업외비용" ||
      norm === "관계기업투자처분손실"
    ) {
      entry.section = 65;
      continue;
    }

    // Profit before tax
    if (
      id === "ifrs-full_ProfitLossBeforeTax" ||
      norm.startsWith("법인세비용차감전순이익") ||
      norm.startsWith("법인세비용차감전순손익")
    ) {
      entry.section = 70;
      ctx = 76;
      continue;
    }

    // Income tax expense
    if (
      id === "ifrs-full_IncomeTaxExpenseContinuingOperations" ||
      norm === "법인세비용" ||
      norm === "법인세비용(수익)" ||
      norm === "법인세수익"
    ) {
      entry.section = 75;
      continue;
    }

    // Discontinued / continuing operations
    if (
      id === "ifrs-full_ProfitLossFromContinuingOperations" ||
      norm.includes("계속영업이익") ||
      norm.includes("계속영업손익")
    ) {
      entry.section = 78.1;
      continue;
    }
    if (
      id === "ifrs-full_ProfitLossFromDiscontinuedOperations" ||
      norm.includes("중단영업이익") ||
      norm.includes("중단영업손익")
    ) {
      entry.section = 78.2;
      continue;
    }

    // Net income
    if (
      id === "ifrs-full_ProfitLoss" ||
      norm === "당기순이익" ||
      norm === "당기순이익(손실)" ||
      norm === "당기순손익" ||
      norm === "연결당기순이익"
    ) {
      entry.section = 80;
      ctx = 66;
      continue;
    }

    entry.section = ctx;
  }
}

function tagCfSections(entries: KeyedEntry[]): void {
  let ctx = 0;

  for (const entry of entries) {
    const id = entry.accountId ?? "";
    const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");

    // Beginning / Ending cash
    if (
      id === "dart_CashAndCashEquivalentsAtBeginningOfPeriodCf" ||
      norm === "기초현금및현금성자산" ||
      norm === "기초의현금및현금성자산"
    ) {
      entry.section = 45;
      continue;
    }
    if (
      id === "dart_CashAndCashEquivalentsAtEndOfPeriodCf" ||
      norm === "기말현금및현금성자산" ||
      norm === "기말의현금및현금성자산"
    ) {
      entry.section = 50;
      continue;
    }

    // Net increase/decrease & FX effect on cash
    if (
      id === "ifrs-full_IncreaseDecreaseInCashAndCashEquivalents" ||
      id ===
        "ifrs-full_IncreaseDecreaseInCashAndCashEquivalentsBeforeEffectOfExchangeRateChanges" ||
      norm.startsWith("현금및현금성자산의순증가") ||
      norm.startsWith("현금및현금성자산의증가") ||
      norm.startsWith("환율변동효과반영전현금및현금성자산")
    ) {
      entry.section = 40;
      continue;
    }
    if (
      id === "ifrs-full_EffectOfExchangeRateChangesOnCashAndCashEquivalents" ||
      norm.includes("환율변동효과") ||
      norm === "외화환산으로인한현금의변동"
    ) {
      entry.section = 42;
      continue;
    }

    // Section headers
    if (
      id === "ifrs-full_CashFlowsFromUsedInOperatingActivities" ||
      norm === "영업활동현금흐름" ||
      norm === "영업활동으로인한현금흐름" ||
      norm === "영업활동순현금흐름"
    ) {
      entry.section = 10;
      ctx = 13;
      continue;
    }
    if (
      id === "ifrs-full_CashFlowsFromUsedInInvestingActivities" ||
      norm === "투자활동현금흐름" ||
      norm === "투자활동으로인한현금흐름" ||
      norm === "투자활동순현금흐름"
    ) {
      entry.section = 20;
      ctx = 21;
      continue;
    }
    if (
      id === "ifrs-full_CashFlowsFromUsedInFinancingActivities" ||
      norm === "재무활동현금흐름" ||
      norm === "재무활동으로인한현금흐름" ||
      norm === "재무활동순현금흐름"
    ) {
      entry.section = 30;
      ctx = 31;
      continue;
    }

    // Operating CF internal anchors
    if (
      id === "dart_ProfitLossForStatementOfCashFlows" ||
      id === "ifrs-full_ProfitLoss" ||
      norm === "당기순이익" ||
      norm === "당기순이익(손실)" ||
      norm === "당기순손익"
    ) {
      entry.section = 11;
      continue;
    }
    if (
      id === "ifrs-full_AdjustmentsForReconcileProfitLoss" ||
      norm === "당기순이익조정을위한가감" ||
      norm === "가감" ||
      norm === "조정"
    ) {
      entry.section = 12;
      ctx = 13;
      continue;
    }
    if (
      id === "dart_AdjustmentsForAssetsLiabilitiesOfOperatingActivities" ||
      norm === "영업활동으로인한자산부채의변동"
    ) {
      entry.section = 14;
      ctx = 15;
      continue;
    }
    if (
      id === "ifrs-full_CashFlowsFromUsedInOperations" ||
      norm === "영업에서창출된현금흐름" ||
      norm === "영업에서창출된현금"
    ) {
      entry.section = 16;
      continue;
    }

    // Operating interest / dividends received / taxes paid
    if (
      id === "ifrs-full_InterestReceivedClassifiedAsOperatingActivities" ||
      ((ctx === 13 || ctx === 15) &&
        (norm === "이자수취" || norm === "이자의수취" || norm === "이자수취(영업)"))
    ) {
      entry.section = 17.1;
      continue;
    }
    if (
      id === "ifrs-full_InterestPaidClassifiedAsOperatingActivities" ||
      ((ctx === 13 || ctx === 15) &&
        (norm === "이자지급" || norm === "이자의지급" || norm === "이자지급(영업)"))
    ) {
      entry.section = 17.2;
      continue;
    }
    if (
      id === "ifrs-full_DividendsReceivedClassifiedAsOperatingActivities" ||
      ((ctx === 13 || ctx === 15) &&
        (norm === "배당금수취" ||
          norm === "배당금수입" ||
          norm === "배당금수취(영업)"))
    ) {
      entry.section = 17.3;
      continue;
    }
    if (
      id === "ifrs-full_IncomeTaxesPaidRefundClassifiedAsOperatingActivities" ||
      id === "ifrs-full_IncomeTaxesPaidRefund" ||
      ((ctx === 13 || ctx === 15) &&
        (norm.startsWith("법인세납부") ||
          norm.startsWith("법인세의납부") ||
          norm === "법인세납부액"))
    ) {
      entry.section = 17.4;
      continue;
    }

    // Explicit Investing/Financing suffix safeguards
    if (id.endsWith("ClassifiedAsInvestingActivities")) {
      entry.section = 21;
      continue;
    }
    if (id.endsWith("ClassifiedAsFinancingActivities")) {
      entry.section = 31;
      continue;
    }

    // Working capital changes in reports omitting section 14 header (e.g. 2016)
    if (
      ctx === 13 &&
      /^(?:ifrs-full|dart)_AdjustmentsFor(?:Decrease|Increase)/i.test(id)
    ) {
      entry.section = 15;
      continue;
    }

    // Held-for-sale cash adjustment appearing outside Investing/Financing
    if (
      ctx === 0 ||
      norm.includes("매각예정자산으로분류된현금") ||
      norm === "매각예정분류"
    ) {
      entry.section = 43;
      continue;
    }

    entry.section = ctx || 13;
  }
}

interface GroupedYearEntry {
  entry: ExtractedRowEntry;
  baseKey: string;
  scope: string;
  preSection: number;
}

function assignKeysForYearEntries(
  div: StatementDiv,
  entries: ExtractedRowEntry[]
): KeyedEntry[] {
  const sorted = [...entries].sort((a, b) => {
    if (a.ord !== b.ord) {
      return a.ord - b.ord;
    }
    return a.originalIndex - b.originalIndex;
  });

  const groups = new Map<string, GroupedYearEntry[]>();
  let bsCtx = 15;

  for (const entry of sorted) {
    const normalizedId = normalizeAccountId(entry.raw.account_id);
    const rawName = (entry.raw.account_nm ?? "").trim() || "(계정과목 미상)";
    const baseKey =
      normalizedId ?? `custom:${normalizeAccountName(rawName)}`;

    let preSection = 0;
    let scope = "";
    if (div === "BS") {
      const cls = classifyBsSection(normalizedId, rawName, bsCtx);
      preSection = cls.section;
      bsCtx = cls.nextCtx;
      scope = getSectionBucket("BS", preSection);
    }

    const groupKey = scope ? `${scope}::${baseKey}` : baseKey;
    const item: GroupedYearEntry = { entry, baseKey, scope, preSection };

    const group = groups.get(groupKey);
    if (group) {
      group.push(item);
    } else {
      groups.set(groupKey, [item]);
    }
  }

  const keyed: KeyedEntry[] = [];
  const usedScopedKeys = new Set<string>();

  for (const group of groups.values()) {
    const baseKey = group[0].baseKey;
    const scopePrefix = group[0].scope ? `${group[0].scope}::` : "";

    // Primary row: first row with account_detail === "-" or "", otherwise first in ord order
    let primaryIndex = group.findIndex((item) => {
      const detail = (item.entry.raw.account_detail ?? "").trim();
      return !detail || detail === "-";
    });
    if (primaryIndex === -1) {
      primaryIndex = 0;
    }

    const primaryEntry = group[primaryIndex].entry;
    const primaryName =
      (primaryEntry.raw.account_nm ?? "").trim() || "(계정과목 미상)";
    const primaryNormName = normalizeAccountName(primaryName);

    group.forEach((item, idxInGroup) => {
      const { entry, preSection } = item;
      const normalizedId = normalizeAccountId(entry.raw.account_id);
      const isStd = normalizedId !== null;
      const rawName = (entry.raw.account_nm ?? "").trim() || "(계정과목 미상)";
      const detail = (entry.raw.account_detail ?? "").trim();

      let finalKey = baseKey;
      let displayName = rawName;

      if (idxInGroup !== primaryIndex) {
        if (detail && detail !== "-") {
          const detailNorm = normalizeAccountName(detail);
          let candidate = `${baseKey}::detail:${detailNorm}`;
          let seq = 2;
          while (usedScopedKeys.has(`${scopePrefix}${candidate}`)) {
            candidate = `${baseKey}::detail:${detailNorm}#${seq++}`;
          }
          finalKey = candidate;
          if (!rawName.includes(detail)) {
            displayName = `${rawName} (${detail})`;
          }
        } else {
          const normName = normalizeAccountName(rawName);
          if (normName !== primaryNormName) {
            let candidate = `${baseKey}::nm:${normName}`;
            let seq = 2;
            while (usedScopedKeys.has(`${scopePrefix}${candidate}`)) {
              candidate = `${baseKey}::nm:${normName}#${seq++}`;
            }
            finalKey = candidate;
          } else {
            let candidate = `${baseKey}::dup:${idxInGroup}`;
            let seq = 2;
            while (usedScopedKeys.has(`${scopePrefix}${candidate}`)) {
              candidate = `${baseKey}::dup:${idxInGroup}#${seq++}`;
            }
            finalKey = candidate;
          }
        }
      } else {
        while (usedScopedKeys.has(`${scopePrefix}${finalKey}`)) {
          finalKey = `${baseKey}::p`;
        }
      }

      usedScopedKeys.add(`${scopePrefix}${finalKey}`);
      keyed.push({
        key: finalKey,
        accountId: normalizedId,
        isStandard: isStd,
        displayName,
        amount: entry.amount,
        ord: entry.ord,
        originalIndex: entry.originalIndex,
        section: preSection,
      });
    });
  }

  keyed.sort((a, b) => {
    if (a.ord !== b.ord) {
      return a.ord - b.ord;
    }
    return a.originalIndex - b.originalIndex;
  });

  if (div === "BS") {
    tagBsSections(keyed);
  } else if (div === "IS") {
    tagIsSections(keyed);
  } else {
    tagCfSections(keyed);
  }

  return keyed;
}

function isSummaryRow(
  key: string,
  accountId: string | null,
  accountName: string
): boolean {
  if (key.includes("::detail:") || key.includes("::dup:")) {
    return false;
  }
  if (accountId && SUMMARY_ACCOUNT_IDS.has(accountId)) {
    return true;
  }
  const norm = normalizeAccountName(accountName);
  return SUMMARY_NORMALIZED_NAMES.has(norm);
}

interface WorkingRow {
  key: string;
  accountId: string | null;
  isStandard: boolean;
  accountName: string;
  section: number;
  values: Record<number, number | null>;
  ordByYear: Map<number, number>;
  firstOriginalIndex: number;
}

function getSectionBucket(div: StatementDiv, section: number): string {
  if (div === "BS") {
    if (section <= 11) return "BS_CA";
    if (section <= 19) return "BS_UA";
    if (section <= 21) return "BS_NCA";
    if (section === 30) return "BS_A";
    if (section <= 41) return "BS_CL";
    if (section <= 49) return "BS_UL";
    if (section <= 51) return "BS_NCL";
    if (section === 60) return "BS_L";
    if (section === 70) return "BS_EQ_ITEM";
    if (section === 80) return "BS_EQ";
    return "BS_EL";
  }

  if (div === "IS") {
    if (section >= 87 && section < 88) return "IS_ATTR_NI";
    if (section >= 88 && section < 89) return "IS_ATTR_CI";
    if (section >= 82 && section <= 83) return "IS_OCI";
    if (section >= 95) return "IS_EPS";
    return "IS_MAIN";
  }

  // CF
  if (section <= 19) return "CF_OP";
  if (section <= 29) return "CF_INV";
  if (section <= 39) return "CF_FIN";
  return "CF_CASH";
}

const EXACT_NAME_SYNONYMS: Record<string, string> = {
  // BS
  지배기업의소유주에게귀속되는자본: "지배기업소유주지분",
  지배기업소유주에게귀속되는자본: "지배기업소유주지분",
  지배기업의소유주에게귀속되는지분: "지배기업소유주지분",
  지배기업소유주에게귀속되는지분: "지배기업소유주지분",
  지배기업의소유주지분: "지배기업소유주지분",
  지배기업소유지분: "지배기업소유주지분",
  매출채권및기타유동채권: "매출채권및기타채권",
  장기성매출채권및기타채권: "장기매출채권및기타채권",
  장기매출채권및기타비유동채권: "장기매출채권및기타채권",
  장기매출채권및기타비유동금융자산: "장기매출채권및기타채권",
  매출채권및기타비유동채권: "장기매출채권및기타채권",
  당기손익공정가치측정금융자산: "당기손익인식금융자산",
  유동당기손익인식금융자산: "당기손익인식금융자산",
  비유동당기손익인식금융자산: "당기손익인식금융자산",
  비유동당기손익공정가치측정지정금융자산: "당기손익인식금융자산",
  기타포괄손익공정가치측정금융자산: "기타포괄손익인식금융자산",
  비유동기타포괄손익인식금융자산: "기타포괄손익인식금융자산",
  비유동기타포괄손익공정가치측정금융자산: "기타포괄손익인식금융자산",
  미지급법인세: "당기법인세부채",
  장기매입채무및기타비유동채무: "장기매입채무및기타채무",
  장기성매입채무및기타채무: "장기매입채무및기타채무",
  장기성매입채무및기타비유동채무: "장기매입채무및기타채무",
  매입채무및기타비유동채무: "장기매입채무및기타채무",
  매입채무및기타유동채무: "매입채무및기타채무",
  미지급금및기타채무: "매입채무및기타채무",
  기타유동금융자산: "기타단기금융자산",
  단기금융상품: "단기금융자산",
  장기금융상품: "장기금융자산",
  유동확정계약자산: "계약자산",
  유동계약부채: "계약부채",
  단기선수금: "선수금",
  유동리스부채: "리스부채",
  비유동리스부채: "장기리스부채",
  유동충당부채: "충당부채",
  비유동충당부채: "장기성충당부채",
  영업권이외의무형자산: "무형자산",
  관계기업및공동기업투자주식: "관계기업투자",
  공동기업투자주식: "관계기업투자",
  관계기업에대한투자자산: "관계기업투자",
  지분법적용투자지분: "관계기업투자",
  "종속기업,조인트벤처와관계기업에대한투자자산": "관계기업투자",
  기타비유동금융부채: "비유동금융부채",
  퇴직급여부채: "순확정급여부채",
  자본과부채총계: "부채와자본총계",
  부채및자본총계: "부채와자본총계",
  자본및부채총계: "부채와자본총계",
  // IS / CIS
  총포괄이익: "총포괄손익",
  당기총포괄손익: "총포괄손익",
  금융원가: "금융비용",
  당기순손익: "당기순이익",
  연결당기순이익: "당기순이익",
  수익: "매출액",
  영업수익: "매출액",
  기타영업외수익: "기타수익",
  기타이익: "기타수익",
  기타영업외비용: "기타비용",
  기타손실: "기타비용",
  연결기타포괄손익: "기타포괄손익",
  // CF
  기초의현금및현금성자산: "기초현금및현금성자산",
  기말의현금및현금성자산: "기말현금및현금성자산",
  현금및현금성자산의증가: "현금및현금성자산의순증가",
  환율변동효과반영전현금및현금성자산의순증가: "현금및현금성자산의순증가",
  당기순이익조정을위한기타가감: "기타",
  법인세의납부: "법인세납부",
  법인세납부액: "법인세납부",
  이자의지급: "이자지급",
  이자의수취: "이자수취",
  배당금수입: "배당금수취",
  배당금의지급: "배당금지급",
  재무활동으로분류된배당금지급: "배당금지급",
  퇴직금의지급: "퇴직금지급",
  금융리스부채의지급: "리스부채상환",
  리스부채의상환: "리스부채상환",
  재무활동으로분류된리스부채의지급: "리스부채상환",
  유형자산감가상각비: "감가상각비",
  사용권자산감가상각비: "사용권자산상각비",
  기타의대손상각비: "기타대손상각비",
  단기차입금의차입: "단기차입금증가",
  단기차입금의증가: "단기차입금증가",
  단기금융상품의처분: "단기금융자산감소",
  단기금융자산의감소: "단기금융자산감소",
  단기금융상품의취득: "단기금융자산증가",
  단기금융자산의증가: "단기금융자산증가",
  단기대여금의회수: "단기대여금회수",
  단기대여금의감소: "단기대여금회수",
  단기대여금의대여: "단기대여금대여",
  단기대여금의증가: "단기대여금대여",
  부가세예수금의증가: "부가가치세예수금의증가",
  단기성매출채권및기타채권: "매출채권및기타채권",
};

function canonicalizeNameForMerge(name: string): string {
  let s = normalizeAccountName(name)
    .replace(/[ㆍ·\-]/g, "")
    .replace(/조정$/, "");

  let prev = "";
  while (prev !== s) {
    prev = s;
    s = s.replace(
      /\((?:손실|수익|결손금|환입|환급|감소|증가|이익|매출액|영업|투자|재무)\)$/,
      ""
    );
  }

  return EXACT_NAME_SYNONYMS[s] ?? s;
}

function getSecondaryMergeSignature(
  div: StatementDiv,
  row: WorkingRow
): string | null {
  if (row.key.includes("::detail:") || row.key.includes("::dup:")) {
    return null;
  }

  const bucket = getSectionBucket(div, row.section);

  // Within IS_ATTR_NI / IS_ATTR_CI, merge by Owner vs Noncontrolling role
  if (bucket === "IS_ATTR_NI" || bucket === "IS_ATTR_CI") {
    const id = row.accountId ?? "";
    const norm = normalizeAccountName(row.accountName);
    if (id.includes("OwnersOfParent") || norm.includes("지배")) {
      return `${bucket}::OWNERS`;
    }
    if (id.includes("Noncontrolling") || norm.includes("비지배")) {
      return `${bucket}::NCI`;
    }
  }

  const canon = canonicalizeNameForMerge(row.accountName);
  if (!canon) {
    return null;
  }

  return `${bucket}::${canon}`;
}

function hasConflictingAccountIds(a: WorkingRow, b: WorkingRow): boolean {
  if (!a.accountId || !b.accountId || a.accountId === b.accountId) {
    return false;
  }
  const aNonCurr = /Non[cC]urrent|LongTerm/i.test(a.accountId);
  const aCurr = !aNonCurr && /Current|Short[tT]erm/i.test(a.accountId);
  const bNonCurr = /Non[cC]urrent|LongTerm/i.test(b.accountId);
  const bCurr = !bNonCurr && /Current|Short[tT]erm/i.test(b.accountId);
  if ((aCurr && bNonCurr) || (aNonCurr && bCurr)) {
    return true;
  }

  const aProceeds = a.accountId.includes("Proceeds");
  const aPurchase = a.accountId.includes("Purchase") || a.accountId.includes("Repayments");
  const bProceeds = b.accountId.includes("Proceeds");
  const bPurchase = b.accountId.includes("Purchase") || b.accountId.includes("Repayments");
  if ((aProceeds && bPurchase) || (aPurchase && bProceeds)) {
    return true;
  }

  return false;
}

function mergeDisjointRowsByCanonicalName(
  div: StatementDiv,
  rows: WorkingRow[],
  activeYearsAsc: number[]
): WorkingRow[] {
  const bySignature = new Map<string, WorkingRow[]>();
  const passthrough: WorkingRow[] = [];

  for (const row of rows) {
    const sig = getSecondaryMergeSignature(div, row);
    if (!sig) {
      passthrough.push(row);
      continue;
    }
    const list = bySignature.get(sig);
    if (list) {
      list.push(row);
    } else {
      bySignature.set(sig, [row]);
    }
  }

  const getLatestYear = (row: WorkingRow): number => {
    for (let i = activeYearsAsc.length - 1; i >= 0; i--) {
      const y = activeYearsAsc[i];
      if (row.values[y] !== null && row.values[y] !== undefined) {
        return y;
      }
    }
    return -1;
  };

  const mergedResult: WorkingRow[] = [...passthrough];

  for (const group of bySignature.values()) {
    if (group.length === 1) {
      mergedResult.push(group[0]);
      continue;
    }

    // Sort newest-populated first so recent name & section win
    group.sort((a, b) => {
      const yDiff = getLatestYear(b) - getLatestYear(a);
      if (yDiff !== 0) return yDiff;
      if (a.isStandard !== b.isStandard) return a.isStandard ? -1 : 1;
      return a.firstOriginalIndex - b.firstOriginalIndex;
    });

    const targets: WorkingRow[] = [];

    for (const candidate of group) {
      const candidateYears = activeYearsAsc.filter(
        (y) => candidate.values[y] !== null && candidate.values[y] !== undefined
      );

      let mergedIntoExisting = false;
      for (const target of targets) {
        if (hasConflictingAccountIds(target, candidate)) {
          continue;
        }
        const overlaps = candidateYears.some(
          (y) => target.values[y] !== null && target.values[y] !== undefined
        );
        if (overlaps) {
          continue;
        }

        // Merge candidate into target
        for (const y of candidateYears) {
          target.values[y] = candidate.values[y];
        }
        for (const [y, ord] of candidate.ordByYear.entries()) {
          if (!target.ordByYear.has(y)) {
            target.ordByYear.set(y, ord);
          }
        }
        if (!target.accountId && candidate.accountId) {
          target.accountId = candidate.accountId;
          target.isStandard = true;
        }
        mergedIntoExisting = true;
        break;
      }

      if (!mergedIntoExisting) {
        targets.push(candidate);
      }
    }

    mergedResult.push(...targets);
  }

  return mergedResult;
}

function detectNormalOrderYears(
  div: StatementDiv,
  activeYearsAsc: number[],
  keyedByYear: Map<number, KeyedEntry[]>
): number[] {
  const normalYears: number[] = [];

  for (const year of activeYearsAsc) {
    const entries = keyedByYear.get(year) ?? [];
    if (entries.length === 0) continue;

    const findOrd = (predicate: (e: KeyedEntry) => boolean): number | null => {
      const found = entries.find(predicate);
      return found ? found.ord : null;
    };

    if (div === "BS") {
      const ca = findOrd((e) => e.section === 10);
      const a = findOrd((e) => e.section === 30);
      const l = findOrd((e) => e.section === 60);
      const eq = findOrd((e) => e.section === 80);
      const cl = findOrd((e) => e.section === 40);

      const assetsOk = ca !== null && a !== null ? ca < a : true;
      const liabBeforeEq = l !== null && eq !== null ? l < eq : true;
      const clBeforeL = cl !== null && l !== null ? cl < l : true;
      if (assetsOk && liabBeforeEq && clBeforeL) {
        normalYears.push(year);
      }
    } else if (div === "IS") {
      const rev = findOrd((e) => e.section === 10);
      const op = findOrd((e) => e.section === 50);
      const ni = findOrd((e) => e.section === 80);
      if (rev !== null && ni !== null) {
        const opOk = op !== null ? rev < op && op < ni : rev < ni;
        if (opOk) {
          normalYears.push(year);
        }
      }
    } else {
      const opCf = findOrd((e) => e.section === 10);
      const invCf = findOrd((e) => e.section === 20);
      const finCf = findOrd((e) => e.section === 30);
      if (
        opCf !== null &&
        invCf !== null &&
        finCf !== null &&
        opCf < invCf &&
        invCf < finCf
      ) {
        normalYears.push(year);
      }
    }
  }

  return normalYears;
}

function getIntraSectionSubRank(div: StatementDiv, row: WorkingRow): number {
  const id = row.accountId ?? "";
  const norm = normalizeAccountName(row.accountName).replace(/[ㆍ·\-]/g, "");

  if (div === "BS") {
    // Current Assets (11)
    if (row.section === 11) {
      if (id === "ifrs-full_CashAndCashEquivalents" || norm.includes("현금및현금성자산")) {
        return 1;
      }
      if (
        id === "ifrs-full_OtherCurrentFinancialAssets" ||
        id === "ifrs-full_ShorttermDepositsNotClassifiedAsCashEquivalents" ||
        id === "dart_ShortTermDepositsNotClassifiedAsCashEquivalents" ||
        norm.includes("단기금융") ||
        norm.includes("기타단기금융") ||
        norm.includes("기타유동금융")
      ) {
        return 2;
      }
      if (
        id.includes("FinancialAssetsAt") ||
        id.includes("FinancialAssetDesignation") ||
        norm.includes("공정가치") ||
        norm.includes("상각후원가") ||
        norm.includes("단기투자")
      ) {
        return 3;
      }
      if (
        id === "ifrs-full_TradeAndOtherCurrentReceivables" ||
        id === "ifrs-full_CurrentTradeReceivables" ||
        norm.includes("매출채권")
      ) {
        return 4;
      }
      if (id.includes("ContractAsset") || id.includes("FirmCommitmentAsset") || norm.includes("계약자산")) {
        return 5;
      }
      if (id === "ifrs-full_Inventories" || norm === "재고자산") {
        return 6;
      }
      if (id === "ifrs-full_CurrentTaxAssets" || norm.includes("법인세자산")) {
        return 7;
      }
      if (id.includes("HeldForSale") || norm.includes("매각예정")) {
        return 9;
      }
      return 8;
    }

    // Noncurrent Assets (21)
    if (row.section === 21) {
      if (
        id.includes("FinancialAsset") ||
        id.includes("LongTermDeposits") ||
        id.includes("LongTermTrade") ||
        norm.includes("장기금융") ||
        norm.includes("장기투자") ||
        norm.includes("장기매출채권") ||
        norm.includes("장기성매출채권") ||
        norm.includes("장기기타채권") ||
        norm.includes("공정가치") ||
        norm.includes("상각후원가")
      ) {
        return 1;
      }
      if (
        id.includes("Associates") ||
        id.includes("EquityMethod") ||
        norm.includes("관계기업") ||
        norm.includes("공동기업") ||
        norm.includes("지분법")
      ) {
        return 2;
      }
      if (id === "ifrs-full_InvestmentProperty" || norm.includes("투자부동산")) {
        return 3;
      }
      if (id === "ifrs-full_PropertyPlantAndEquipment" || norm === "유형자산") {
        return 4;
      }
      if (id === "ifrs-full_RightofuseAssets" || norm.includes("사용권자산")) {
        return 5;
      }
      if (id.includes("Intangible") || id.includes("Goodwill") || norm.includes("무형자산") || norm === "영업권") {
        return 6;
      }
      if (id === "ifrs-full_DeferredTaxAssets" || norm.includes("이연법인세자산")) {
        return 7;
      }
      if (id.includes("DefinedBenefit") || id.includes("Postemployment") || norm.includes("순확정급여자산")) {
        return 8;
      }
      return 9;
    }

    // Current Liabilities (41)
    if (row.section === 41) {
      if (id === "ifrs-full_TradeAndOtherCurrentPayables" || norm.includes("매입채무") || norm.includes("미지급금")) {
        return 1;
      }
      if (id.includes("Borrowings") || norm.includes("차입금") || norm.includes("차입부채")) {
        return 2;
      }
      if (id.includes("LeaseLiabilities") || norm.includes("리스부채")) {
        return 3;
      }
      if (
        id.includes("ContractLiabilities") ||
        id.includes("FirmCommitmentLiabilities") ||
        id.includes("AdvancesCustomers") ||
        norm.includes("계약부채") ||
        norm.includes("선수금")
      ) {
        return 4;
      }
      if (id.includes("Provisions") || norm.includes("충당부채")) {
        return 5;
      }
      if (id === "ifrs-full_CurrentTaxLiabilities" || norm.includes("법인세부채")) {
        return 6;
      }
      if (id.includes("HeldForSale") || norm.includes("매각예정")) {
        return 8;
      }
      return 7;
    }

    // Noncurrent Liabilities (51)
    if (row.section === 51) {
      if (id.includes("Borrowings") || id.includes("Bonds") || norm.includes("차입") || norm.includes("사채")) {
        return 1;
      }
      if (id.includes("Payables") || norm.includes("매입채무") || norm.includes("미지급")) {
        return 2;
      }
      if (id.includes("LeaseLiabilities") || norm.includes("리스부채")) {
        return 3;
      }
      if (id.includes("DefinedBenefit") || id.includes("Postemployment") || norm.includes("퇴직급여") || norm.includes("순확정급여부채")) {
        return 4;
      }
      if (id.includes("Provisions") || norm.includes("충당부채")) {
        return 5;
      }
      if (id === "ifrs-full_DeferredTaxLiabilities" || norm.includes("이연법인세부채")) {
        return 6;
      }
      return 7;
    }

    // Equity items (70)
    if (row.section === 70) {
      if (
        id === "ifrs-full_EquityAttributableToOwnersOfParent" ||
        norm.includes("지배기업소유주") ||
        norm.includes("지배기업의소유주")
      ) {
        return 1;
      }
      if (id === "dart_ContributedEquity" || norm === "납입자본") {
        return 2;
      }
      if (id === "ifrs-full_IssuedCapital" || norm === "자본금") {
        return 3;
      }
      if (
        id === "ifrs-full_SharePremium" ||
        id === "dart_CapitalSurplus" ||
        id === "dart_OtherCapitalSurplus" ||
        id === "ifrs-full_AdditionalPaidinCapital" ||
        norm.includes("주식발행초과금") ||
        norm.includes("자본잉여금") ||
        norm.includes("기타불입자본")
      ) {
        return 4;
      }
      if (
        id === "dart_ElementsOfOtherStockholdersEquity" ||
        norm.includes("기타자본구성요소") ||
        norm.includes("기타자본항목")
      ) {
        return 5;
      }
      if (id === "ifrs-full_RetainedEarnings" || norm.includes("이익잉여금")) {
        return 6;
      }
      if (id === "ifrs-full_NoncontrollingInterests" || norm.includes("비지배지분")) {
        return 7;
      }
      return 6;
    }
  }

  return 5;
}

function sortRowsCanonically(
  div: StatementDiv,
  rows: WorkingRow[],
  activeYearsAsc: number[],
  normalOrderYearsAsc: number[]
): WorkingRow[] {
  const getReferenceOrd = (
    row: WorkingRow
  ): { isNormal: boolean; ord: number; latestOrd: number } => {
    let latestOrd = Number.MAX_SAFE_INTEGER;
    for (let i = activeYearsAsc.length - 1; i >= 0; i--) {
      const o = row.ordByYear.get(activeYearsAsc[i]);
      if (o !== undefined) {
        latestOrd = o;
        break;
      }
    }

    for (let i = normalOrderYearsAsc.length - 1; i >= 0; i--) {
      const o = row.ordByYear.get(normalOrderYearsAsc[i]);
      if (o !== undefined) {
        return { isNormal: true, ord: o, latestOrd };
      }
    }

    return { isNormal: false, ord: latestOrd, latestOrd };
  };

  return [...rows].sort((a, b) => {
    if (a.section !== b.section) {
      return a.section - b.section;
    }

    const subA = getIntraSectionSubRank(div, a);
    const subB = getIntraSectionSubRank(div, b);
    if (subA !== subB) {
      return subA - subB;
    }

    const refA = getReferenceOrd(a);
    const refB = getReferenceOrd(b);

    if (refA.isNormal && refB.isNormal && refA.ord !== refB.ord) {
      return refA.ord - refB.ord;
    }
    if (refA.isNormal !== refB.isNormal) {
      return refA.isNormal ? -1 : 1;
    }

    if (refA.latestOrd !== refB.latestOrd) {
      return refA.latestOrd - refB.latestOrd;
    }

    return a.firstOriginalIndex - b.firstOriginalIndex;
  });
}

const BS_CONTRA_ID_RE =
  /AllowanceFor|AccumulatedDepreciation|AccumulatedAmortisation|AccumulatedImpairment|PresentValueDiscount|GovernmentGrant|TreasuryShares|DiscountOnBonds|BondDiscount|ConversionRightsAdjustment|ExchangeableRightsAdjustment|WarrantAdjustment|ShareWarrantsAdjustment|LossValuation|ValuationAllowance|Contra(?!ct)/i;

const BS_CONTRA_NAME_TOKENS = [
  "대손충당금",
  "감가상각누계액",
  "상각누계액",
  "손상차손누계액",
  "평가충당금",
  "현재가치할인차금",
  "정부보조금",
  "국고보조금",
  "할인발행차금",
  "전환권조정",
  "교환권조정",
  "신주인수권조정",
  "차감계정",
  "매도가능금융자산평가손실",
];

const BS_LIABILITY_CONTRA_ID_RE =
  /FairValueOfPlanAssets|PlanAssets|InvestedAssetForPostemploymentBenefit|NationalPension|RetirementInsuranceDeposit/i;

const BS_LIABILITY_CONTRA_NAME_TOKENS = [
  "사외적립자산",
  "퇴직연금운용자산",
  "퇴직급여운용자산",
  "국민연금전환금",
  "퇴직보험예치금",
];

const BS_EQUITY_CONTRA_ID_RE = /LossesCumulativeEffect/i;

const BS_EQUITY_CONTRA_NAME_TOKENS = ["해외사업환산손실"];

function hasBsContraIdOnly(entry: KeyedEntry): boolean {
  const id = entry.accountId ?? "";
  if (!id) {
    return false;
  }
  if (BS_CONTRA_ID_RE.test(id)) {
    return true;
  }
  if ((entry.section === 41 || entry.section === 51) && BS_LIABILITY_CONTRA_ID_RE.test(id)) {
    return true;
  }
  if (entry.section === 70 && BS_EQUITY_CONTRA_ID_RE.test(id)) {
    return true;
  }
  return false;
}

function isBsContraName(entry: KeyedEntry): boolean {
  const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");
  if (norm === "자기주식" || norm === "자기주식의취득") {
    return true;
  }
  if (BS_CONTRA_NAME_TOKENS.some((token) => norm.includes(token))) {
    return true;
  }
  if (
    (entry.section === 41 || entry.section === 51) &&
    BS_LIABILITY_CONTRA_NAME_TOKENS.some((token) => norm.includes(token))
  ) {
    return true;
  }
  if (
    entry.section === 70 &&
    BS_EQUITY_CONTRA_NAME_TOKENS.some((token) => norm.includes(token))
  ) {
    return true;
  }
  return false;
}

function isBsContraAccount(entry: KeyedEntry): boolean {
  return hasBsContraIdOnly(entry) || isBsContraName(entry);
}

function signedBsContribution(entry: KeyedEntry): number {
  if (isBsContraAccount(entry)) {
    return -Math.abs(entry.amount);
  }
  return entry.amount;
}

const BS_SECTION_HEADER_CODES = new Set([10, 20, 30, 40, 50, 60, 80, 90]);

function isProtectedFromRollingUp(entry: KeyedEntry): boolean {
  if (BS_SECTION_HEADER_CODES.has(entry.section)) {
    return true;
  }
  const id = entry.accountId ?? "";
  if (
    id === "ifrs-full_EquityAttributableToOwnersOfParent" ||
    id === "ifrs-full_NoncontrollingInterests" ||
    id === "dart_ContributedEquity"
  ) {
    return true;
  }
  const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");
  return (
    isOwnersOfParentEquityName(norm) ||
    norm === "비지배지분" ||
    norm === "납입자본"
  );
}

function isProtectedChild(entry: KeyedEntry): boolean {
  if (BS_SECTION_HEADER_CODES.has(entry.section)) {
    return true;
  }
  const id = entry.accountId ?? "";
  if (
    id === "ifrs-full_EquityAttributableToOwnersOfParent" ||
    id === "ifrs-full_NoncontrollingInterests" ||
    id === "dart_ContributedEquity" ||
    id === "ifrs-full_IssuedCapital" ||
    id === "ifrs-full_RetainedEarnings"
  ) {
    return true;
  }
  const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");
  return (
    isOwnersOfParentEquityName(norm) ||
    norm === "자본금" ||
    norm === "이익잉여금" ||
    norm === "이익잉여금(결손금)" ||
    norm === "비지배지분" ||
    norm === "납입자본"
  );
}

function bsTolerance(target: number): number {
  return Math.max(10, Math.round(Math.abs(target) * 1e-6));
}

interface RollupPair {
  parentKey: string;
  childKey: string;
}

function removeZeroParentGrossContraRollups(
  work: KeyedEntry[],
  removedPairs: RollupPair[]
): number {
  let removedSignedDelta = 0;

  for (let i = work.length - 2; i >= 0; i--) {
    const parent = work[i];
    if (
      parent.amount !== 0 ||
      isBsContraAccount(parent) ||
      isProtectedFromRollingUp(parent)
    ) {
      continue;
    }

    if (isBsContraAccount(work[i + 1])) {
      continue;
    }

    let subSum = 0;
    let hasNonZero = false;
    let hasContra = false;
    let maxChildAbs = 0;

    for (let j = i + 1; j < work.length; j++) {
      const child = work[j];
      if (isProtectedChild(child)) {
        break;
      }

      if (child.amount !== 0) {
        hasNonZero = true;
        maxChildAbs = Math.max(maxChildAbs, Math.abs(child.amount));
      }
      if (isBsContraAccount(child)) {
        hasContra = true;
      }

      subSum += signedBsContribution(child);

      if (
        j >= i + 2 &&
        hasNonZero &&
        hasContra &&
        Math.abs(subSum) <= bsTolerance(maxChildAbs)
      ) {
        let endJ = j;
        while (
          endJ + 1 < work.length &&
          work[endJ + 1].amount === 0 &&
          isBsContraAccount(work[endJ + 1])
        ) {
          endJ++;
        }

        for (let k = i + 1; k <= endJ; k++) {
          removedPairs.push({ parentKey: parent.key, childKey: work[k].key });
        }
        work.splice(i + 1, endJ - i);
        removedSignedDelta += subSum;
        break;
      }
    }
  }

  return removedSignedDelta;
}

function normalizeStandaloneContraSigns(
  work: KeyedEntry[],
  sectionTotal: number | null
): void {
  if (sectionTotal === null) {
    return;
  }

  const tol = bsTolerance(sectionTotal);
  const rawSum = work.reduce((acc, x) => acc + x.amount, 0);
  const signedSum = work.reduce((acc, x) => acc + signedBsContribution(x), 0);

  if (
    Math.abs(rawSum - sectionTotal) > tol &&
    Math.abs(signedSum - sectionTotal) <= tol
  ) {
    for (const entry of work) {
      if (isBsContraAccount(entry) && entry.amount > 0) {
        entry.amount = -entry.amount;
      }
    }
    return;
  }

  // Case 2: non-contra account name tagged with a contra XBRL ID stored negatively
  if (Math.abs(rawSum - sectionTotal) > tol) {
    const misTaggedNegatives = work.filter(
      (entry) =>
        entry.amount < 0 && hasBsContraIdOnly(entry) && !isBsContraName(entry)
    );
    if (misTaggedNegatives.length > 0) {
      const candidateSet = new Set(misTaggedNegatives);
      const flippedSum = work.reduce(
        (acc, x) => acc + (candidateSet.has(x) ? Math.abs(x.amount) : x.amount),
        0
      );
      if (Math.abs(flippedSum - sectionTotal) <= tol) {
        for (const entry of misTaggedNegatives) {
          entry.amount = Math.abs(entry.amount);
        }
      }
    }
  }
}

function dedupeBsSectionItems(
  items: KeyedEntry[],
  sectionTotal: number | null,
  normalizeTopLevelContraSign = false
): { kept: KeyedEntry[]; removedPairs: RollupPair[] } {
  if (items.length <= 1) {
    if (normalizeTopLevelContraSign) {
      normalizeStandaloneContraSigns(items, sectionTotal);
    }
    return { kept: items, removedPairs: [] };
  }

  let currentSum = items.reduce((acc, x) => acc + signedBsContribution(x), 0);
  const rawSum = items.reduce((acc, x) => acc + x.amount, 0);
  const initialDiff =
    sectionTotal !== null ? Math.abs(currentSum - sectionTotal) : 0;

  // Short-circuit only when both signed sum and stored raw sum match sectionTotal
  if (
    sectionTotal !== null &&
    initialDiff <= bsTolerance(sectionTotal) &&
    Math.abs(rawSum - sectionTotal) <= bsTolerance(sectionTotal)
  ) {
    return { kept: items, removedPairs: [] };
  }

  const work = [...items];
  const removedPairs: RollupPair[] = [];

  // Handle 0-valued parents wrapping gross + contra children that cancel to ~0
  currentSum -= removeZeroParentGrossContraRollups(work, removedPairs);

  const postZeroDiff =
    sectionTotal !== null ? Math.abs(currentSum - sectionTotal) : 0;

  // Bottom-up (right-to-left) recursive roll-up reduction for non-zero parents
  if (sectionTotal === null || postZeroDiff > bsTolerance(sectionTotal)) {
    for (let i = work.length - 2; i >= 0; i--) {
      if (
        sectionTotal !== null &&
        Math.abs(currentSum - sectionTotal) <= bsTolerance(sectionTotal)
      ) {
        break;
      }

      const parent = work[i];
      if (
        parent.amount === 0 ||
        isBsContraAccount(parent) ||
        isProtectedFromRollingUp(parent)
      ) {
        continue;
      }

      const parentTol = bsTolerance(parent.amount);
      let subSum = 0;

      for (let j = i + 1; j < work.length; j++) {
        if (isProtectedChild(work[j])) {
          break;
        }

        subSum += signedBsContribution(work[j]);

        if (Math.abs(subSum - parent.amount) <= parentTol) {
          let endJ = j;
          while (
            endJ + 1 < work.length &&
            work[endJ + 1].amount === 0 &&
            isBsContraAccount(work[endJ + 1])
          ) {
            endJ++;
          }

          for (let k = i + 1; k <= endJ; k++) {
            removedPairs.push({ parentKey: parent.key, childKey: work[k].key });
          }
          work.splice(i + 1, endJ - i);
          currentSum -= subSum;
          break;
        }
      }
    }
  }

  let finalWork = work;
  let finalRemoved = removedPairs;

  // Global section safety guard: revert roll-up removals if alignment with sectionTotal did not improve
  if (
    sectionTotal !== null &&
    Math.abs(currentSum - sectionTotal) >= initialDiff &&
    Math.abs(currentSum - sectionTotal) > bsTolerance(sectionTotal)
  ) {
    finalWork = [...items];
    finalRemoved = [];
  }

  if (normalizeTopLevelContraSign) {
    normalizeStandaloneContraSigns(finalWork, sectionTotal);
  }

  return { kept: finalWork, removedPairs: finalRemoved };
}

function isEquityOwnersTargetRow(entry: KeyedEntry): boolean {
  const id = entry.accountId ?? "";
  if (id === "ifrs-full_EquityAttributableToOwnersOfParent") {
    return true;
  }
  const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");
  return isOwnersOfParentEquityName(norm);
}

function isEquityWrapperRow(entry: KeyedEntry): boolean {
  const id = entry.accountId ?? "";
  if (id === "ifrs-full_NoncontrollingInterests" || id === "dart_ContributedEquity") {
    return true;
  }
  const norm = normalizeAccountName(entry.displayName).replace(/[ㆍ·\-]/g, "");
  return norm === "비지배지분" || norm === "납입자본";
}

function removeBsRollupSubItemsAcrossYears(
  activeYearsAsc: number[],
  keyedByYear: Map<number, KeyedEntry[]>
): void {
  const knownChildOfParent = new Set<string>();

  // Pass 1: arithmetic roll-up detection per year & section
  for (const year of activeYearsAsc) {
    const entries = keyedByYear.get(year) ?? [];
    if (entries.length === 0) {
      continue;
    }

    const sectionTotalByCode = new Map<number, number>();
    let ownersEquityTarget: number | null = null;

    for (const e of entries) {
      if (e.section === 10 || e.section === 20 || e.section === 40 || e.section === 50) {
        sectionTotalByCode.set(e.section, e.amount);
      } else if (e.section === 70 && isEquityOwnersTargetRow(e)) {
        ownersEquityTarget = e.amount;
      }
    }

    const bucket11 = entries.filter((e) => e.section === 11);
    const bucket21 = entries.filter((e) => e.section === 21);
    const bucket41 = entries.filter((e) => e.section === 41);
    const bucket51 = entries.filter((e) => e.section === 51);
    const bucket70Owners = entries.filter(
      (e) =>
        e.section === 70 &&
        !isEquityOwnersTargetRow(e) &&
        !isEquityWrapperRow(e)
    );

    const res11 = dedupeBsSectionItems(
      bucket11,
      sectionTotalByCode.get(10) ?? null,
      true
    );
    const res21 = dedupeBsSectionItems(
      bucket21,
      sectionTotalByCode.get(20) ?? null,
      true
    );
    const res41 = dedupeBsSectionItems(
      bucket41,
      sectionTotalByCode.get(40) ?? null,
      true
    );
    const res51 = dedupeBsSectionItems(
      bucket51,
      sectionTotalByCode.get(50) ?? null,
      true
    );
    const res70 = dedupeBsSectionItems(
      bucket70Owners,
      ownersEquityTarget,
      false
    );

    const keptEntries = new Set<KeyedEntry>([
      ...res11.kept,
      ...res21.kept,
      ...res41.kept,
      ...res51.kept,
      ...res70.kept,
    ]);

    for (const pair of [
      ...res11.removedPairs,
      ...res21.removedPairs,
      ...res41.removedPairs,
      ...res51.removedPairs,
      ...res70.removedPairs,
    ]) {
      knownChildOfParent.add(`${pair.parentKey}=>${pair.childKey}`);
    }

    const targetSections = new Set([11, 21, 41, 51]);
    const filtered = entries.filter((e) => {
      if (targetSections.has(e.section)) {
        return keptEntries.has(e);
      }
      if (
        e.section === 70 &&
        !isEquityOwnersTargetRow(e) &&
        !isEquityWrapperRow(e)
      ) {
        return keptEntries.has(e);
      }
      return true;
    });

    keyedByYear.set(year, filtered);
  }

  // Pass 2: remove comparative 0-valued echoes of known roll-up children
  if (knownChildOfParent.size === 0) {
    return;
  }

  for (const year of activeYearsAsc) {
    const entries = keyedByYear.get(year) ?? [];
    if (entries.length === 0) {
      continue;
    }

    const cleaned: KeyedEntry[] = [];
    for (let idx = 0; idx < entries.length; idx++) {
      const cur = entries[idx];
      if (cur.amount === 0) {
        let isKnownZeroChild = false;
        for (let p = cleaned.length - 1; p >= 0; p--) {
          const prev = cleaned[p];
          if (prev.section !== cur.section) {
            break;
          }
          if (knownChildOfParent.has(`${prev.key}=>${cur.key}`)) {
            isKnownZeroChild = true;
            break;
          }
        }
        if (isKnownZeroChild) {
          continue;
        }
      }
      cleaned.push(cur);
    }

    keyedByYear.set(year, cleaned);
  }
}

function buildStatement(
  div: StatementDiv,
  activeYearsAsc: number[],
  rawByYear: Map<number, ExtractedRowEntry[]>
): NormalizedStatement {
  const keyedByYear = new Map<number, KeyedEntry[]>();
  const rowMap = new Map<string, WorkingRow>();

  for (const year of activeYearsAsc) {
    const rawEntries = rawByYear.get(year) ?? [];
    const keyed = assignKeysForYearEntries(div, rawEntries);
    keyedByYear.set(year, keyed);
  }

  // Only BS applies roll-up sub-item deduplication; IS/CIS and CF keep all breakdown rows intact
  if (div === "BS") {
    removeBsRollupSubItemsAcrossYears(activeYearsAsc, keyedByYear);
  }

  // Merge entries sharing identical normalized key across years (BS isolated per section bucket)
  for (const year of activeYearsAsc) {
    const keyed = keyedByYear.get(year) ?? [];
    for (const entry of keyed) {
      const lookupKey =
        div === "BS"
          ? `${getSectionBucket("BS", entry.section)}::${entry.key}`
          : entry.key;
      let existing = rowMap.get(lookupKey);
      if (!existing) {
        const emptyValues: Record<number, number | null> = {};
        for (const y of activeYearsAsc) {
          emptyValues[y] = null;
        }
        existing = {
          key: entry.key,
          accountId: entry.accountId,
          isStandard: entry.isStandard,
          accountName: entry.displayName,
          section: entry.section,
          values: emptyValues,
          ordByYear: new Map(),
          firstOriginalIndex: entry.originalIndex,
        };
        rowMap.set(lookupKey, existing);
      } else {
        existing.accountId = entry.accountId;
        existing.isStandard = entry.isStandard;
        existing.accountName = entry.displayName;
        existing.section = entry.section;
      }

      existing.values[year] = entry.amount;
      existing.ordByYear.set(year, entry.ord);
    }
  }

  // Secondary merge across years when standard codes migrated (disjoint years only, same section bucket)
  const mergedRows = mergeDisjointRowsByCanonicalName(
    div,
    Array.from(rowMap.values()),
    activeYearsAsc
  );

  const normalOrderYearsAsc = detectNormalOrderYears(
    div,
    activeYearsAsc,
    keyedByYear
  );

  const sortedRows = sortRowsCanonically(
    div,
    mergedRows,
    activeYearsAsc,
    normalOrderYearsAsc
  );

  // Ensure unique row.key across BS buckets only where same key appears in multiple BS sections
  if (div === "BS") {
    const keyCounts = new Map<string, number>();
    for (const row of sortedRows) {
      keyCounts.set(row.key, (keyCounts.get(row.key) ?? 0) + 1);
    }
    const usedFinalKeys = new Set<string>();
    for (const row of sortedRows) {
      let candidate = row.key;
      if ((keyCounts.get(row.key) ?? 0) > 1) {
        candidate = `${row.key}::${getSectionBucket("BS", row.section)}`;
      }
      while (usedFinalKeys.has(candidate)) {
        candidate = `${candidate}#`;
      }
      usedFinalKeys.add(candidate);
      row.key = candidate;
    }
  }

  const rows: NormalizedRow[] = sortedRows.map((row) => ({
    key: row.key,
    accountId: row.accountId,
    isStandard: row.isStandard,
    accountName: row.accountName,
    isSummary: isSummaryRow(row.key, row.accountId, row.accountName),
    isPerShare: isPerShareRow(row.accountId, row.accountName),
    values: row.values,
  }));

  return {
    div,
    name: STATEMENT_NAMES[div],
    rows,
  };
}

function findBalanceSheetValue(
  rows: NormalizedRow[],
  year: number,
  targetIds: string[],
  targetNormNames: string[]
): number | null {
  const primaryRows = rows.filter(
    (r) => !r.key.includes("::detail:") && !r.key.includes("::dup:")
  );

  for (const id of targetIds) {
    const match = primaryRows.find(
      (r) => r.accountId === id && r.values[year] !== null
    );
    if (match) {
      return match.values[year];
    }
  }

  const nameSet = new Set(targetNormNames);
  for (const row of primaryRows) {
    if (row.values[year] === null) {
      continue;
    }
    if (nameSet.has(normalizeAccountName(row.accountName))) {
      return row.values[year];
    }
  }

  return null;
}

function getBsFilingRoundingTolerance(nums: number[]): number {
  if (nums.length === 0 || !nums.some((n) => n !== 0)) {
    return 10;
  }
  if (nums.every((n) => n % 1_000_000 === 0)) {
    return 1_000_000;
  }
  if (nums.every((n) => n % 1_000 === 0)) {
    return 1_000;
  }
  return 10;
}

function validateBalanceSheetYear(
  bsRows: NormalizedRow[],
  year: number
): BalanceSheetValidation {
  const assets = findBalanceSheetValue(
    bsRows,
    year,
    ["ifrs-full_Assets"],
    ["자산총계", "자산합계", "총자산"]
  );
  const liabilities = findBalanceSheetValue(
    bsRows,
    year,
    ["ifrs-full_Liabilities"],
    ["부채총계", "부채합계", "총부채"]
  );
  const equity = findBalanceSheetValue(
    bsRows,
    year,
    ["ifrs-full_Equity"],
    ["자본총계", "자본합계", "총자본"]
  );
  const liabilitiesAndEquity = findBalanceSheetValue(
    bsRows,
    year,
    ["ifrs-full_EquityAndLiabilities"],
    ["부채와자본총계", "자본과부채총계", "부채및자본총계", "자본및부채총계"]
  );

  if (assets !== null && liabilities !== null && equity !== null) {
    const diff = assets - (liabilities + equity);
    // Allow 1-unit filing rounding (10원 기본, 천원 단위 공시 시 1,000원, 백만원 단위 시 1,000,000원)
    const tol = getBsFilingRoundingTolerance([assets, liabilities, equity]);
    const status = Math.abs(diff) <= tol ? "VALID" : "MISMATCH";
    return {
      status,
      label: status === "VALID" ? "일치" : "차이 발생",
      assets,
      liabilities,
      equity,
      liabilitiesAndEquity: liabilitiesAndEquity ?? liabilities + equity,
      diff,
    };
  }

  if (assets !== null && liabilitiesAndEquity !== null) {
    const diff = assets - liabilitiesAndEquity;
    const tol = getBsFilingRoundingTolerance([assets, liabilitiesAndEquity]);
    const status = Math.abs(diff) <= tol ? "VALID" : "MISMATCH";
    return {
      status,
      label: status === "VALID" ? "일치" : "차이 발생",
      assets,
      liabilities,
      equity,
      liabilitiesAndEquity,
      diff,
    };
  }

  return {
    status: "UNKNOWN",
    label: "확인불가",
    assets,
    liabilities,
    equity,
    liabilitiesAndEquity,
    diff: null,
  };
}

export function normalizeFinancials(params: {
  corp: CorpItem;
  fsMode: FsMode;
  latestYear: number;
  reports: FetchedReport[];
}): FinancialsResult {
  const { corp, fsMode, latestYear, reports } = params;
  const startYear = latestYear - 9;
  const requestedYears = Array.from({ length: 10 }, (_, idx) => startYear + idx);

  // Sort reports descending so most recent report comes first (latest-report-wins)
  const sortedReports = [...reports].sort((a, b) => b.reportYear - a.reportYear);
  const reportSlices = sortedReports.map((report) => ({
    reportYear: report.reportYear,
    fsDiv: report.fsDiv,
    slices: extractYearSlicesFromReport(report),
  }));

  const bsRawByYear = new Map<number, ExtractedRowEntry[]>();
  const isRawByYear = new Map<number, ExtractedRowEntry[]>();
  const cfRawByYear = new Map<number, ExtractedRowEntry[]>();

  const yearFsDivAll: Record<number, FsDiv | null> = {};
  const incomeStatementSourceAll: Record<number, IncomeStatementSource | null> =
    {};

  for (const year of requestedYears) {
    let bsFsDiv: FsDiv | null = null;
    let isFsDiv: FsDiv | null = null;
    let cfFsDiv: FsDiv | null = null;
    let isSrc: IncomeStatementSource | null = null;

    for (const rep of reportSlices) {
      const slice = rep.slices.get(year);
      if (!slice) {
        continue;
      }

      if (!bsRawByYear.has(year) && slice.bs.length > 0) {
        bsRawByYear.set(year, slice.bs);
        bsFsDiv = rep.fsDiv;
      }
      if (!isRawByYear.has(year) && slice.is.length > 0) {
        isRawByYear.set(year, slice.is);
        isFsDiv = rep.fsDiv;
        isSrc = slice.isSource;
      }
      if (!cfRawByYear.has(year) && slice.cf.length > 0) {
        cfRawByYear.set(year, slice.cf);
        cfFsDiv = rep.fsDiv;
      }
    }

    yearFsDivAll[year] = bsFsDiv ?? isFsDiv ?? cfFsDiv;
    incomeStatementSourceAll[year] = isSrc;
  }

  const activeYears = requestedYears.filter(
    (y) =>
      (bsRawByYear.get(y)?.length ?? 0) > 0 ||
      (isRawByYear.get(y)?.length ?? 0) > 0 ||
      (cfRawByYear.get(y)?.length ?? 0) > 0
  );

  const warnings: string[] = [];
  if (activeYears.length < 10) {
    warnings.push(
      `요청 범위(${startYear}~${latestYear}) 중 공시된 사업보고서 재무제표가 존재하는 ${activeYears.length}개년 데이터만 표시됩니다.`
    );
  }

  const bsStatement = buildStatement("BS", activeYears, bsRawByYear);
  const isStatement = buildStatement("IS", activeYears, isRawByYear);
  const cfStatement = buildStatement("CF", activeYears, cfRawByYear);

  const yearFsDiv: Record<number, FsDiv | null> = {};
  const incomeStatementSource: Record<number, IncomeStatementSource | null> = {};
  const validation: Record<number, BalanceSheetValidation> = {};

  const seenFsDivs = new Set<FsDiv>();
  let cisCount = 0;

  for (const year of activeYears) {
    const fsDiv = yearFsDivAll[year] ?? null;
    yearFsDiv[year] = fsDiv;
    if (fsDiv) {
      seenFsDivs.add(fsDiv);
    }

    const src = incomeStatementSourceAll[year] ?? null;
    incomeStatementSource[year] = src;
    if (src === "CIS") {
      cisCount++;
    }

    validation[year] = validateBalanceSheetYear(bsStatement.rows, year);
  }

  if (cisCount > 0) {
    warnings.push(
      `별도 손익계산서(IS)가 공시되지 않은 ${cisCount}개 연도는 포괄손익계산서(CIS)를 손익계산서로 통합 매핑했습니다.`
    );
  }

  let effectiveFsSummary: "연결" | "별도" | "혼합" = "혼합";
  if (seenFsDivs.size === 1) {
    effectiveFsSummary = seenFsDivs.has("CFS") ? "연결" : "별도";
  }

  return {
    corp,
    fsMode,
    effectiveFsSummary,
    latestYear,
    years: activeYears,
    requestedYearRange: {
      start: startYear,
      end: latestYear,
    },
    yearFsDiv,
    incomeStatementSource,
    validation,
    statements: {
      BS: bsStatement,
      IS: isStatement,
      CF: cfStatement,
    },
    warnings,
  };
}
