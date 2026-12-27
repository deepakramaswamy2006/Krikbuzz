import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { WebSocket, WebSocketServer } from 'ws';
import {
  ballSchema,
  matchIdSchema,
  wsBallEventSchema,
  wsServerEventSchema,
  type BallEvent,
  type WsBallEvent,
  type WsServerEvent,
} from '@krikbuzz/shared';
import { isDatabaseConnected } from '../db/connection.js';
import { logger } from '../logger.js';
import { BallModel, serializeBall, type BallFields } from '../models/Ball.js';
import { MatchModel } from '../models/Match.js';
import { UserModel } from '../models/User.js';
import { type RedisService } from '../services/redis.js';
import { verifyAuthToken } from '../utils/jwt.js';

const WS_REDIS_CHANNEL = 'krikbuzz:ws:events';
const MAX_SEEN_EVENT_IDS = 5000;

const distributedWsEnvelopeSchema = z.discriminatedUnion('kind', [
  z.object({
    eventId: z.string().min(1),
    originInstanceId: z.string().min(1),
    kind: z.literal('ball'),
    ball: ballSchema,
  }),
  z.object({
    eventId: z.string().min(1),
    originInstanceId: z.string().min(1),
    kind: z.literal('match'),
    matchId: matchIdSchema,
    event: wsServerEventSchema,
  }),
  z.object({
    eventId: z.string().min(1),
    originInstanceId: z.string().min(1),
    kind: z.literal('user'),
    userId: z.string().min(1),
    event: wsServerEventSchema,
  }),
  z.object({
    eventId: z.string().min(1),
    originInstanceId: z.string().min(1),
    kind: z.literal('room'),
    memberUserIds: z.array(z.string().min(1)),
    event: wsServerEventSchema,
  }),
]);
type DistributedWsEnvelope = z.infer<typeof distributedWsEnvelopeSchema>;

const DEFAULT_MAX_CONNECTIONS = 1000;
const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024;
const DEFAULT_REPLAY_BATCH_SIZE = 100;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB backpressure limit per client
const MAX_REPLAY_BUFFER_LEN = 2000;

export interface MatchWebSocketHubOptions {
  maxConnections?: number;
  maxPayloadBytes?: number;
  replayBatchSize?: number;
  heartbeatIntervalMs?: number;
}

interface MatchSubscriber {
  id: string;
  matchId: string;
  userId: string | null;
  ws: WebSocket;
  mode: 'replaying' | 'live' | 'closed';
  lastSentSeq: number;
  buffer: BallEvent[];
  isAlive: boolean;
}

function writeHttpUpgradeRejection(
  socket: Duplex,
  statusCode: number,
  reason: string,
): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(reason)}\r\n\r\n${reason}`,
    );
  }
  socket.destroy();
}

export class MatchWebSocketHub {
  readonly instanceId = randomUUID();
  private readonly maxConnections: number;
  private readonly replayBatchSize: number;
  private readonly heartbeatIntervalMs: number;
  private readonly wss: WebSocketServer;
  private readonly subscribersByMatch = new Map<string, Set<MatchSubscriber>>();
  private readonly seenEventIds = new Set<string>();
  private totalSubscribers = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private attachedServer: HttpServer | null = null;
  private upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | null =
    null;
  private redisPubSub: RedisService | null = null;

  constructor(options?: MatchWebSocketHubOptions) {
    this.maxConnections = options?.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    this.replayBatchSize = options?.replayBatchSize ?? DEFAULT_REPLAY_BATCH_SIZE;
    this.heartbeatIntervalMs = options?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: options?.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
    });
  }

  attach(server: HttpServer): void {
    if (this.attachedServer === server) return;
    this.attachedServer = server;

    this.upgradeHandler = (request, socket, head) => {
      void this.handleUpgrade(request, socket, head);
    };
    server.on('upgrade', this.upgradeHandler);

    if (!this.heartbeatTimer && this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        this.runHeartbeatSweep();
      }, this.heartbeatIntervalMs);
      this.heartbeatTimer.unref?.();
    }

    logger.info({ path: '/ws' }, 'WebSocket match hub attached');
  }

  private runHeartbeatSweep(): void {
    for (const subscribers of this.subscribersByMatch.values()) {
      for (const sub of [...subscribers]) {
        if (!sub.isAlive) {
          logger.warn(
            { subscriberId: sub.id, matchId: sub.matchId },
            'Terminating unresponsive WebSocket subscriber',
          );
          this.removeSubscriber(sub);
          sub.ws.terminate();
          continue;
        }
        sub.isAlive = false;
        if (sub.ws.readyState === WebSocket.OPEN) {
          sub.ws.ping();
        }
      }
    }
  }

  private async handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    let url: URL;
    try {
      url = new URL(request.url ?? '', 'http://localhost');
    } catch {
      writeHttpUpgradeRejection(socket, 400, 'Bad Request');
      return;
    }

    if (url.pathname !== '/ws') {
      writeHttpUpgradeRejection(socket, 404, 'Not Found');
      return;
    }

    const matchIds = url.searchParams.getAll('matchId');
    if (matchIds.length !== 1) {
      writeHttpUpgradeRejection(socket, 400, 'Invalid matchId');
      return;
    }

    const matchIdParsed = matchIdSchema.safeParse(matchIds[0]);
    if (!matchIdParsed.success) {
      writeHttpUpgradeRejection(socket, 400, 'Invalid matchId');
      return;
    }
    const matchId = matchIdParsed.data;

    const sinceValues = url.searchParams.getAll('since');
    if (sinceValues.length > 1) {
      writeHttpUpgradeRejection(socket, 400, 'Invalid since');
      return;
    }
    let since = 0;
    if (sinceValues.length === 1) {
      const rawSince = sinceValues[0].trim();
      if (!/^\d+$/.test(rawSince)) {
        writeHttpUpgradeRejection(socket, 400, 'Invalid since');
        return;
      }
      since = Number(rawSince);
      if (!Number.isSafeInteger(since) || since < 0) {
        writeHttpUpgradeRejection(socket, 400, 'Invalid since');
        return;
      }
    }

    if (this.totalSubscribers >= this.maxConnections) {
      writeHttpUpgradeRejection(socket, 503, 'Connection limit reached');
      return;
    }

    if (!isDatabaseConnected()) {
      writeHttpUpgradeRejection(socket, 503, 'Database unavailable');
      return;
    }

    try {
      const exists = await MatchModel.exists({ matchId });
      if (!exists) {
        writeHttpUpgradeRejection(socket, 404, 'Match not found');
        return;
      }
    } catch {
      writeHttpUpgradeRejection(socket, 503, 'Database unavailable');
      return;
    }

    if (socket.destroyed || !socket.writable) return;

    this.wss.handleUpgrade(request, socket, head, (ws) => {
      void this.onConnection(ws, matchId, since);
    });
  }

  private registerSubscriber(subscriber: MatchSubscriber): void {
    let set = this.subscribersByMatch.get(subscriber.matchId);
    if (!set) {
      set = new Set();
      this.subscribersByMatch.set(subscriber.matchId, set);
    }
    set.add(subscriber);
    this.totalSubscribers += 1;
  }

  private removeSubscriber(subscriber: MatchSubscriber): void {
    if (subscriber.mode === 'closed') return;
    subscriber.mode = 'closed';
    subscriber.buffer.length = 0;

    const set = this.subscribersByMatch.get(subscriber.matchId);
    if (set && set.delete(subscriber)) {
      this.totalSubscribers = Math.max(0, this.totalSubscribers - 1);
      if (set.size === 0) {
        this.subscribersByMatch.delete(subscriber.matchId);
      }
    }
  }

  private sendOrderedBall(subscriber: MatchSubscriber, ball: BallEvent): void {
    if (subscriber.mode === 'closed' || subscriber.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    // Strict monotonic deduplication
    if (ball.seq <= subscriber.lastSentSeq) {
      return;
    }

    if (subscriber.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      logger.warn(
        {
          subscriberId: subscriber.id,
          matchId: subscriber.matchId,
          bufferedAmount: subscriber.ws.bufferedAmount,
        },
        'Closing slow WebSocket subscriber due to backpressure',
      );
      this.removeSubscriber(subscriber);
      subscriber.ws.close(1008, 'Slow consumer backpressure');
      return;
    }

    const payload = wsBallEventSchema.parse({
      type: 'ball',
      seq: ball.seq,
      ball,
    });

    subscriber.ws.send(JSON.stringify(payload));
    subscriber.lastSentSeq = ball.seq;
  }

  private async onConnection(
    ws: WebSocket,
    matchId: string,
    since: number,
  ): Promise<void> {
    const subscriber: MatchSubscriber = {
      id: randomUUID(),
      matchId,
      userId: null,
      ws,
      mode: 'replaying',
      lastSentSeq: since,
      buffer: [],
      isAlive: true,
    };

    // Register BEFORE querying MongoDB so concurrent live deliveries are buffered safely.
    this.registerSubscriber(subscriber);

    logger.info(
      {
        subscriberId: subscriber.id,
        matchId,
        since,
        totalSubscribers: this.totalSubscribers,
      },
      'WebSocket subscriber connected',
    );

    ws.on('pong', () => {
      subscriber.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        if (!text || text.length > 4096) return;
        const parsed = JSON.parse(text) as { type?: unknown; token?: unknown };
        if (parsed && parsed.type === 'ping' && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }
        if (parsed && parsed.type === 'auth' && typeof parsed.token === 'string') {
          try {
            const claims = verifyAuthToken(parsed.token);
            void UserModel.exists({ _id: claims.sub }).then((exists) => {
              if (exists && subscriber.mode !== 'closed') {
                subscriber.userId = claims.sub;
              }
            });
          } catch {
            // Ignore invalid auth tokens safely; socket stays anonymous public subscriber.
          }
        }
      } catch {
        // Ignore malformed client frames safely without crashing.
      }
    });

    ws.on('close', (code) => {
      const wasOpen = subscriber.mode !== 'closed';
      this.removeSubscriber(subscriber);
      if (wasOpen) {
        logger.info(
          {
            subscriberId: subscriber.id,
            matchId,
            code,
            totalSubscribers: this.totalSubscribers,
          },
          'WebSocket subscriber disconnected',
        );
      }
    });

    ws.on('error', (error) => {
      logger.warn(
        {
          subscriberId: subscriber.id,
          matchId,
          error: error.message,
        },
        'WebSocket subscriber socket error',
      );
      this.removeSubscriber(subscriber);
    });

    await this.replayAndTransitionToLive(subscriber, since);
  }

  private async replayAndTransitionToLive(
    subscriber: MatchSubscriber,
    since: number,
  ): Promise<void> {
    try {
      let cursorSince = since;

      while (
        subscriber.mode === 'replaying' &&
        subscriber.ws.readyState === WebSocket.OPEN
      ) {
        const batchDocs = await BallModel.find({
          matchId: subscriber.matchId,
          seq: { $gt: cursorSince },
        })
          .sort({ seq: 1 })
          .limit(this.replayBatchSize)
          .lean<BallFields[]>();

        if (batchDocs.length === 0) break;

        for (const doc of batchDocs) {
          if (
            subscriber.mode !== 'replaying' ||
            subscriber.ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          const ball = serializeBall(doc);
          this.sendOrderedBall(subscriber, ball);
          cursorSince = Math.max(cursorSince, ball.seq);
        }

        if (batchDocs.length < this.replayBatchSize) {
          break;
        }
      }

      if (
        subscriber.mode !== 'replaying' ||
        subscriber.ws.readyState !== WebSocket.OPEN
      ) {
        return;
      }

      // Close any rare gap between the final DB snapshot and the earliest buffered event
      if (subscriber.buffer.length > 0) {
        subscriber.buffer.sort((a, b) => a.seq - b.seq);
        const earliestBufferedSeq = subscriber.buffer[0].seq;
        if (earliestBufferedSeq > subscriber.lastSentSeq + 1) {
          const gapDocs = await BallModel.find({
            matchId: subscriber.matchId,
            seq: { $gt: subscriber.lastSentSeq, $lt: earliestBufferedSeq },
          })
            .sort({ seq: 1 })
            .lean<BallFields[]>();

          for (const doc of gapDocs) {
            if (
              subscriber.mode !== 'replaying' ||
              subscriber.ws.readyState !== WebSocket.OPEN
            ) {
              return;
            }
            this.sendOrderedBall(subscriber, serializeBall(doc));
          }
        }
      }

      if (
        subscriber.mode !== 'replaying' ||
        subscriber.ws.readyState !== WebSocket.OPEN
      ) {
        return;
      }

      // Synchronous atomic flush -> switch to 'live' with no await in between.
      subscriber.buffer.sort((a, b) => a.seq - b.seq);
      for (const bufferedBall of subscriber.buffer) {
        this.sendOrderedBall(subscriber, bufferedBall);
      }
      subscriber.buffer.length = 0;
      subscriber.mode = 'live';
    } catch (error) {
      logger.error(
        {
          subscriberId: subscriber.id,
          matchId: subscriber.matchId,
          error: error instanceof Error ? error.message : 'ReplayError',
        },
        'WebSocket replay failed; closing subscriber',
      );
      this.removeSubscriber(subscriber);
      if (subscriber.ws.readyState === WebSocket.OPEN) {
        subscriber.ws.close(1011, 'Replay failed');
      }
    }
  }

  async attachRedisPubSub(redis: RedisService): Promise<boolean> {
    this.redisPubSub = redis;
    if (!redis.isConnected()) return false;
    return redis.subscribe(WS_REDIS_CHANNEL, (_channel, rawMessage) => {
      this.handleRedisEnvelope(rawMessage);
    });
  }

  private markAndCheckDuplicateEvent(eventId: string): boolean {
    if (this.seenEventIds.has(eventId)) {
      return true;
    }
    this.seenEventIds.add(eventId);
    if (this.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest) this.seenEventIds.delete(oldest);
    }
    return false;
  }

  private publishEnvelopeToRedis(envelope: DistributedWsEnvelope): void {
    if (!this.redisPubSub || !this.redisPubSub.isConnected()) return;
    void this.redisPubSub.publish(WS_REDIS_CHANNEL, JSON.stringify(envelope));
  }

  handleRedisEnvelope(rawMessage: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMessage);
    } catch {
      logger.warn({ instanceId: this.instanceId }, 'Ignored malformed JSON from Redis WS Pub/Sub');
      return;
    }

    const parsed = distributedWsEnvelopeSchema.safeParse(parsedJson);
    if (!parsed.success) {
      logger.warn({ instanceId: this.instanceId }, 'Ignored invalid WS envelope from Redis Pub/Sub');
      return;
    }

    const envelope = parsed.data;
    // Do not rebroadcast or re-deliver our own published events.
    if (envelope.originInstanceId === this.instanceId) {
      return;
    }
    if (this.markAndCheckDuplicateEvent(envelope.eventId)) {
      return;
    }

    if (envelope.kind === 'ball') {
      this.deliverBallLocal(envelope.ball);
    } else if (envelope.kind === 'match') {
      if (envelope.event.type !== 'ball') {
        this.deliverMatchEventLocal(envelope.matchId, envelope.event);
      }
    } else if (envelope.kind === 'user') {
      if (envelope.event.type !== 'ball') {
        this.deliverUserEventLocal(envelope.userId, envelope.event);
      }
    } else if (envelope.kind === 'room') {
      if (envelope.event.type !== 'ball') {
        this.deliverRoomEventLocal(envelope.memberUserIds, envelope.event);
      }
    }
  }

  private deliverBallLocal(ball: BallEvent): void {
    const subscribers = this.subscribersByMatch.get(ball.matchId);
    if (!subscribers || subscribers.size === 0) return;

    for (const subscriber of [...subscribers]) {
      if (subscriber.mode === 'closed') continue;

      if (subscriber.mode === 'replaying') {
        if (subscriber.buffer.length >= MAX_REPLAY_BUFFER_LEN) {
          logger.warn(
            { subscriberId: subscriber.id, matchId: subscriber.matchId },
            'Closing subscriber after exceeding replay buffer limit',
          );
          this.removeSubscriber(subscriber);
          subscriber.ws.close(1008, 'Replay buffer exceeded');
          continue;
        }
        subscriber.buffer.push(ball);
        continue;
      }

      this.sendOrderedBall(subscriber, ball);
    }
  }

  private deliverMatchEventLocal(
    matchId: string,
    event: Exclude<WsServerEvent, WsBallEvent>,
  ): void {
    const subscribers = this.subscribersByMatch.get(matchId);
    if (!subscribers || subscribers.size === 0) return;

    const validated = wsServerEventSchema.parse(event);
    const serialized = JSON.stringify(validated);

    for (const subscriber of [...subscribers]) {
      if (subscriber.mode !== 'live' || subscriber.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (subscriber.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        this.removeSubscriber(subscriber);
        subscriber.ws.close(1008, 'Slow consumer backpressure');
        continue;
      }
      subscriber.ws.send(serialized);
    }
  }

  private deliverUserEventLocal(
    userId: string,
    event: Exclude<WsServerEvent, WsBallEvent>,
  ): void {
    const validated = wsServerEventSchema.parse(event);
    const serialized = JSON.stringify(validated);

    for (const subscribers of this.subscribersByMatch.values()) {
      for (const subscriber of [...subscribers]) {
        if (
          subscriber.mode !== 'live' ||
          subscriber.userId !== userId ||
          subscriber.ws.readyState !== WebSocket.OPEN
        ) {
          continue;
        }
        if (subscriber.ws.bufferedAmount > MAX_BUFFERED_BYTES) continue;
        subscriber.ws.send(serialized);
      }
    }
  }

  private deliverRoomEventLocal(
    memberUserIds: readonly string[],
    event: Exclude<WsServerEvent, WsBallEvent>,
  ): void {
    if (memberUserIds.length === 0) return;
    const memberSet = new Set(memberUserIds);
    const validated = wsServerEventSchema.parse(event);
    const serialized = JSON.stringify(validated);

    for (const subscribers of this.subscribersByMatch.values()) {
      for (const subscriber of [...subscribers]) {
        if (
          subscriber.mode !== 'live' ||
          !subscriber.userId ||
          !memberSet.has(subscriber.userId) ||
          subscriber.ws.readyState !== WebSocket.OPEN
        ) {
          continue;
        }
        if (subscriber.ws.bufferedAmount > MAX_BUFFERED_BYTES) continue;
        subscriber.ws.send(serialized);
      }
    }
  }

  publishBall(ball: BallEvent): void {
    const eventId = `ball:${ball.matchId}:${ball.simulationCycle}:${ball.seq}`;
    this.markAndCheckDuplicateEvent(eventId);
    this.deliverBallLocal(ball);
    this.publishEnvelopeToRedis({
      eventId,
      originInstanceId: this.instanceId,
      kind: 'ball',
      ball,
    });
  }

  publishMatchEvent(
    matchId: string,
    event: Exclude<WsServerEvent, WsBallEvent>,
  ): void {
    const validated = wsServerEventSchema.parse(event);
    const eventId = randomUUID();
    this.markAndCheckDuplicateEvent(eventId);
    this.deliverMatchEventLocal(matchId, validated as Exclude<WsServerEvent, WsBallEvent>);
    this.publishEnvelopeToRedis({
      eventId,
      originInstanceId: this.instanceId,
      kind: 'match',
      matchId,
      event: validated,
    });
  }

  publishUserEvent(
    userId: string,
    event: Exclude<WsServerEvent, WsBallEvent>,
  ): void {
    const validated = wsServerEventSchema.parse(event);
    const eventId = randomUUID();
    this.markAndCheckDuplicateEvent(eventId);
    this.deliverUserEventLocal(userId, validated as Exclude<WsServerEvent, WsBallEvent>);
    this.publishEnvelopeToRedis({
      eventId,
      originInstanceId: this.instanceId,
      kind: 'user',
      userId,
      event: validated,
    });
  }

  publishRoomEvent(
    memberUserIds: readonly string[],
    event: Exclude<WsServerEvent, WsBallEvent>,
  ): void {
    if (memberUserIds.length === 0) return;
    const validated = wsServerEventSchema.parse(event);
    const eventId = randomUUID();
    this.markAndCheckDuplicateEvent(eventId);
    this.deliverRoomEventLocal(memberUserIds, validated as Exclude<WsServerEvent, WsBallEvent>);
    this.publishEnvelopeToRedis({
      eventId,
      originInstanceId: this.instanceId,
      kind: 'room',
      memberUserIds: [...memberUserIds],
      event: validated,
    });
  }

  getSubscriberCount(matchId?: string): number {
    if (matchId) {
      return this.subscribersByMatch.get(matchId)?.size ?? 0;
    }
    return this.totalSubscribers;
  }

  async close(): Promise<void> {
    if (this.redisPubSub) {
      await this.redisPubSub.unsubscribe(WS_REDIS_CHANNEL);
      this.redisPubSub = null;
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.attachedServer && this.upgradeHandler) {
      this.attachedServer.off('upgrade', this.upgradeHandler);
      this.attachedServer = null;
      this.upgradeHandler = null;
    }

    for (const subscribers of this.subscribersByMatch.values()) {
      for (const sub of [...subscribers]) {
        this.removeSubscriber(sub);
        if (
          sub.ws.readyState === WebSocket.OPEN ||
          sub.ws.readyState === WebSocket.CONNECTING
        ) {
          sub.ws.close(1001, 'Server shutting down');
        }
      }
    }

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    logger.info('WebSocket match hub closed');
  }
}

export const matchHub = new MatchWebSocketHub();
