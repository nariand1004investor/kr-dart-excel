import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import AdmZip from "adm-zip";
import { XMLParser } from "fast-xml-parser";

interface RawCorpCodeItem {
  corp_code?: string;
  corp_name?: string;
  stock_code?: string;
  modify_date?: string;
}

interface ListedCorp {
  corp_code: string;
  corp_name: string;
  stock_code: string;
}

function loadEnvKey(): string {
  dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
  const apiKey = process.env.DART_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      ".env.local 또는 환경 변수에 DART_API_KEY가 설정되어 있지 않습니다."
    );
  }
  return apiKey;
}

async function main() {
  const apiKey = loadEnvKey();
  const url = `https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=${encodeURIComponent(apiKey)}`;

  console.log("OpenDART corpCode.xml 다운로드 중...");
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    throw new Error(
      `corpCode.xml 다운로드 실패: HTTP ${response.status} ${response.statusText}`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  // Verify ZIP signature ('PK')
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    const textPreview = buffer.toString("utf8").slice(0, 500);
    throw new Error(
      `OpenDART 응답이 ZIP 파일이 아닙니다. 응답 내용: ${textPreview}`
    );
  }

  const zip = new AdmZip(buffer);
  const xmlEntry = zip
    .getEntries()
    .find((entry) => entry.entryName.toUpperCase().endsWith("CORPCODE.XML"));

  if (!xmlEntry) {
    throw new Error("ZIP 아카이브 내부에서 CORPCODE.xml을 찾을 수 없습니다.");
  }

  const xmlText = xmlEntry.getData().toString("utf8");
  const parser = new XMLParser({
    parseTagValue: false,
    trimValues: true,
  });

  const parsed = parser.parse(xmlText) as {
    result?: {
      status?: string;
      message?: string;
      list?: RawCorpCodeItem | RawCorpCodeItem[];
    };
  };

  if (parsed.result?.status && parsed.result.status !== "000") {
    throw new Error(
      `OpenDART 오류 (${parsed.result.status}): ${parsed.result.message ?? "알 수 없는 오류"}`
    );
  }

  const rawList = parsed.result?.list;
  const items: RawCorpCodeItem[] = Array.isArray(rawList)
    ? rawList
    : rawList
      ? [rawList]
      : [];

  const deduped = new Map<string, ListedCorp>();

  for (const item of items) {
    const stockCode = typeof item.stock_code === "string" ? item.stock_code.trim() : "";
    const corpCode = typeof item.corp_code === "string" ? item.corp_code.trim() : "";
    const corpName = typeof item.corp_name === "string" ? item.corp_name.trim() : "";

    if (!/^\d{6}$/.test(stockCode)) {
      continue;
    }
    if (!/^\d{8}$/.test(corpCode) || !corpName) {
      continue;
    }

    if (!deduped.has(corpCode)) {
      deduped.set(corpCode, {
        corp_code: corpCode,
        corp_name: corpName,
        stock_code: stockCode,
      });
    }
  }

  const listedCorps = Array.from(deduped.values()).sort((a, b) =>
    a.stock_code.localeCompare(b.stock_code)
  );

  const dataDir = path.resolve(process.cwd(), "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const outPath = path.join(dataDir, "listed_corps.json");
  const jsonContent = JSON.stringify(listedCorps);
  fs.writeFileSync(outPath, jsonContent, "utf8");

  const sizeKb = (Buffer.byteLength(jsonContent, "utf8") / 1024).toFixed(1);
  console.log(
    `동기화 완료: 상장기업 ${listedCorps.length}건 저장 (${outPath}, ${sizeKb} KB)`
  );
}

main().catch((err) => {
  console.error("상장사 고유번호 동기화 실패:", err);
  process.exit(1);
});
