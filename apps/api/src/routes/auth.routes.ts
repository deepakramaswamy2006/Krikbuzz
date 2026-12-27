import { Router } from 'express';
import { z } from 'zod';
import {
  authResponseSchema,
  loginRequestSchema,
  signupRequestSchema,
} from '@krikbuzz/shared';
import {
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
} from '../db/connection.js';
import { getJwtSecret } from '../config.js';
import {
  UserModel,
  isDuplicateKeyError,
  serializePublicUser,
} from '../models/User.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { signAuthToken } from '../utils/jwt.js';
import { authRateLimiter } from '../middleware/rateLimit.middleware.js';
import { awardDailyLoginXp } from '../services/progression.js';

export const authRouter = Router();

// Constant-time mitigation hash used when an email is not found during login.
const DUMMY_BCRYPT_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8uW7r0yJ9V5kI5vC5gN5G3vZ5vG5vG';

function formatZodFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : 'form';
    if (!fieldErrors[key]) {
      fieldErrors[key] = issue.message;
    }
  }
  return fieldErrors;
}

authRouter.post('/signup', authRateLimiter, async (request, response, next) => {
  const parsed = signupRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Invalid signup input.',
      fieldErrors: formatZodFieldErrors(parsed.error),
    });
    return;
  }

  try {
    try {
      getJwtSecret();
    } catch {
      response.status(503).json({
        error: 'Authentication is not configured on the server (missing JWT_SECRET).',
      });
      return;
    }

    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const { name, email, password } = parsed.data;
    const existing = await UserModel.findOne({ email }).select('_id').lean();
    if (existing) {
      response.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const passwordHash = await hashPassword(password);
    // Public signup always assigns the 'fan' role regardless of any client payload.
    const user = await UserModel.create({
      name,
      email,
      passwordHash,
      role: 'fan',
    });

    const publicUser = serializePublicUser(user);
    const token = signAuthToken({ sub: publicUser.id, role: publicUser.role });

    response.status(201).json(authResponseSchema.parse({ token, user: publicUser }));
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      response.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

authRouter.post('/login', authRateLimiter, async (request, response, next) => {
  const parsed = loginRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Invalid login input.',
      fieldErrors: formatZodFieldErrors(parsed.error),
    });
    return;
  }

  try {
    try {
      getJwtSecret();
    } catch {
      response.status(503).json({
        error: 'Authentication is not configured on the server (missing JWT_SECRET).',
      });
      return;
    }

    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const { email, password } = parsed.data;
    const user = await UserModel.findOne({ email }).select('+passwordHash');

    if (!user) {
      await verifyPassword(password, DUMMY_BCRYPT_HASH);
      response.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const validPassword = await verifyPassword(password, user.passwordHash);
    if (!validPassword) {
      response.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const publicUser = serializePublicUser(user);
    const token = signAuthToken({ sub: publicUser.id, role: publicUser.role });
    await awardDailyLoginXp(publicUser.id).catch(() => undefined);

    response.status(200).json(authResponseSchema.parse({ token, user: publicUser }));
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});
