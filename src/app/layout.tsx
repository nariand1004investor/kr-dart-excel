import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "OpenDART 10-Year Analyzer | 국내 상장기업 10년 재무제표 엑셀 변환",
  description:
    "최근 공시 사업보고서 기준 과거 10개년도 재무상태표·손익계산서·현금흐름표를 OpenDART에서 추출하여 엑셀로 내려받습니다.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body className="min-h-screen bg-white text-gray-900 antialiased">
        {children}
      </body>
    </html>
  );
}
