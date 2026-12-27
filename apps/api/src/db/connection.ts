import mongoose from 'mongoose';
import { config } from '../config.js';
import { logger } from '../logger.js';

export type DatabaseConnectionState =
  | 'unconfigured'
  | 'disconnected'
  | 'connecting'
  | 'connected';

export interface ReconnectPolicyOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxAttempts?: number;
}

export type DatabaseStateListener = (state: DatabaseConnectionState) => void;

const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 10;

let connectionState: DatabaseConnectionState = config.MONGODB_URI?.trim()
  ? 'disconnected'
  : 'unconfigured';
let intentionalDisconnect = false;
let forcedDisconnected = false;
let listenersRegistered = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let lastConnectedAt: Date | null = null;
let lastDisconnectedAt: Date | null = null;
let lastErrorName: string | null = null;
let activePolicy: Required<ReconnectPolicyOptions> = {
  baseDelayMs: DEFAULT_BASE_DELAY_MS,
  maxDelayMs: DEFAULT_MAX_DELAY_MS,
  maxAttempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
};

const stateListeners = new Set<DatabaseStateListener>();

function notifyStateListeners(nextState: DatabaseConnectionState): void {
  for (const listener of stateListeners) {
    try {
      listener(nextState);
    } catch {
      // Never let a listener failure break connection tracking.
    }
  }
}

function setConnectionState(nextState: DatabaseConnectionState): void {
  if (connectionState === nextState) return;
  connectionState = nextState;
  notifyStateListeners(nextState);
}

export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs = activePolicy.baseDelayMs,
  maxDelayMs = activePolicy.maxDelayMs,
): number {
  const exponential = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  // Apply +/-20% jitter to avoid synchronized reconnect bursts
  const jitterFactor = 0.8 + Math.random() * 0.4;
  return Math.max(10, Math.round(exponential * jitterFactor));
}

function clearReconnectTimer(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function getMongoUri(): string | undefined {
  const uri = process.env.MONGODB_URI?.trim() || config.MONGODB_URI?.trim();
  return uri || undefined;
}

function scheduleReconnect(): void {
  if (intentionalDisconnect || reconnectTimer) return;
  if (!getMongoUri()) return;
  if (reconnectAttempts >= activePolicy.maxAttempts) {
    logger.error(
      { attempts: reconnectAttempts, maxAttempts: activePolicy.maxAttempts },
      'MongoDB reconnection stopped after reaching maximum bounded attempts',
    );
    return;
  }

  reconnectAttempts += 1;
  const attempt = reconnectAttempts;
  const delayMs = computeBackoffDelayMs(attempt);

  logger.warn(
    { attempt, maxAttempts: activePolicy.maxAttempts, delayMs },
    'Scheduling MongoDB reconnection attempt',
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (intentionalDisconnect || isDatabaseConnected()) return;

    void (async () => {
      try {
        // Reset stale Mongoose connection state if underlying client closed while readyState != 0
        if (mongoose.connection.readyState !== 0) {
          await mongoose.disconnect().catch(() => undefined);
        }
        await connectDatabase();
      } catch (error) {
        lastErrorName = error instanceof Error ? error.name : 'ConnectionError';
        logger.warn(
          { attempt, error: lastErrorName },
          'Scheduled MongoDB reconnection attempt failed',
        );
        if (!intentionalDisconnect && !isDatabaseConnected()) {
          scheduleReconnect();
        }
      }
    })();
  }, delayMs);
  reconnectTimer.unref?.();
}

export function registerDatabaseListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('connecting', () => {
    setConnectionState('connecting');
  });

  mongoose.connection.on('connected', () => {
    clearReconnectTimer();
    forcedDisconnected = false;
    reconnectAttempts = 0;
    lastConnectedAt = new Date();
    lastErrorName = null;
    setConnectionState('connected');
    logger.info({ event: 'connected' }, 'MongoDB connection established');
  });

  mongoose.connection.on('reconnected', () => {
    clearReconnectTimer();
    forcedDisconnected = false;
    reconnectAttempts = 0;
    lastConnectedAt = new Date();
    lastErrorName = null;
    setConnectionState('connected');
    logger.info({ event: 'reconnected' }, 'MongoDB connection re-established');
  });

  mongoose.connection.on('disconnected', () => {
    lastDisconnectedAt = new Date();
    setConnectionState('disconnected');
    if (!intentionalDisconnect) {
      logger.warn({ event: 'disconnected' }, 'MongoDB connection lost unexpectedly');
      scheduleReconnect();
    } else {
      logger.info({ event: 'disconnected' }, 'MongoDB connection closed');
    }
  });

  mongoose.connection.on('error', (error: unknown) => {
    lastErrorName = error instanceof Error ? error.name : 'UnknownDatabaseError';
    logger.warn({ event: 'error', error: lastErrorName }, 'MongoDB connection error observed');
  });
}

export function configureReconnectPolicy(options: ReconnectPolicyOptions): void {
  activePolicy = {
    baseDelayMs: options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
    maxDelayMs: options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS,
  };
}

export function onDatabaseStateChange(listener: DatabaseStateListener): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function markDatabaseDisconnected(error?: unknown): void {
  if (intentionalDisconnect) return;
  forcedDisconnected = true;
  lastDisconnectedAt = new Date();
  if (error) {
    lastErrorName = error instanceof Error ? error.name : 'TransientDatabaseError';
  }
  setConnectionState('disconnected');
  scheduleReconnect();
}

export function isDatabaseConnected(): boolean {
  return (
    mongoose.connection.readyState === 1 &&
    Boolean(mongoose.connection.db) &&
    !forcedDisconnected
  );
}

export function getDatabaseStatus(): {
  state: DatabaseConnectionState;
  readyState: number;
  reconnectAttempts: number;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastError: string | null;
} {
  const readyState = mongoose.connection.readyState;
  const effectiveState: DatabaseConnectionState =
    !getMongoUri() && readyState === 0
      ? 'unconfigured'
      : isDatabaseConnected()
        ? 'connected'
        : readyState === 2
          ? 'connecting'
          : connectionState === 'unconfigured'
            ? 'unconfigured'
            : 'disconnected';

  return {
    state: effectiveState,
    readyState,
    reconnectAttempts,
    lastConnectedAt: lastConnectedAt ? lastConnectedAt.toISOString() : null,
    lastDisconnectedAt: lastDisconnectedAt ? lastDisconnectedAt.toISOString() : null,
    lastError: lastErrorName,
  };
}

export function isTransientDatabaseError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof err.name === 'string' ? err.name : '';
  const message = typeof err.message === 'string' ? err.message.toLowerCase() : '';
  return (
    name === 'MongoNetworkError' ||
    name === 'MongoNetworkTimeoutError' ||
    name === 'MongoServerSelectionError' ||
    name === 'MongoNotConnectedError' ||
    name === 'MongoWaitQueueTimeoutError' ||
    message.includes('topology is closed') ||
    message.includes('client must be connected') ||
    message.includes('connection timed out') ||
    message.includes('econnreset')
  );
}

export async function connectDatabase(): Promise<'connected' | 'unconfigured'> {
  const uri = getMongoUri();
  if (!uri) {
    setConnectionState('unconfigured');
    return 'unconfigured';
  }

  intentionalDisconnect = false;
  forcedDisconnected = false;
  registerDatabaseListeners();
  setConnectionState('connecting');

  await mongoose.connect(uri, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 10_000,
    socketTimeoutMS: 20_000,
    heartbeatFrequencyMS: 10_000,
    retryWrites: true,
    retryReads: true,
  });

  setConnectionState('connected');
  return 'connected';
}

export async function connectDatabaseWithRetry(
  options?: ReconnectPolicyOptions,
): Promise<'connected' | 'unconfigured'> {
  if (options) configureReconnectPolicy(options);
  const uri = getMongoUri();
  if (!uri) {
    setConnectionState('unconfigured');
    return 'unconfigured';
  }

  const maxAttempts = Math.max(1, options?.maxAttempts ?? 5);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (intentionalDisconnect) {
      throw new Error('Database connection aborted during shutdown.');
    }
    try {
      return await connectDatabase();
    } catch (error) {
      lastErrorName = error instanceof Error ? error.name : 'ConnectionError';
      logger.warn(
        { attempt, maxAttempts, error: lastErrorName },
        'Initial MongoDB connection attempt failed',
      );
      if (attempt === maxAttempts) {
        setConnectionState('disconnected');
        throw error;
      }
      const delayMs = computeBackoffDelayMs(attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return 'unconfigured';
}

export async function checkDatabase(): Promise<boolean> {
  if (!isDatabaseConnected() || !mongoose.connection.db) return false;
  try {
    await mongoose.connection.db.command({ ping: 1 });
    return true;
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
    } else {
      lastErrorName = error instanceof Error ? error.name : 'PingError';
    }
    return false;
  }
}

export async function disconnectDatabase(): Promise<void> {
  intentionalDisconnect = true;
  forcedDisconnected = false;
  clearReconnectTimer();
  reconnectAttempts = 0;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  setConnectionState(getMongoUri() ? 'disconnected' : 'unconfigured');
}
