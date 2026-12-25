import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';

export function ErrorState({ title = 'Unable to load data', message, onRetry }) {
  return (
    <div
      role="alert"
      className="card border-red-500/30 bg-red-950/20 p-6 text-center space-y-3"
    >
      <AlertTriangle className="mx-auto h-8 w-8 text-red-400" aria-hidden="true" />
      <h2 className="font-display text-lg font-semibold text-white">{title}</h2>
      {message && <p className="text-sm text-slate-300 max-w-md mx-auto">{message}</p>}
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn-secondary mt-2">
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Try Again
        </button>
      )}
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, message, badge, action }) {
  return (
    <div className="card p-8 text-center space-y-3 animate-fadeIn">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-navy-800 border border-navy-700">
        <Icon className="h-6 w-6 text-pitch-400" aria-hidden="true" />
      </div>
      {badge && (
        <span className="inline-block rounded-full border border-pitch-500/30 bg-pitch-500/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-pitch-400">
          {badge}
        </span>
      )}
      <h2 className="font-display text-lg font-semibold text-white">{title}</h2>
      {message && <p className="text-sm text-slate-400 max-w-md mx-auto">{message}</p>}
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}
