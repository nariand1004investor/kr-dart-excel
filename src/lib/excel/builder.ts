import ExcelJS from "exceljs";
import type {
  ExcelUnit,
  FinancialsResult,
  FsDiv,
  NormalizedStatement,
  StatementDiv,
  YearOrder,
} from "../dart/types";

const UNIT_LABEL_MAP: Record<ExcelUnit, string> = {
  1: "원",
  1000000: "백만원",
  100000000: "억원",
};

const HEADER_FILL: ExcelJS.FillPattern = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF1E293B" },
};

const SUMMARY_FILL: ExcelJS.FillPattern = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFF1F5F9" },
};

const HEADER_FONT: Partial<ExcelJS.Font> = {
  name: "맑은 고딕",
  size: 10,
  bold: true,
  color: { argb: "FFFFFFFF" },
};

const BODY_FONT: Partial<ExcelJS.Font> = {
  name: "맑은 고딕",
  size: 10,
  color: { argb: "FF0F172A" },
};

const SUMMARY_FONT: Partial<ExcelJS.Font> = {
  name: "맑은 고딕",
  size: 10,
  bold: true,
  color: { argb: "FF0F172A" },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFE2E8F0" } },
  left: { style: "thin", color: { argb: "FFE2E8F0" } },
  bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
  right: { style: "thin", color: { argb: "FFE2E8F0" } },
};

function measureDisplayWidth(value: unknown): number {
  if (value === null || value === undefined) {
    return 0;
  }
  const str = String(value);
  let width = 0;
  for (const ch of str) {
    // Count CJK / Hangul / full-width chars as ~2 columns
    width += /[^\x00-\xff]/.test(ch) ? 2 : 1.05;
  }
  return width;
}

const PER_SHARE_NUM_FMT = '#,##0;-#,##0;"-"';

function getNumberFormat(unit: ExcelUnit): string {
  return unit === 1 ? '#,##0;-#,##0;"-"' : '#,##0.0;-#,##0.0;"-"';
}

function convertAmount(
  val: number | null,
  unit: ExcelUnit,
  isPerShare = false
): number | null {
  if (val === null) {
    return null;
  }
  if (isPerShare || unit === 1) {
    return Object.is(val, -0) || val === 0 ? 0 : val;
  }
  const scaled = val / unit;
  // Prevent Excel / UI from displaying "-0.0" for tiny negative amounts
  if (scaled < 0 && Math.abs(scaled) < 0.05) {
    return 0;
  }
  return Object.is(scaled, -0) || scaled === 0 ? 0 : scaled;
}

function formatKstTimestamp(date: Date): string {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

export function isMixedFsData(data: FinancialsResult): boolean {
  const distinctDivs = new Set<FsDiv>();
  for (const year of data.years) {
    const fsDiv = data.yearFsDiv[year];
    if (fsDiv === "CFS" || fsDiv === "OFS") {
      distinctDivs.add(fsDiv);
    }
  }
  return distinctDivs.size > 1 || data.effectiveFsSummary === "혼합";
}

export function formatExcelYearHeader(
  year: number,
  data: FinancialsResult,
  mixed: boolean
): string {
  if (!mixed) {
    return String(year);
  }
  const fsDiv = data.yearFsDiv[year];
  if (fsDiv === "CFS") {
    return `${year}(연결)`;
  }
  if (fsDiv === "OFS") {
    return `${year}(별도)`;
  }
  return String(year);
}

export function buildExcelFilename(data: FinancialsResult): string {
  const safeName = data.corp.corp_name
    .replace(/[\\/:*?"<>|]/g, "")
    .trim();
  const stockCode = data.corp.stock_code || data.corp.corp_code;
  const startYear =
    data.years.length > 0 ? data.years[0] : data.requestedYearRange.start;
  const endYear =
    data.years.length > 0
      ? data.years[data.years.length - 1]
      : data.requestedYearRange.end;

  return `${safeName}_${stockCode}_${data.effectiveFsSummary}_${startYear}-${endYear}_재무제표.xlsx`;
}

function buildSummarySheet(
  workbook: ExcelJS.Workbook,
  data: FinancialsResult,
  orderedYears: number[],
  unit: ExcelUnit,
  mixed: boolean
): void {
  const sheet = workbook.addWorksheet("기업요약");
  const numFmt = getNumberFormat(unit);
  const unitLabel = UNIT_LABEL_MAP[unit];
  const startYear =
    data.years.length > 0 ? data.years[0] : data.requestedYearRange.start;
  const endYear =
    data.years.length > 0
      ? data.years[data.years.length - 1]
      : data.requestedYearRange.end;

  const metaHeaderRow = sheet.addRow(["항목", "내용"]);
  metaHeaderRow.height = 24;
  metaHeaderRow.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = THIN_BORDER;
  });

  const fsSummaryLabel = mixed
    ? `혼합 (연결·별도 혼합 공시 기간 포함, 요청 옵션: ${data.fsMode})`
    : `${data.effectiveFsSummary} (요청 옵션: ${data.fsMode})`;

  const metaRows: Array<[string, string]> = [
    ["기업명", data.corp.corp_name],
    ["종목코드", data.corp.stock_code || "-"],
    ["DART 고유번호", data.corp.corp_code],
    ["기준 연도 범위", `${startYear} ~ ${endYear} (${data.years.length}개년)`],
    ["재무제표 구분", fsSummaryLabel],
    ["표시 단위", unitLabel],
    ["생성 일시", formatKstTimestamp(new Date())],
  ];

  for (const [label, val] of metaRows) {
    const row = sheet.addRow([label, val]);
    row.height = 20;
    row.getCell(1).font = SUMMARY_FONT;
    row.getCell(1).fill = SUMMARY_FILL;
    row.getCell(2).font = BODY_FONT;
    row.eachCell((cell) => {
      cell.alignment = { vertical: "middle", horizontal: "left" };
      cell.border = THIN_BORDER;
    });
  }

  sheet.addRow([]);

  const tableHeader = sheet.addRow([
    "연도",
    "재무제표 구분",
    "손익계산서 기준",
    "대차평균 검증",
    `자산총계 (${unitLabel})`,
    `부채총계 (${unitLabel})`,
    `자본총계 (${unitLabel})`,
    `차이 (${unitLabel})`,
  ]);
  tableHeader.height = 26;
  tableHeader.eachCell((cell, colNumber) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = {
      vertical: "middle",
      horizontal: colNumber >= 5 ? "right" : "center",
    };
    cell.border = THIN_BORDER;
  });

  for (const year of orderedYears) {
    const fsDiv = data.yearFsDiv[year];
    const fsDivLabel =
      fsDiv === "CFS" ? "연결(CFS)" : fsDiv === "OFS" ? "별도(OFS)" : "-";
    const isSrc = data.incomeStatementSource[year] ?? "-";
    const valInfo = data.validation[year];

    const row = sheet.addRow([
      year,
      fsDivLabel,
      isSrc,
      valInfo?.label ?? "확인불가",
      convertAmount(valInfo?.assets ?? null, unit),
      convertAmount(valInfo?.liabilities ?? null, unit),
      convertAmount(valInfo?.equity ?? null, unit),
      convertAmount(valInfo?.diff ?? null, unit),
    ]);
    row.height = 20;

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = BODY_FONT;
      cell.border = THIN_BORDER;
      if (colNumber <= 4) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else {
        cell.alignment = { vertical: "middle", horizontal: "right" };
        cell.numFmt = numFmt;
      }
    });
  }

  // Auto-size columns on summary sheet
  const colWidths: number[] = new Array(8).fill(12);
  sheet.eachRow((row) => {
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const idx = colNumber - 1;
      if (idx < colWidths.length) {
        let len = measureDisplayWidth(cell.value);
        if (colNumber >= 5 && typeof cell.value === "number") {
          len = Math.max(len + 4, 16);
        }
        colWidths[idx] = Math.max(colWidths[idx], len + 3);
      }
    });
  });

  colWidths.forEach((w, idx) => {
    sheet.getColumn(idx + 1).width = Math.min(Math.max(w, 12), 42);
  });
}

function buildStatementSheet(
  workbook: ExcelJS.Workbook,
  statement: NormalizedStatement,
  orderedYears: number[],
  unit: ExcelUnit,
  data: FinancialsResult,
  mixed: boolean
): void {
  const sheet = workbook.addWorksheet(statement.name);
  const numFmt = getNumberFormat(unit);

  sheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];

  const headers = [
    "계정과목",
    ...orderedYears.map((y) => formatExcelYearHeader(y, data, mixed)),
  ];

  const headerRow = sheet.addRow(headers);
  headerRow.height = 26;
  headerRow.eachCell((cell, colNumber) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: "middle",
      horizontal: colNumber === 1 ? "left" : "right",
    };
  });

  const colMaxWidths = headers.map((h) => measureDisplayWidth(h) + 3);

  for (const item of statement.rows) {
    const accountLabel =
      item.isPerShare && !item.accountName.includes("(원)")
        ? `${item.accountName} (원)`
        : item.accountName;
    const rowNumFmt = item.isPerShare ? PER_SHARE_NUM_FMT : numFmt;

    const numericValues = orderedYears.map((y) =>
      convertAmount(item.values[y] ?? null, unit, item.isPerShare)
    );
    const rowValues: Array<string | number | null> = [
      accountLabel,
      ...numericValues,
    ];

    const row = sheet.addRow(rowValues);
    row.height = 20;

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = item.isSummary ? SUMMARY_FONT : BODY_FONT;
      if (item.isSummary) {
        cell.fill = SUMMARY_FILL;
      }
      cell.border = THIN_BORDER;

      if (colNumber === 1) {
        cell.alignment = { vertical: "middle", horizontal: "left" };
      } else {
        cell.alignment = { vertical: "middle", horizontal: "right" };
        cell.numFmt = rowNumFmt;
      }

      const idx = colNumber - 1;
      let widthEstimate = measureDisplayWidth(cell.value);
      if (colNumber >= 2 && typeof cell.value === "number") {
        const useIntFormat = item.isPerShare || unit === 1;
        const formattedLen = cell.value.toLocaleString("en-US", {
          maximumFractionDigits: useIntFormat ? 0 : 1,
          minimumFractionDigits: useIntFormat ? 0 : 1,
        }).length;
        widthEstimate = formattedLen + 1;
      }
      colMaxWidths[idx] = Math.max(colMaxWidths[idx], widthEstimate + 3);
    });
  }

  colMaxWidths.forEach((w, idx) => {
    const minWidth = idx === 0 ? 30 : 14;
    const maxWidth = idx === 0 ? 56 : 24;
    sheet.getColumn(idx + 1).width = Math.min(Math.max(w, minWidth), maxWidth);
  });
}

export async function buildFinancialsWorkbook(
  data: FinancialsResult,
  options: { unit: ExcelUnit; order: YearOrder }
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "KR Company Financials Downloader";
  workbook.created = new Date();

  const mixed = isMixedFsData(data);
  const orderedYears =
    options.order === "desc" ? [...data.years].reverse() : [...data.years];

  buildSummarySheet(workbook, data, orderedYears, options.unit, mixed);

  const statementOrder: StatementDiv[] = ["BS", "IS", "CF"];
  for (const div of statementOrder) {
    buildStatementSheet(
      workbook,
      data.statements[div],
      orderedYears,
      options.unit,
      data,
      mixed
    );
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
