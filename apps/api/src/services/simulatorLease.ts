import { randomUUID } from 'node:crypto';
import { redisService, type RedisService } from './redis.js';

const DEFAULT_LEASE_TTL_MS = 10_000;

export interface LeaseInspectResult {
  ownerId: string | null;
  fencingToken: number | null;
  ttlMs: number;
}

export class SimulatorLeaseManager {
  readonly ownerId: string;
  private readonly redis: RedisService;
  private readonly keyPrefix: string;
  private readonly fencePrefix: string;
  private activeTokens = new Map<string, number>();

  constructor(options?: {
    ownerId?: string;
    redis?: RedisService;
    keyPrefix?: string;
    fencePrefix?: string;
  }) {
    this.ownerId = options?.ownerId ?? randomUUID();
    this.redis = options?.redis ?? redisService;
    this.keyPrefix = options?.keyPrefix ?? 'krikbuzz:sim:lease:';
    this.fencePrefix = options?.fencePrefix ?? 'krikbuzz:sim:fence:';
  }

  private leaseKey(matchId: string): string {
    return `${this.keyPrefix}${matchId}`;
  }

  private fenceKey(matchId: string): string {
    return `${this.fencePrefix}${matchId}`;
  }

  private expectedPayload(matchId: string): string {
    const token = this.activeTokens.get(matchId);
    return token !== undefined ? `${this.ownerId}|${token}` : this.ownerId;
  }

  getActiveFencingToken(matchId: string): number | null {
    return this.activeTokens.get(matchId) ?? null;
  }

  async acquireWithFence(
    matchId: string,
    ttlMs = DEFAULT_LEASE_TTL_MS,
  ): Promise<{ acquired: boolean; fencingToken: number | null }> {
    const result = await this.redis.acquireFencedLease(
      this.leaseKey(matchId),
      this.fenceKey(matchId),
      this.ownerId,
      ttlMs,
    );
    if (result.acquired && result.fencingToken !== null) {
      this.activeTokens.set(matchId, result.fencingToken);
    }
    return result;
  }

  async acquire(matchId: string, ttlMs = DEFAULT_LEASE_TTL_MS): Promise<boolean> {
    const result = await this.acquireWithFence(matchId, ttlMs);
    return result.acquired;
  }

  async renew(matchId: string, ttlMs = DEFAULT_LEASE_TTL_MS): Promise<boolean> {
    const token = this.activeTokens.get(matchId);
    if (token === undefined) return false;
    const ok = await this.redis.renewLease(
      this.leaseKey(matchId),
      `${this.ownerId}|${token}`,
      ttlMs,
    );
    if (!ok) {
      this.activeTokens.delete(matchId);
    }
    return ok;
  }

  async release(matchId: string): Promise<boolean> {
    const token = this.activeTokens.get(matchId);
    if (token === undefined) return false;
    const ok = await this.redis.releaseLease(
      this.leaseKey(matchId),
      this.expectedPayload(matchId),
    );
    this.activeTokens.delete(matchId);
    return ok;
  }

  async inspect(matchId: string): Promise<LeaseInspectResult> {
    return this.redis.inspectLease(this.leaseKey(matchId));
  }
}

export const simulatorLeaseManager = new SimulatorLeaseManager();
