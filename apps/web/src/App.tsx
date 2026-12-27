import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { Layout } from './components/layout/Layout';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { useAuthStore } from './store/authStore';

const Home = lazy(() => import('./pages/Home'));
const Stadium = lazy(() => import('./pages/Stadium'));
const Arena = lazy(() => import('./pages/Arena'));
const AiDesk = lazy(() => import('./pages/AiDesk'));
const FanZone = lazy(() => import('./pages/FanZone'));
const Profile = lazy(() => import('./pages/Profile'));
const Rooms = lazy(() => import('./pages/Rooms'));
const Auth = lazy(() => import('./pages/Auth'));
const AdminOps = lazy(() => import('./pages/AdminOps'));
const queryClient = new QueryClient();

function SessionBootstrap() {
  const hydrate = useAuthStore((s) => s.hydrate);
  useEffect(() => {
    void hydrate();
  }, [hydrate]);
  return null;
}

export function App() {
  return <QueryClientProvider client={queryClient}><MotionConfig reducedMotion="user"><BrowserRouter>
    <SessionBootstrap />
    <Routes><Route element={<Layout />}>
      <Route path="/" element={<Suspense fallback={<div className="container loading">Loading Match Hub…</div>}><Home /></Suspense>} />
      <Route path="/match/:matchId" element={<Suspense fallback={<div className="container loading">Loading stadium…</div>}><Stadium /></Suspense>} />
      <Route path="/arena" element={<Suspense fallback={<div className="loading">Loading arena…</div>}><Arena /></Suspense>} />
      <Route path="/ai" element={<Suspense fallback={<div className="loading">Loading AI Desk…</div>}><AiDesk /></Suspense>} />
      <Route path="/fan-zone" element={<Suspense fallback={<div className="loading">Loading Fan Zone…</div>}><FanZone /></Suspense>} />
      <Route element={<ProtectedRoute />}>
        <Route path="/profile" element={<Suspense fallback={<div className="loading">Loading profile…</div>}><Profile /></Suspense>} />
      </Route>
      <Route element={<ProtectedRoute requiredRole="admin" />}>
        <Route path="/admin" element={<Suspense fallback={<div className="loading">Loading admin console…</div>}><AdminOps /></Suspense>} />
      </Route>
      <Route path="/rooms" element={<Suspense fallback={<div className="loading">Loading rooms…</div>}><Rooms /></Suspense>} />
      <Route path="/rooms/:roomId" element={<Suspense fallback={<div className="loading">Loading room…</div>}><Rooms /></Suspense>} />
      <Route path="/login" element={<Suspense fallback={<div className="loading">Loading form…</div>}><Auth /></Suspense>} />
      <Route path="/signup" element={<Suspense fallback={<div className="loading">Loading form…</div>}><Auth signup /></Suspense>} />
      <Route path="*" element={<div className="container page"><h1>Page not found</h1><Link to="/">Return to Match Hub</Link></div>} />
    </Route></Routes>
  </BrowserRouter></MotionConfig></QueryClientProvider>;
}
