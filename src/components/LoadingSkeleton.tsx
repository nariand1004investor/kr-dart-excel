export default function LoadingSkeleton() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="rounded-2xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2.5">
              <div className="h-6 w-36 rounded-md bg-gray-200" />
              <div className="h-5 w-16 rounded-md bg-gray-100" />
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="h-5 w-24 rounded-full bg-gray-100" />
              <div className="h-5 w-32 rounded-full bg-gray-100" />
              <div className="h-5 w-28 rounded-full bg-gray-100" />
            </div>
          </div>
          <div className="h-10 w-40 rounded-xl bg-blue-100" />
        </div>
        <p className="mt-4 text-xs text-gray-500">
          OpenDART에서 최근 10개년 사업보고서를 병렬 수집하고 있습니다...
        </p>
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white p-4">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex gap-2">
            <div className="h-8 w-24 rounded-lg bg-gray-200" />
            <div className="h-8 w-24 rounded-lg bg-gray-100" />
            <div className="h-8 w-24 rounded-lg bg-gray-100" />
          </div>
          <div className="h-8 w-44 rounded-lg bg-gray-100" />
        </div>

        <div className="space-y-2.5">
          <div className="h-9 w-full rounded-lg bg-gray-100" />
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="grid grid-cols-6 gap-3">
              <div className="col-span-2 h-6 rounded bg-gray-100" />
              <div className="h-6 rounded bg-gray-50" />
              <div className="h-6 rounded bg-gray-50" />
              <div className="h-6 rounded bg-gray-50" />
              <div className="h-6 rounded bg-gray-50" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
