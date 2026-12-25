import { MapPin, Trophy, User, Radio } from 'lucide-react';
import LiveBadge from './LiveBadge';
import BallPill from './BallPill';

export default function ScoreboardCard({ match, recentBalls = [], wsStatus }) {
  const inn = match.currentInnings;
  const inn1 = match.innings?.find((i) => i.inningsNo === 1);
  const currentInningsBalls = recentBalls
    .filter((b) => !inn || b.inningsNo === inn.inningsNo)
    .slice(-8);

  return (
    <section
      aria-label={`Scoreboard for ${match.title}`}
      className="card overflow-hidden animate-fadeIn"
    >
      <div className="border-b border-navy-700/80 bg-gradient-to-r from-navy-800 via-navy-900 to-navy-900 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-xs font-medium text-pitch-400 uppercase tracking-wider">
            <span>{match.format}</span>
            <span className="text-navy-600">•</span>
            <span>Match ID: {match.id}</span>
            {match.simulatorRunning && (
              <>
                <span className="text-navy-600">•</span>
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <Radio className="h-3 w-3" aria-hidden="true" />
                  Sim Active
                </span>
              </>
            )}
          </div>
          <h2 className="font-display text-base sm:text-lg font-bold text-white">
            {match.title}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {wsStatus === 'live' && (
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              WS Live
            </span>
          )}
          <LiveBadge status={match.status} />
        </div>
      </div>

      <div className="p-5 sm:p-6 space-y-5">
        {inn1 && inn && inn.inningsNo === 2 && (
          <div className="flex items-center justify-between rounded-xl border border-navy-700/70 bg-navy-950/60 px-4 py-2 text-xs sm:text-sm">
            <span className="text-slate-400">
              1st Innings · <strong className="text-slate-200">{inn1.battingTeam}</strong>
            </span>
            <span className="font-display font-bold text-white tabular-nums">
              {inn1.runs}/{inn1.wickets}{' '}
              <span className="text-slate-400 font-normal">({inn1.overs} ov)</span>
            </span>
          </div>
        )}

        {inn ? (
          <>
            <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  {inn.battingTeam} • Innings {inn.inningsNo}
                </p>
                <div className="mt-1 flex items-baseline gap-2.5">
                  <span className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-white tabular-nums">
                    {inn.runs}/{inn.wickets}
                  </span>
                  <span className="text-base sm:text-lg font-medium text-pitch-400 tabular-nums">
                    ({inn.overs} ov)
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  vs {inn.bowlingTeam} · Overs limit: {match.oversPerInnings} · 4s: {inn.fours} · 6s:{' '}
                  {inn.sixes}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-2.5 sm:min-w-[260px]">
                <div className="rounded-xl border border-navy-700 bg-navy-950/70 px-3 py-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400">CRR</p>
                  <p className="mt-0.5 font-display text-lg font-bold text-white tabular-nums">
                    {inn.runRate}
                  </p>
                </div>
                <div className="rounded-xl border border-navy-700 bg-navy-950/70 px-3 py-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400">Extras</p>
                  <p
                    className="mt-0.5 font-display text-lg font-bold text-white tabular-nums"
                    title={`WD:${inn.wides} NB:${inn.noBalls} B:${inn.byes} LB:${inn.legByes}`}
                  >
                    {inn.extras}
                  </p>
                </div>
                <div className="rounded-xl border border-navy-700 bg-navy-950/70 px-3 py-2.5">
                  <p className="text-[10px] uppercase tracking-wider text-slate-400">Seq</p>
                  <p className="mt-0.5 font-display text-lg font-bold text-pitch-400 tabular-nums">
                    #{match.latestSeq}
                  </p>
                </div>
              </div>
            </div>

            {match.status === 'completed' && match.resultSummary ? (
              <div className="rounded-xl border border-pitch-500/40 bg-pitch-500/15 px-4 py-3 text-sm font-semibold text-pitch-300 text-center">
                {match.resultSummary}
              </div>
            ) : inn.target ? (
              <div className="rounded-xl border border-pitch-500/30 bg-pitch-500/10 px-4 py-2.5 text-sm text-pitch-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Target <strong className="text-white">{inn.target}</strong> · Need{' '}
                  <strong className="text-white">{inn.runsNeeded}</strong> runs in{' '}
                  <strong className="text-white">{inn.ballsRemaining}</strong> balls
                </span>
                {inn.requiredRunRate && (
                  <span className="font-semibold">RRR {inn.requiredRunRate}</span>
                )}
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-navy-700/80 bg-navy-950/50 p-3.5 flex items-center gap-3">
                <User className="h-4 w-4 text-pitch-400 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-sm">
                  <p className="text-xs text-slate-400">At the crease</p>
                  <p className="truncate font-medium text-white">
                    {inn.striker}* <span className="text-navy-600 mx-1">·</span> {inn.nonStriker}
                  </p>
                </div>
              </div>
              <div className="rounded-xl border border-navy-700/80 bg-navy-950/50 p-3.5 flex items-center gap-3">
                <Trophy className="h-4 w-4 text-pitch-400 shrink-0" aria-hidden="true" />
                <div className="min-w-0 text-sm">
                  <p className="text-xs text-slate-400">Current bowler</p>
                  <p className="truncate font-medium text-white">{inn.bowler}</p>
                </div>
              </div>
            </div>

            {currentInningsBalls.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Recent Deliveries
                  </p>
                  <p className="text-[11px] text-slate-500">
                    WD:{inn.wides} · NB:{inn.noBalls} · B:{inn.byes} · LB:{inn.legByes}
                  </p>
                </div>
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {currentInningsBalls.map((ball) => (
                    <BallPill key={ball.seq} ball={ball} />
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-slate-400">Innings data will appear once play starts.</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-navy-800 pt-3 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            {match.venue}
          </span>
          {match.resultSummary && match.status !== 'completed' && (
            <span className="font-medium text-pitch-400">{match.resultSummary}</span>
          )}
        </div>
      </div>
    </section>
  );
}
