import type { RequestHandler } from 'express';
import mongoose from 'mongoose';
import { UserModel, serializeUserProfile } from '../models/User.js';
import { verifyAuthToken } from '../utils/jwt.js';
import {
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
} from '../db/connection.js';

export const requireAuth: RequestHandler = async (request, response, next) => {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  let subject: string;
  try {
    const claims = verifyAuthToken(token);
    subject = claims.sub;
  } catch {
    response.status(401).json({ error: 'Invalid or expired authentication token' });
    return;
  }

  if (!mongoose.Types.ObjectId.isValid(subject)) {
    response.status(401).json({ error: 'Invalid authentication credentials' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const user = await UserModel.findById(subject);
    if (!user) {
      response.status(401).json({ error: 'Invalid authentication credentials' });
      return;
    }

    // Always attach the live database user (including current role), never token claims or client input.
    request.user = serializeUserProfile(user);
    next();
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
};
