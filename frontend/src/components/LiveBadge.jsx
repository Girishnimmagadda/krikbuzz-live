export default function LiveBadge({ status = 'live', label }) {
  const isLive = status === 'live';
  const text =
    label ||
    (status === 'live'
      ? 'LIVE'
      : status === 'innings_break'
      ? 'BREAK'
      : status === 'completed'
      ? 'FINAL'
      : 'UPCOMING');

  if (isLive) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-pitch-500/40 bg-pitch-500/15 px-2.5 py-0.5 text-[11px] font-bold tracking-wider text-pitch-400">
        <span className="h-2 w-2 rounded-full bg-pitch-400 animate-live" aria-hidden="true" />
        {text}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-navy-600 bg-navy-800 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-slate-300">
      {text}
    </span>
  );
}
