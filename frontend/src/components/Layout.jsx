import { NavLink, Outlet, Link } from 'react-router-dom';
import {
  Activity,
  ListOrdered,
  Target,
  Trophy,
  MessageSquare,
  Sparkles,
  Shield,
  LogOut,
  LogIn,
  Radio,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const navItems = [
  { to: '/', label: 'Live', icon: Activity, end: true },
  { to: '/commentary', label: 'Balls', icon: ListOrdered },
  { to: '/predictions', label: 'Predict', icon: Target },
  { to: '/leaderboard', label: 'Ranks', icon: Trophy },
  { to: '/chat', label: 'Chat', icon: MessageSquare },
  { to: '/ask', label: 'AI', icon: Sparkles },
];

export default function Layout() {
  const { user, isAuthenticated, isAdmin, logout } = useAuth();

  return (
    <div className="min-h-screen bg-navy-950 text-slate-100 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-navy-800 bg-navy-950/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5 group">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-pitch-500 text-navy-950 shadow-lg shadow-pitch-500/20">
              <Radio className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <span className="font-display text-lg font-bold tracking-tight text-white">
                Krikbuzz <span className="text-pitch-400">Live</span>
              </span>
              <p className="hidden sm:block text-[10px] uppercase tracking-widest text-slate-400 leading-none">
                Real-Time Match Centre
              </p>
            </div>
          </Link>

          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1">
            {navItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive
                      ? 'bg-pitch-500/15 text-pitch-400'
                      : 'text-slate-300 hover:bg-navy-800 hover:text-white'
                  }`
                }
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </NavLink>
            ))}
            {isAdmin && (
              <NavLink
                to="/admin"
                className={({ isActive }) =>
                  `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    isActive
                      ? 'bg-pitch-500/15 text-pitch-400'
                      : 'text-slate-300 hover:bg-navy-800 hover:text-white'
                  }`
                }
              >
                <Shield className="h-4 w-4" aria-hidden="true" />
                Admin
              </NavLink>
            )}
          </nav>

          <div className="flex items-center gap-2">
            {isAuthenticated ? (
              <>
                {isAdmin && (
                  <Link
                    to="/admin"
                    className="md:hidden inline-flex items-center gap-1 rounded-lg border border-pitch-500/40 bg-pitch-500/15 px-2.5 py-1.5 text-xs font-semibold text-pitch-400"
                    aria-label="Admin console"
                  >
                    <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                )}
                <div className="hidden sm:flex flex-col items-end mr-1">
                  <span className="text-xs font-semibold text-white leading-tight">
                    {user.name}
                  </span>
                  <span className="text-[10px] uppercase tracking-wider text-pitch-400 font-semibold">
                    {user.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={logout}
                  className="btn-secondary !px-3 !py-1.5 !text-xs"
                  aria-label="Log out"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Logout</span>
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <Link to="/login" className="btn-secondary !px-3 !py-1.5 !text-xs">
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  Login
                </Link>
                <Link to="/signup" className="btn-primary !px-3 !py-1.5 !text-xs">
                  Sign Up
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-8">
        <Outlet />
      </main>

      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 inset-x-0 z-30 border-t border-navy-800 bg-navy-950/95 backdrop-blur-md md:hidden"
      >
        <div className="grid grid-cols-6">
          {navItems.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-1 py-2.5 text-[10px] font-medium transition ${
                  isActive ? 'text-pitch-400' : 'text-slate-400'
                }`
              }
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
