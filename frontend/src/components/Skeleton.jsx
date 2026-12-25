export function ScoreboardSkeleton() {
  return (
    <div className="card p-5 sm:p-6 animate-pulse space-y-5" aria-busy="true" aria-label="Loading scoreboard">
      <div className="flex items-center justify-between">
        <div className="h-4 w-44 rounded bg-navy-700" />
        <div className="h-5 w-16 rounded-full bg-navy-700" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <div className="h-5 w-32 rounded bg-navy-700" />
          <div className="h-10 w-40 rounded bg-navy-700" />
          <div className="h-4 w-28 rounded bg-navy-800" />
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="h-16 rounded-xl bg-navy-800" />
          <div className="h-16 rounded-xl bg-navy-800" />
          <div className="h-16 rounded-xl bg-navy-800" />
        </div>
      </div>
      <div className="h-12 rounded-xl bg-navy-800" />
    </div>
  );
}
