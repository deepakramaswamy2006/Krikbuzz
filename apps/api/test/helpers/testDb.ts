import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { registerDatabaseListeners } from '../../src/db/connection.js';
import { UserModel } from '../../src/models/User.js';
import { MatchModel } from '../../src/models/Match.js';
import { BallModel } from '../../src/models/Ball.js';
import { PredictionModel } from '../../src/models/Prediction.js';
import { OverPredictionStateModel } from '../../src/models/OverPredictionState.js';
import { AiOverPredictionModel } from '../../src/models/AiOverPrediction.js';
import { UserMatchStatsModel } from '../../src/models/UserMatchStats.js';
import { XpTransactionModel } from '../../src/models/XpTransaction.js';
import { UserProgressionModel } from '../../src/models/UserProgression.js';
import { UserAchievementModel } from '../../src/models/UserAchievement.js';
import { RivalryRoomModel } from '../../src/models/RivalryRoom.js';
import { RivalryRoomMemberModel } from '../../src/models/RivalryRoomMember.js';
import { AiCommentaryModel } from '../../src/models/AiCommentary.js';
import { AiLogModel } from '../../src/models/AiLog.js';
import { ChatMessageModel } from '../../src/models/ChatMessage.js';
import { setGroqTransport } from '../../src/services/groqClient.js';
import { resetCommentaryBatching } from '../../src/services/aiCommentary.js';
import { groqRequestManager } from '../../src/services/groqRequestManager.js';
import { clearLocalRateLimiters } from '../../src/services/rateLimiter.js';
import { redisService } from '../../src/services/redis.js';

let memoryServer: MongoMemoryServer | null = null;
let previousMongoUri: string | undefined;

export async function startTestDatabase(): Promise<void> {
  process.env.JWT_SECRET =
    process.env.JWT_SECRET || 'test-only-jwt-secret-at-least-32-chars-long';
  process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1d';
  process.env.BCRYPT_ROUNDS = '4';
  // Never hit external Groq APIs during automated tests unless a suite explicitly sets a mock key + transport.
  delete process.env.GROQ_API_KEY;
  groqRequestManager.reset();
  resetCommentaryBatching();
  clearLocalRateLimiters();
  redisService.resetForTests();
  setGroqTransport(null);

  registerDatabaseListeners();
  previousMongoUri = process.env.MONGODB_URI;
  const testUri = process.env.MONGODB_TEST_URI?.trim();
  if (testUri) {
    process.env.MONGODB_URI = testUri;
    await mongoose.connect(testUri, { serverSelectionTimeoutMS: 5000 });
  } else {
    memoryServer = await MongoMemoryServer.create({
      instance: { dbName: 'krikbuzz_test' },
    });
    const memUri = memoryServer.getUri('krikbuzz_test');
    process.env.MONGODB_URI = memUri;
    await mongoose.connect(memUri, {
      dbName: 'krikbuzz_test',
      serverSelectionTimeoutMS: 5000,
    });
  }

  await Promise.all([
    UserModel.syncIndexes(),
    MatchModel.syncIndexes(),
    BallModel.syncIndexes(),
    PredictionModel.syncIndexes(),
    OverPredictionStateModel.syncIndexes(),
    AiOverPredictionModel.syncIndexes(),
    UserMatchStatsModel.syncIndexes(),
    XpTransactionModel.syncIndexes(),
    UserProgressionModel.syncIndexes(),
    UserAchievementModel.syncIndexes(),
    RivalryRoomModel.syncIndexes(),
    RivalryRoomMemberModel.syncIndexes(),
    AiCommentaryModel.syncIndexes(),
    AiLogModel.syncIndexes(),
    ChatMessageModel.syncIndexes(),
  ]);
}

export async function clearTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    await Promise.all([
      UserModel.deleteMany({}),
      MatchModel.deleteMany({}),
      BallModel.deleteMany({}),
      PredictionModel.deleteMany({}),
      OverPredictionStateModel.deleteMany({}),
      AiOverPredictionModel.deleteMany({}),
      UserMatchStatsModel.deleteMany({}),
      XpTransactionModel.deleteMany({}),
      UserProgressionModel.deleteMany({}),
      UserAchievementModel.deleteMany({}),
      RivalryRoomModel.deleteMany({}),
      RivalryRoomMemberModel.deleteMany({}),
      AiCommentaryModel.deleteMany({}),
      AiLogModel.deleteMany({}),
      ChatMessageModel.deleteMany({}),
    ]);
  }
}

export async function stopTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (previousMongoUri === undefined) {
    delete process.env.MONGODB_URI;
  } else {
    process.env.MONGODB_URI = previousMongoUri;
  }
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}
