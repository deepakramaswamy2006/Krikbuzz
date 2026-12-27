import { apiUrl } from '../../lib/endpoints';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Link, Outlet, useLocation, useNavigate } from 'react-router';
import { Menu, X, ChevronDown, ArrowUpRight, Zap } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ReactLenis } from 'lenis/react';
import { useQuery } from '@tanstack/react-query';
import { healthResponseSchema } from '@krikbuzz/shared';
import { Avatar, Toast } from '../ui/primitives';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';

const links = [
  ['/', 'Match Hub'], ['/match/demo', 'Live Stadium'], ['/arena', 'Fan Arena'],
  ['/ai', 'AI Desk'], ['/fan-zone', 'Fan Zone'],
];
export function Brand() {
  return <Link to="/" className="brand" aria-label="Krikbuzz Live home">
    <span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 36 36" fill="none">
      <path d="M9 12h18M11 15v12m7-12v12m7-12v12M11 8l6 2m2-2 6 2" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
    </svg></span><span className="brand-word">KRIKBUZZ<span>LIVE</span><small>THE CRICKET FAN ARENA</small></span>
  </Link>;
}
function Navigation() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const authUser = useAuthStore(s => s.user);
  const clearSession = useAuthStore(s => s.clearSession);
  const demoName = useDemoStore(s => s.name);
  const notify = useDemoStore(s => s.notify);
  const displayName = authUser ? authUser.name : demoName;
  const subLabel = authUser
    ? authUser.role === 'admin'
      ? 'Admin account'
      : 'Fan account'
    : 'Guest session';
  const initials = displayName === 'Guest Fan' ? 'GF' : displayName.slice(0, 2).toUpperCase();

  function handleLogout() {
    clearSession();
    setOpen(false);
    notify('Signed out.');
    navigate('/login');
  }

  useEffect(() => { setOpen(false); }, [location.pathname]);
  return <header className="site-header"><div className="nav-inner">
    <Brand />
    <nav className="desktop-nav" aria-label="Main navigation">
      {links.map(([url, label]) => <NavLink key={url} to={url} end={url === '/'}>{label}</NavLink>)}
    </nav>
    <div className="nav-actions">
      <details className="profile-menu"><summary><Avatar initials={initials} /><span>{displayName}<small>{subLabel}</small></span><ChevronDown size={15} /></summary>
        <div className="dropdown" onClick={e => { const details = e.currentTarget.closest("details"); if (details) details.open = false; }}>
          {authUser ? (
            <>
              <Link to="/profile">My profile</Link>
              {authUser.role === 'admin' && <Link to="/admin">Admin ops</Link>}
              <Link to="/rooms">Rivalry rooms</Link>
              <button type="button" className="dropdown-action" onClick={handleLogout}>Sign out</button>
            </>
          ) : (
            <>
              <Link to="/login">Sign in</Link>
              <Link to="/signup">Create account</Link>
              <Link to="/rooms">Rivalry rooms</Link>
            </>
          )}
        </div>
      </details>
      <button className="menu-toggle" aria-label={open ? 'Close navigation' : 'Open navigation'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X /> : <Menu />}</button>
    </div>
  </div>
  <AnimatePresence>{open && <motion.nav className="mobile-nav" aria-label="Mobile navigation" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>
    {links.map(([url, label]) =>
      <NavLink key={url} to={url} end={url === '/'} onClick={() => setOpen(false)}>{label}</NavLink>)}
    <NavLink to="/rooms" onClick={() => setOpen(false)}>Rivalry Rooms</NavLink>
    {authUser ? (
      <>
        <NavLink to="/profile" onClick={() => setOpen(false)}>My Profile</NavLink>
        {authUser.role === 'admin' && (
          <NavLink to="/admin" onClick={() => setOpen(false)}>Admin Ops</NavLink>
        )}
        <button type="button" className="mobile-nav-action" onClick={handleLogout}>Sign out</button>
      </>
    ) : (
      <>
        <NavLink to="/login" onClick={() => setOpen(false)}>Sign in</NavLink>
        <NavLink to="/signup" onClick={() => setOpen(false)}>Create account</NavLink>
      </>
    )}
  </motion.nav>}</AnimatePresence></header>;
}
function Footer() {
  const health = useQuery({ queryKey: ['health'], queryFn: async () => {
    const response = await fetch(apiUrl('/api/health'));
    if (!response.ok) throw new Error('API unavailable');
    return healthResponseSchema.parse(await response.json());
  }, retry: false, staleTime: 60000 });
  return <footer className="site-footer"><div className="container footer-inner"><div><Brand /><p>Don’t just watch the game. Play every ball.</p></div>
    <div className="footer-links"><Link to="/arena">Fan Arena</Link><Link to="/rooms">Rivalry Rooms</Link><Link to="/ai">AI Desk <ArrowUpRight size={13} /></Link><a href="/images/credits.txt">Photo credits</a></div>
    <div className="footer-note"><span className="tiny-dot" /> UI prototype · Local demo data<br /><small>API {health.isSuccess ? 'connected' : health.isPending ? 'connecting' : 'offline'}</small></div>
  </div></footer>;
}
function ScrollWrapper({ reduced, children }: { reduced: boolean; children: ReactNode }) {
  return reduced ? <>{children}</> : <ReactLenis root options={{ smoothWheel: true, anchors: true, autoRaf: true }}>{children}</ReactLenis>;
}
export function Layout() {
  const location = useLocation();
  const reduced = Boolean(useReducedMotion());
  useEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);
  return <ScrollWrapper reduced={reduced}>
    <a href="#main-content" className="skip-link">Skip to content</a>
    <Navigation /><main id="main-content"><Outlet /></main><Footer /><Toast />
  </ScrollWrapper>;
}
export function DemoLabel({ ai = false }: { ai?: boolean }) {
  return <span className="demo-label"><Zap size={13} /> {ai ? 'AI UI demonstration' : 'Local UI demonstration'}</span>;
}
