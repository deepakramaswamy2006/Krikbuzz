import { Link, Navigate, Outlet, useLocation } from 'react-router';
import type { UserRole } from '@krikbuzz/shared';
import { ShieldAlert } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';

export function ProtectedRoute({ requiredRole }: { requiredRole?: UserRole }) {
  const location = useLocation();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isHydrating = useAuthStore((s) => s.isHydrating);

  if (isHydrating) {
    return (
      <div className="container page loading" role="status" aria-live="polite">
        Verifying your session…
      </div>
    );
  }

  if (!token || !user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  if (requiredRole && user.role !== requiredRole) {
    return (
      <div className="container page">
        <section className="panel" role="alert">
          <div className="panel-title">
            <span className="icon-box wicket">
              <ShieldAlert size={20} />
            </span>
            <div>
              <p className="eyebrow">ACCESS RESTRICTED</p>
              <h1>Administrator access required</h1>
            </div>
          </div>
          <p className="muted">
            Your signed-in account has the <b>{user.role}</b> role. Match simulation controls
            are restricted to administrators and enforced on the backend API.
          </p>
          <Link className="text-link" to="/">
            Return to Match Hub
          </Link>
        </section>
      </div>
    );
  }

  return <Outlet />;
}
