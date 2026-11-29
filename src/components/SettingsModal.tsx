"use client";

import { useEffect } from "react";
import type { ExcelUnit, YearOrder } from "@/lib/dart/types";

interface SettingsModalProps {
  open: boolean;
  unit: ExcelUnit;
  order: YearOrder;
  onChangeUnit: (unit: ExcelUnit) => void;
  onChangeOrder: (order: YearOrder) => void;
  onClose: () => void;
}

const UNIT_OPTIONS: Array<{
  value: ExcelUnit;
  label: string;
  desc: string;
}> = [
  { value: 100000000, label: "억원 (기본)", desc: "소수 첫째 자리까지 표시" },
  { value: 1000000, label: "백만원", desc: "소수 첫째 자리까지 표시" },
  { value: 1, label: "원", desc: "원 단위 정수 표시" },
];

const ORDER_OPTIONS: Array<{
  value: YearOrder;
  label: string;
  desc: string;
}> = [
  { value: "asc", label: "과거 → 최신 (기본)", desc: "예: 2016 → 2025" },
  { value: "desc", label: "최신 → 과거", desc: "예: 2025 → 2016" },
];

export default function SettingsModal({
  open,
  unit,
  order,
  onChangeUnit,
  onChangeOrder,
  onClose,
}: SettingsModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 px-4 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-100 pb-3.5">
          <div>
            <h2
              id="settings-modal-title"
              className="text-base font-bold text-gray-900"
            >
              환경설정 (조회 옵션)
            </h2>
            <p className="mt-0.5 text-xs text-gray-500">
              웹 미리보기와 엑셀 다운로드에 즉시 적용됩니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 cursor-pointer"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <div className="mt-5 space-y-5">
          <div>
            <label className="block text-xs font-semibold text-gray-700">
              금액 단위
            </label>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {UNIT_OPTIONS.map((opt) => {
                const active = unit === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChangeUnit(opt.value)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                      active
                        ? "border-blue-600 bg-blue-50/70 text-blue-700 ring-1 ring-blue-600"
                        : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
                    }`}
                  >
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="mt-0.5 text-[11px] text-gray-500">
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700">
              연도 정렬 순서
            </label>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {ORDER_OPTIONS.map((opt) => {
                const active = order === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChangeOrder(opt.value)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                      active
                        ? "border-blue-600 bg-blue-50/70 text-blue-700 ring-1 ring-blue-600"
                        : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
                    }`}
                  >
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="mt-0.5 text-[11px] text-gray-500">
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-between border-t border-gray-100 pt-4">
          <span className="text-[11px] text-gray-400">
            API 재요청 없이 즉시 반영됩니다.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 cursor-pointer"
          >
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
