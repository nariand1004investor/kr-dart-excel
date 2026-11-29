import { NextRequest, NextResponse } from "next/server";
import { getCachedFinancials } from "@/lib/dart/cached-financials";
import { DartApiError, getApiKey } from "@/lib/dart/client";
import type { FsMode } from "@/lib/dart/types";

export const maxDuration = 60;
export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";

const VALID_FS_MODES = new Set<FsMode>(["AUTO", "CFS", "OFS"]);

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const corpCode = (searchParams.get("corpCode") ?? "").trim();
    const fsModeRaw = (searchParams.get("fsMode") ?? "AUTO")
      .trim()
      .toUpperCase();

    if (!/^\d{8}$/.test(corpCode)) {
      return NextResponse.json(
        { error: "고유번호(corpCode)는 8자리 숫자여야 합니다." },
        { status: 400 }
      );
    }

    if (!VALID_FS_MODES.has(fsModeRaw as FsMode)) {
      return NextResponse.json(
        { error: "재무제표 구분(fsMode)은 AUTO, CFS, OFS 중 하나여야 합니다." },
        { status: 400 }
      );
    }

    getApiKey();

    const result = await getCachedFinancials(corpCode, fsModeRaw as FsMode);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof DartApiError) {
      return NextResponse.json(
        { error: error.userMessage, code: error.code },
        { status: error.statusCode }
      );
    }

    const message =
      error instanceof Error
        ? error.message
        : "재무제표 조회 중 알 수 없는 오류가 발생했습니다.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
