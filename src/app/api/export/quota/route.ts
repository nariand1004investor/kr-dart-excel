import { NextRequest, NextResponse } from "next/server";
import { getDownloadQuota } from "@/lib/rate-limit/download-quota";

export const preferredRegion = "icn1";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const quota = await getDownloadQuota(request);
    return NextResponse.json(
      {
        limit: quota.limit,
        used: Math.min(quota.used, quota.limit),
        remaining: quota.remaining,
        resetAt: quota.resetAt,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-RateLimit-Limit": String(quota.limit),
          "X-RateLimit-Remaining": String(quota.remaining),
          "X-RateLimit-Reset": String(quota.resetEpochSeconds),
        },
      }
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "다운로드 한도 조회 중 알 수 없는 오류가 발생했습니다.";
    return NextResponse.json(
      { error: message },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
