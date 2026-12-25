import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ScoreboardSkeleton } from './Skeleton';

export default function ProtectedRoute({ children, requireAdmin = false }) {
  const { isAuthenticated, isAdmin, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-6">
        <ScoreboardSkeleton />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (requireAdmin && !isAdmin) {
    return (
      <div className="card p-8 text-center max-w-md mx-auto mt-8 space-y-2">
        <h2 className="font-display text-xl font-bold text-white">Admin Access Required</h2>
        <p className="text-sm text-slate-400">
          Your account has the fan role. This page is enforced server-side for admins only.
        </p>
      </div>
    );
  }

  return children;
}
