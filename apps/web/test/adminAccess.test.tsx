// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProtectedRoute } from '../src/components/auth/ProtectedRoute';
import AdminOps from '../src/pages/AdminOps';
import { useAuthStore } from '../src/store/authStore';

describe('Phase 8.1 Frontend Admin Access Control & Operations Console', () => {
  beforeEach(() => {
    useAuthStore.setState({ token: null, user: null, isHydrating: false });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('redirects unauthenticated users to /login when accessing /admin', () => {
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route path="/login" element={<div>Login Page</div>} />
          <Route element={<ProtectedRoute requiredRole="admin" />}>
            <Route path="/admin" element={<div>Secret Admin Console</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('Login Page')).toBeTruthy();
    expect(screen.queryByText('Secret Admin Console')).toBeNull();
  });

  it('blocks non-admin fan accounts from viewing /admin controls', () => {
    useAuthStore.setState({
      token: 'fan-jwt-token',
      user: {
        id: 'u-fan-1',
        name: 'Regular Fan',
        email: 'fan@example.com',
        role: 'fan',
        xp: 0,
        level: 1,
      },
      isHydrating: false,
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route element={<ProtectedRoute requiredRole="admin" />}>
            <Route path="/admin" element={<div>Secret Admin Console</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('Administrator access required')).toBeTruthy();
    expect(screen.queryByText('Secret Admin Console')).toBeNull();
  });

  it('renders AdminOps telemetry and controls for authenticated admin users', async () => {
    useAuthStore.setState({
      token: 'admin-jwt-token',
      user: {
        id: 'u-admin-1',
        name: 'Ops Admin',
        email: 'admin@example.com',
        role: 'admin',
        xp: 0,
        level: 1,
      },
      isHydrating: false,
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          matchId: 'demo',
          title: 'Coastal Strikers vs Metro Titans',
          matchStatus: 'INNINGS_1',
          currentInnings: 1,
          runs: 48,
          wickets: 2,
          overs: '6.3',
          runRate: 7.38,
          target: null,
          simulationCycle: 1,
          lastSeq: 40,
          simulatorState: 'RUNNING',
          internalSimulatorState: 'running',
          intervalMs: 2500,
          inFlight: false,
          mongoConnected: true,
          mongoState: 'connected',
          wsSubscribers: 4,
          redisState: 'connected',
          redisPubSubState: 'active',
          instanceId: 'api-node-a',
          leadershipState: 'LEADER',
          leaseOwner: 'api-node-a',
          fencingToken: 3,
          leaseExpiresAt: new Date(Date.now() + 8000).toISOString(),
          lastLeaseRenewalAt: new Date().toISOString(),
          canSimulateLocally: true,
          lastFailureReason: null,
          leadershipHistory: [
            {
              id: 'lead-tr-1',
              from: 'STOPPED',
              to: 'LEADER',
              fencingToken: 3,
              reason: 'Acquired simulator lease (fence #3)',
              timestamp: new Date().toISOString(),
            },
          ],
          aiCircuitState: 'CLOSED',
          aiCircuitReason: null,
          aiCircuitCooldownRemainingMs: 0,
          recentEvents: [
            {
              id: 'sim-evt-1',
              type: 'start',
              matchId: 'demo',
              seq: null,
              detail: 'Simulation started (2500ms interval)',
              timestamp: new Date().toISOString(),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/admin']}>
          <Routes>
            <Route element={<ProtectedRoute requiredRole="admin" />}>
              <Route path="/admin" element={<AdminOps />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Admin Match Operations')).toBeTruthy();
    expect(await screen.findByText('Seq #40')).toBeTruthy();
    expect(screen.getByText('48/2 (6.3 ov · CRR 7.38)')).toBeTruthy();
    expect(screen.getByText(/LEADER · Fence #3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Simulate one delivery' })).toBeTruthy();
  });

  it('disables manual step and pause controls when viewing AdminOps on a follower node', async () => {
    useAuthStore.setState({
      token: 'admin-jwt-token',
      user: {
        id: 'u-admin-1',
        name: 'Ops Admin',
        email: 'admin@example.com',
        role: 'admin',
        xp: 0,
        level: 1,
      },
      isHydrating: false,
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          matchId: 'demo',
          title: 'Coastal Strikers vs Metro Titans',
          matchStatus: 'INNINGS_1',
          currentInnings: 1,
          runs: 52,
          wickets: 2,
          overs: '7.0',
          runRate: 7.43,
          target: null,
          simulationCycle: 1,
          lastSeq: 43,
          simulatorState: 'RUNNING',
          internalSimulatorState: 'running',
          intervalMs: 2500,
          inFlight: false,
          mongoConnected: true,
          mongoState: 'connected',
          redisState: 'connected',
          redisPubSubState: 'active',
          instanceId: 'api-node-b',
          leadershipState: 'FOLLOWER',
          leaseOwner: 'api-node-a',
          fencingToken: 3,
          leaseExpiresAt: new Date(Date.now() + 8000).toISOString(),
          lastLeaseRenewalAt: null,
          canSimulateLocally: false,
          lastFailureReason: null,
          leadershipHistory: [],
          wsSubscribers: 1,
          aiCircuitState: 'CLOSED',
          aiCircuitReason: null,
          aiCircuitCooldownRemainingMs: 0,
          recentEvents: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/admin']}>
          <Routes>
            <Route element={<ProtectedRoute requiredRole="admin" />}>
              <Route path="/admin" element={<AdminOps />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Seq #43')).toBeTruthy();
    expect(screen.getByText(/Manual simulation is disabled on this node/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Simulate one delivery' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
