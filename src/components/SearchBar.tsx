"use client";

import { useEffect, useRef, useState } from "react";
import type { CorpItem } from "@/lib/dart/types";

interface SearchBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  selectedCorp: CorpItem | null;
  isLoading: boolean;
  onSelectCorp: (corp: CorpItem) => void;
  onSubmitAction: (query: string) => Promise<void>;
}

export default function SearchBar({
  query,
  onQueryChange,
  selectedCorp,
  isLoading,
  onSelectCorp,
  onSubmitAction,
}: SearchBarProps) {
  const [suggestions, setSuggestions] = useState<CorpItem[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const suppressFetchRef = useRef(false);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // 200ms debounced autocomplete fetch
  useEffect(() => {
    if (suppressFetchRef.current) {
      suppressFetchRef.current = false;
      return;
    }

    const trimmed = query.trim();
    if (!trimmed) {
      setSuggestions([]);
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }

    // If input matches currently selected corp label, keep dropdown closed
    if (
      selectedCorp &&
      (trimmed === `${selectedCorp.corp_name} (${selectedCorp.stock_code})` ||
        trimmed === selectedCorp.corp_name ||
        trimmed === selectedCorp.stock_code)
    ) {
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          setSuggestions([]);
          return;
        }
        const rawText = await res.text();
        if (!rawText.trim()) {
          setSuggestions([]);
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          setSuggestions([]);
          return;
        }
        const items =
          typeof parsed === "object" &&
          parsed !== null &&
          Array.isArray((parsed as { items?: CorpItem[] }).items)
            ? (parsed as { items: CorpItem[] }).items
            : [];
        setSuggestions(items);
        setIsOpen(true);
        setActiveIndex(items.length > 0 ? 0 : -1);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setSuggestions([]);
        }
      } finally {
        setIsSearching(false);
      }
    }, 200);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, selectedCorp]);

  const handlePickCorp = (corp: CorpItem) => {
    suppressFetchRef.current = true;
    setIsOpen(false);
    setActiveIndex(-1);
    onSelectCorp(corp);
  };

  const handleKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) {
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen && suggestions.length > 0) {
        setIsOpen(true);
        setActiveIndex(0);
      } else if (suggestions.length > 0) {
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
      }
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (isOpen && suggestions.length > 0) {
        setActiveIndex(
          (prev) => (prev - 1 + suggestions.length) % suggestions.length
        );
      }
      return;
    }

    if (e.key === "Escape") {
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (isOpen && activeIndex >= 0 && suggestions[activeIndex]) {
        handlePickCorp(suggestions[activeIndex]);
      } else {
        setIsOpen(false);
        await onSubmitAction(query);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsOpen(false);
    await onSubmitAction(query);
  };

  return (
    <div ref={containerRef} className="relative w-full max-w-2xl">
      <form
        onSubmit={handleSubmit}
        className="flex items-stretch overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm transition-all focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100"
      >
        <input
          type="text"
          value={query}
          onChange={(e) => {
            onQueryChange(e.target.value);
          }}
          onFocus={() => {
            if (suggestions.length > 0 && !selectedCorp) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder="종목코드 또는 기업명 입력 (예: 삼성전자, 005930, NAVER)"
          aria-label="상장사명 또는 종목코드 검색"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          className="min-w-0 flex-1 bg-transparent px-4 py-3.5 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none sm:px-5 sm:text-base"
        />
        <button
          type="submit"
          disabled={isLoading || !query.trim()}
          className="shrink-0 cursor-pointer whitespace-nowrap bg-blue-600 px-4 py-3.5 text-xs font-bold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400 sm:px-6 sm:text-sm"
        >
          {isLoading ? (
            <span className="inline-flex items-center gap-1.5">
              <svg
                className="h-4 w-4 animate-spin"
                viewBox="0 0 24 24"
                fill="none"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                />
              </svg>
              조회 중...
            </span>
          ) : (
            "분석 및 엑셀 다운로드"
          )}
        </button>
      </form>

      {isOpen && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full z-30 mt-2 max-h-80 overflow-y-auto rounded-xl border border-gray-200 bg-white shadow-lg"
        >
          {isSearching && suggestions.length === 0 ? (
            <div className="px-4 py-3 text-xs text-gray-500">
              상장사 검색 중...
            </div>
          ) : suggestions.length === 0 ? (
            <div className="px-4 py-3 text-xs text-gray-500">
              일치하는 상장기업이 없습니다.
            </div>
          ) : (
            <ul className="divide-y divide-gray-100 py-1">
              {suggestions.map((corp, index) => {
                const isActive = index === activeIndex;
                return (
                  <li key={corp.corp_code}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => handlePickCorp(corp)}
                      className={`flex w-full cursor-pointer items-center justify-between px-4 py-2.5 text-left text-sm transition-colors ${
                        isActive
                          ? "bg-blue-50 text-blue-900"
                          : "bg-white text-gray-800 hover:bg-gray-50"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="font-semibold">{corp.corp_name}</span>
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs font-medium text-gray-600">
                          {corp.stock_code}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-gray-400">
                        DART {corp.corp_code}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
