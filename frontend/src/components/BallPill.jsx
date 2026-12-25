export function getBallShortLabel(ball) {
  if (ball.isWicket || ball.eventType === 'wicket') return 'W';
  if (ball.eventType === 'wide') return ball.extraRuns > 1 ? `${ball.extraRuns}WD` : 'WD';
  if (ball.eventType === 'no_ball') {
    return ball.runsOffBat > 0 ? `NB+${ball.runsOffBat}` : 'NB';
  }
  if (ball.eventType === 'bye') return `${ball.extraRuns}B`;
  if (ball.eventType === 'leg_bye') return `${ball.extraRuns}LB`;
  return String(ball.runsOffBat ?? ball.totalRuns ?? 0);
}

export function getBallStyleClasses(ball) {
  if (ball.isWicket || ball.eventType === 'wicket') {
    return 'bg-red-500/20 text-red-300 border-red-500/50';
  }
  if (ball.runsOffBat === 6) {
    return 'bg-pitch-500 text-navy-950 border-pitch-400 font-extrabold';
  }
  if (ball.runsOffBat === 4) {
    return 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50';
  }
  if (ball.eventType === 'wide' || ball.eventType === 'no_ball') {
    return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
  }
  if (ball.eventType === 'bye' || ball.eventType === 'leg_bye') {
    return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
  }
  if (ball.totalRuns === 0) {
    return 'bg-navy-800 text-slate-400 border-navy-600';
  }
  return 'bg-navy-700 text-slate-100 border-navy-500';
}

export default function BallPill({ ball, size = 'md' }) {
  const label = getBallShortLabel(ball);
  const colorClasses = getBallStyleClasses(ball);
  const sizeClasses =
    size === 'sm' ? 'min-w-[28px] h-7 px-1.5 text-[11px]' : 'min-w-[36px] h-9 px-2 text-xs';

  return (
    <span
      title={`#${ball.seq} · Over ${ball.overNo}.${ball.ballInOver} · ${ball.description}`}
      className={`inline-flex items-center justify-center rounded-full border font-bold tabular-nums shrink-0 ${sizeClasses} ${colorClasses}`}
    >
      {label}
    </span>
  );
}
