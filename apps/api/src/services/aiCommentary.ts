import { z } from 'zod';
import type { BallCommentaryView, BallEvent } from '@krikbuzz/shared';
import { getGroqConfig } from '../config.js';
import { isDatabaseConnected } from '../db/connection.js';
import { logger } from '../logger.js';
import { AiCommentaryModel, serializeCommentary } from '../models/AiCommentary.js';
import { isDuplicateKeyError } from '../models/User.js';
import { matchHub } from '../ws/matchHub.js';
import { completeWithGroq, logFallbackAiUsage } from './groqClient.js';
import { groqRequestManager } from './groqRequestManager.js';

const MAX_PENDING_QUEUE = 50;

export interface CommentaryBatchConfig {
  batchSize: number;
  batchWindowMs: number;
}

function readDefaultBatchConfig(): CommentaryBatchConfig {
  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  const rawSize = Number(process.env.AI_COMMENTARY_BATCH_SIZE);
  const rawWindow = Number(process.env.AI_COMMENTARY_BATCH_WINDOW_MS);
  return {
    batchSize:
      Number.isFinite(rawSize) && rawSize >= 1 && rawSize <= 5 ? Math.floor(rawSize) : 3,
    batchWindowMs:
      Number.isFinite(rawWindow) && rawWindow >= 0 && rawWindow <= 15_000
        ? Math.floor(rawWindow)
        : isTestEnv
          ? 0
          : 4000,
  };
}

let batchConfig: CommentaryBatchConfig = readDefaultBatchConfig();

export function configureCommentaryBatching(override?: Partial<CommentaryBatchConfig>): void {
  batchConfig = {
    ...readDefaultBatchConfig(),
    ...override,
  };
}

export function resetCommentaryBatching(): void {
  if (batchDebounceTimer) {
    clearTimeout(batchDebounceTimer);
    batchDebounceTimer = null;
  }
  pendingQueue.length = 0;
  inFlightOrQueuedKeys.clear();
  batchConfig = readDefaultBatchConfig();
}

const inFlightOrQueuedKeys = new Set<string>();
const pendingQueue: BallEvent[] = [];
let activeWorkers = 0;
let batchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const idleResolvers: Array<() => void> = [];

const batchCommentaryResponseSchema = z.object({
  items: z.array(
    z.object({
      seq: z.number().int().positive(),
      commentary: z.string().trim().min(1),
    }),
  ),
});

function commentaryKey(matchId: string, seq: number): string {
  return `${matchId}:${seq}`;
}

export function buildFallbackCommentary(ball: BallEvent): string {
  const overLabel = `${ball.over}.${ball.ball}`;
  if (ball.isWicket) {
    const outBatter = ball.dismissedBatter ?? ball.batter;
    switch (ball.wicketType) {
      case 'bowled':
        return `${overLabel} — Clean bowled! ${ball.bowler} beats ${outBatter}'s defense and hits timber.`;
      case 'caught':
        return `${overLabel} — Caught! ${outBatter} edges ${ball.bowler} and has to walk back.`;
      case 'lbw':
        return `${overLabel} — Big appeal and given LBW! ${ball.bowler} traps ${outBatter} right in front.`;
      case 'stumped':
        return `${overLabel} — Quick glovework behind the stumps! ${outBatter} is stumped off ${ball.bowler}.`;
      case 'run-out':
        return `${overLabel} — Direct hit and ${outBatter} is run out after sharp fielding!`;
      default:
        return `${overLabel} — Wicket! ${outBatter} is dismissed for ${ball.battingTeam}.`;
    }
  }

  if (ball.extraType === 'wide') {
    return `${overLabel} — Drifting down the leg side, signaled wide by the umpire (${ball.runs} extra${ball.runs === 1 ? '' : 's'}).`;
  }
  if (ball.extraType === 'no-ball') {
    return `${overLabel} — Overstepped by ${ball.bowler}, called no-ball for ${ball.runs} run${ball.runs === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'bye') {
    return `${overLabel} — Beats everyone and sneaks through for ${ball.extras} bye${ball.extras === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'leg-bye') {
    return `${overLabel} — Off the pads for ${ball.extras} leg-bye${ball.extras === 1 ? '' : 's'}.`;
  }

  if (ball.batterRuns === 6) {
    return `${overLabel} — SIX! ${ball.batter} launches ${ball.bowler} clean over the boundary rope.`;
  }
  if (ball.batterRuns === 4) {
    return `${overLabel} — FOUR! ${ball.batter} threads the gap off ${ball.bowler} to the fence.`;
  }
  if (ball.runs === 0) {
    return `${overLabel} — Tight line from ${ball.bowler}, ${ball.batter} defends calmly for a dot ball.`;
  }
  return `${overLabel} — ${ball.batter} works ${ball.bowler} away for ${ball.runs} run${ball.runs === 1 ? '' : 's'}.`;
}

function sanitizeCommentaryLine(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim().slice(0, 220);
}

function buildDeliveryFact(ball: BallEvent) {
  return {
    seq: ball.seq,
    innings: ball.innings,
    overBall: `${ball.over}.${ball.ball}`,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: ball.runs,
    batterRuns: ball.batterRuns,
    extras: ball.extras,
    extraType: ball.extraType,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter ?? null,
  };
}

export function parseBatchCommentaryJson(
  rawText: string,
  expectedSeqs: ReadonlySet<number>,
): Map<number, string> {
  const mapped = new Map<number, string>();
  const trimmed = rawText.trim();
  const jsonSliceMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!jsonSliceMatch) return mapped;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonSliceMatch[0]);
  } catch {
    return mapped;
  }

  const parsed = batchCommentaryResponseSchema.safeParse(parsedJson);
  if (!parsed.success) return mapped;

  const duplicateSeqs = new Set<number>();
  for (const item of parsed.data.items) {
    if (!expectedSeqs.has(item.seq)) continue;
    if (mapped.has(item.seq)) {
      duplicateSeqs.add(item.seq);
      continue;
    }
    const cleaned = sanitizeCommentaryLine(item.commentary);
    if (cleaned.length >= 8) {
      mapped.set(item.seq, cleaned);
    }
  }

  // If the model emitted duplicate seq entries, drop them so fallback protects mapping integrity.
  for (const dup of duplicateSeqs) {
    mapped.delete(dup);
  }
  return mapped;
}

async function persistCommentaryItem(
  ball: BallEvent,
  commentaryText: string,
  source: 'groq' | 'fallback',
  emitWs: boolean,
): Promise<BallCommentaryView | null> {
  try {
    const created = await AiCommentaryModel.create({
      matchId: ball.matchId,
      seq: ball.seq,
      simulationCycle: ball.simulationCycle,
      innings: ball.innings,
      over: ball.over,
      ball: ball.ball,
      commentary: commentaryText,
      source,
    });

    const view = serializeCommentary(created.toObject());
    if (emitWs) {
      matchHub.publishMatchEvent(ball.matchId, {
        type: 'commentary:generated',
        matchId: ball.matchId,
        seq: ball.seq,
        commentary: view.commentary,
        source: view.source,
      });
    }
    return view;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return null;
    }
    throw error;
  }
}

export async function generateCommentaryForBall(
  ball: BallEvent,
  options?: { emitWs?: boolean },
): Promise<BallCommentaryView | null> {
  const results = await generateCommentaryForBatch([ball], options);
  return results[0] ?? null;
}

export async function generateCommentaryForBatch(
  balls: readonly BallEvent[],
  options?: { emitWs?: boolean },
): Promise<BallCommentaryView[]> {
  if (balls.length === 0 || !isDatabaseConnected()) return [];

  const emitWs = options?.emitWs !== false;
  const matchId = balls[0].matchId;
  const seqList = balls.map((b) => b.seq);

  const existingDocs = await AiCommentaryModel.find({
    matchId,
    seq: { $in: seqList },
  })
    .select('seq')
    .lean<Array<{ seq: number }>>();
  const existingSeqs = new Set(existingDocs.map((d) => d.seq));

  const pendingBalls = balls.filter((b) => !existingSeqs.has(b.seq));
  if (pendingBalls.length === 0) return [];

  const startedAt = Date.now();
  const groqTextsBySeq = new Map<number, string>();
  const cfg = getGroqConfig();

  if (cfg.apiKey && !groqRequestManager.isCircuitOpen()) {
    if (pendingBalls.length === 1) {
      const single = pendingBalls[0];
      try {
        const llmText = await completeWithGroq(
          [
            {
              role: 'system',
              content:
                'You are a concise cricket broadcast commentator. Write exactly one short sentence describing the delivery using ONLY the JSON facts provided. Never invent players, scores, match outcomes, emotions, or unrecorded events.',
            },
            {
              role: 'user',
              content: `Delivery facts: ${JSON.stringify(buildDeliveryFact(single))}`,
            },
          ],
          {
            feature: 'commentary',
            matchId: single.matchId,
            seq: single.seq,
            maxTokens: 70,
            temperature: 0.3,
            maxRetries: 0,
            dedupeKey: `commentary:${single.matchId}:${single.seq}`,
          },
        );
        const cleaned = sanitizeCommentaryLine(llmText);
        if (cleaned.length >= 8) {
          groqTextsBySeq.set(single.seq, cleaned);
        }
      } catch {
        // Fall back cleanly on Groq failure/cooldown/rejection.
      }
    } else {
      const expectedSeqs = new Set(pendingBalls.map((b) => b.seq));
      const payload = JSON.stringify(pendingBalls.map(buildDeliveryFact));
      const seqRangeKey = `${pendingBalls[0].seq}-${pendingBalls[pendingBalls.length - 1].seq}`;
      try {
        const llmJson = await completeWithGroq(
          [
            {
              role: 'system',
              content:
                'You are a concise cricket broadcast commentator. Return ONLY valid JSON with shape {"items":[{"seq":<integer>,"commentary":"<one short sentence>"}]}. Generate exactly one item per input delivery preserving exact integer seq. Use ONLY the provided JSON facts; never invent events or shift seq values.',
            },
            {
              role: 'user',
              content: `Deliveries: ${payload}`,
            },
          ],
          {
            feature: 'commentary',
            matchId,
            seq: pendingBalls[0].seq,
            maxTokens: Math.min(260, pendingBalls.length * 65),
            temperature: 0.2,
            maxRetries: 0,
            dedupeKey: `commentary-batch:${matchId}:${seqRangeKey}`,
          },
        );
        const parsedMap = parseBatchCommentaryJson(llmJson, expectedSeqs);
        for (const [seq, line] of parsedMap.entries()) {
          groqTextsBySeq.set(seq, line);
        }
      } catch {
        // Fall back deterministically per delivery if batch call fails or cooldown opens.
      }
    }
  }

  const persistedViews: BallCommentaryView[] = [];
  for (const ball of pendingBalls) {
    const groqText = groqTextsBySeq.get(ball.seq);
    const source: 'groq' | 'fallback' = groqText ? 'groq' : 'fallback';
    const text = groqText ?? buildFallbackCommentary(ball);

    if (source === 'fallback') {
      await logFallbackAiUsage({
        feature: 'commentary',
        matchId: ball.matchId,
        status: 'success',
        latencyMs: Date.now() - startedAt,
        seq: ball.seq,
      });
    }

    const view = await persistCommentaryItem(ball, text, source, emitWs);
    if (view) {
      persistedViews.push(view);
    }
  }

  return persistedViews;
}

function notifyIdleIfDone(): void {
  if (activeWorkers === 0 && pendingQueue.length === 0 && !batchDebounceTimer) {
    for (const resolve of idleResolvers.splice(0)) resolve();
  }
}

function takeNextBatch(): BallEvent[] {
  const first = pendingQueue.shift();
  if (!first) return [];
  const batch: BallEvent[] = [first];
  const maxBatch = Math.max(1, batchConfig.batchSize);

  while (batch.length < maxBatch && pendingQueue.length > 0) {
    const head = pendingQueue[0];
    if (
      head.matchId !== first.matchId ||
      head.simulationCycle !== first.simulationCycle
    ) {
      break;
    }
    batch.push(pendingQueue.shift()!);
  }
  return batch;
}

function launchWorkerIfNeeded(): void {
  if (activeWorkers > 0) return;
  void runWorker();
}

async function runWorker(): Promise<void> {
  activeWorkers += 1;
  try {
    while (pendingQueue.length > 0) {
      const batch = takeNextBatch();
      if (batch.length === 0) break;
      try {
        await generateCommentaryForBatch(batch, { emitWs: true });
      } catch (error) {
        logger.warn(
          {
            matchId: batch[0].matchId,
            seqs: batch.map((b) => b.seq),
            error: error instanceof Error ? error.name : 'CommentaryError',
          },
          'Asynchronous ball commentary batch generation failed',
        );
      } finally {
        for (const ball of batch) {
          inFlightOrQueuedKeys.delete(commentaryKey(ball.matchId, ball.seq));
        }
      }
    }
  } finally {
    activeWorkers -= 1;
    notifyIdleIfDone();
  }
}

export function enqueueBallCommentary(ball: BallEvent): void {
  const key = commentaryKey(ball.matchId, ball.seq);
  if (inFlightOrQueuedKeys.has(key)) return;

  if (pendingQueue.length >= MAX_PENDING_QUEUE) {
    const dropped = pendingQueue.shift();
    if (dropped) {
      inFlightOrQueuedKeys.delete(commentaryKey(dropped.matchId, dropped.seq));
    }
  }

  inFlightOrQueuedKeys.add(key);
  pendingQueue.push(ball);

  if (batchConfig.batchWindowMs <= 0 || pendingQueue.length >= batchConfig.batchSize) {
    if (batchDebounceTimer) {
      clearTimeout(batchDebounceTimer);
      batchDebounceTimer = null;
    }
    launchWorkerIfNeeded();
    return;
  }

  if (!batchDebounceTimer && activeWorkers === 0) {
    batchDebounceTimer = setTimeout(() => {
      batchDebounceTimer = null;
      if (pendingQueue.length > 0) {
        launchWorkerIfNeeded();
      } else {
        notifyIdleIfDone();
      }
    }, batchConfig.batchWindowMs);
  }
}

export async function waitForCommentaryIdle(options?: {
  discardPending?: boolean;
  timeoutMs?: number;
}): Promise<void> {
  if (batchDebounceTimer) {
    clearTimeout(batchDebounceTimer);
    batchDebounceTimer = null;
  }

  if (options?.discardPending) {
    for (const ball of pendingQueue.splice(0)) {
      inFlightOrQueuedKeys.delete(commentaryKey(ball.matchId, ball.seq));
    }
  } else if (pendingQueue.length > 0) {
    launchWorkerIfNeeded();
  }

  if (activeWorkers === 0 && pendingQueue.length === 0) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    if (options?.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(done, options.timeoutMs);
    }
    idleResolvers.push(done);
  });
}

export async function listRecentCommentary(
  matchId: string,
  simulationCycle: number,
  limit = 20,
): Promise<BallCommentaryView[]> {
  const docs = await AiCommentaryModel.find({ matchId, simulationCycle })
    .sort({ seq: -1 })
    .limit(limit)
    .lean();

  return docs.reverse().map(serializeCommentary);
}
