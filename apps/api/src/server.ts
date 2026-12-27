import { app } from './app.js';
import { config, getStartupEnvironmentDiagnostics } from './config.js';
import { logger } from './logger.js';
import { connectDatabaseWithRetry, disconnectDatabase } from './db/connection.js';
import { matchSimulator } from './services/matchSimulator.js';
import { enqueueBallCommentary, waitForCommentaryIdle } from './services/aiCommentary.js';
import { groqRequestManager } from './services/groqRequestManager.js';
import { redisService } from './services/redis.js';
import { matchHub } from './ws/matchHub.js';

const envDiagnostics = getStartupEnvironmentDiagnostics();
logger.info(
  {
    cwd: envDiagnostics.cwd,
    loadedEnvFile: envDiagnostics.loadedEnvFile,
    envLoadStatus: envDiagnostics.envLoadStatus,
    groqConfigured: envDiagnostics.groqConfigured,
    groqKeyStatus: envDiagnostics.groqKeyStatus,
    groqModel: envDiagnostics.groqModel,
    redisConfigured: envDiagnostics.redisConfigured,
  },
  'Runtime environment diagnostics',
);
if (!envDiagnostics.groqConfigured) {
  logger.warn(
    { groqKeyStatus: envDiagnostics.groqKeyStatus, groqModel: envDiagnostics.groqModel },
    'Groq API key is missing or invalid; AI features will use deterministic fallbacks',
  );
}

const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, 'API listening'));
matchHub.attach(server);
const unsubscribeSimulator = matchSimulator.onBallPersisted((ball) => {
  matchHub.publishBall(ball);
  enqueueBallCommentary(ball);
});
const unsubscribeMatchEvents = matchSimulator.onMatchEvent((event) => {
  matchHub.publishMatchEvent(event.type === 'crowd:updated' ? event.crowd.matchId : event.matchId, event);
});

void (async () => {
  try {
    const redisState = await redisService.initialize();
    if (redisState === 'connected') {
      await matchHub.attachRedisPubSub(redisService);
    }
    logger.info({ redis: redisState }, 'Redis initialization complete');
  } catch {
    logger.warn('Redis initialization failed; running with single-instance fallbacks');
  }

  try {
    const status = await connectDatabaseWithRetry();
    logger.info({ database: status }, 'Database initialization complete');
    if (status === 'connected') {
      await matchSimulator.start();
    }
  } catch {
    logger.warn('MongoDB connection failed after bounded retries; readiness remains unavailable');
  }
})();

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  unsubscribeSimulator();
  unsubscribeMatchEvents();
  await matchSimulator.stop();
  groqRequestManager.reset();
  await waitForCommentaryIdle({ discardPending: true, timeoutMs: 1500 });
  await matchHub.close();
  await redisService.shutdown();
  server.close(async () => {
    await disconnectDatabase();
    process.exitCode = 0;
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
