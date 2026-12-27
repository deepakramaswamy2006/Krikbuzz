import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import express from 'express';
import { app } from '../src/app.js';
import { UserModel } from '../src/models/User.js';
import { signAuthToken } from '../src/utils/jwt.js';
import { hashPassword } from '../src/utils/password.js';
import { seedAdmin } from '../src/db/seedAdmin.js';
import { createAuthRateLimiter } from '../src/middleware/rateLimit.middleware.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

describe('Authentication, JWT, RBAC, Profile and Admin Seed', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  describe('POST /api/auth/signup', () => {
    it('creates a fan account and returns token and safe public user', async () => {
      const response = await request(app).post('/api/auth/signup').send({
        name: '  Fan One  ',
        email: 'FanOne@Example.COM',
        password: 'secure-password',
      });

      expect(response.status).toBe(201);
      expect(typeof response.body.token).toBe('string');
      expect(response.body.user).toEqual({
        id: expect.any(String),
        name: 'Fan One',
        email: 'fanone@example.com',
        role: 'fan',
      });
      expect(response.body.user.passwordHash).toBeUndefined();
    });

    it('rejects missing fields', async () => {
      const response = await request(app).post('/api/auth/signup').send({
        email: 'missing@example.com',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBeTruthy();
    });

    it('rejects invalid email', async () => {
      const response = await request(app).post('/api/auth/signup').send({
        name: 'Fan',
        email: 'not-an-email',
        password: 'secure-password',
      });

      expect(response.status).toBe(400);
      expect(response.body.fieldErrors?.email).toBeTruthy();
    });

    it('rejects weak password', async () => {
      const response = await request(app).post('/api/auth/signup').send({
        name: 'Fan',
        email: 'weak@example.com',
        password: 'short',
      });

      expect(response.status).toBe(400);
      expect(response.body.fieldErrors?.password).toBeTruthy();
    });

    it('rejects duplicate email case-insensitively', async () => {
      await request(app).post('/api/auth/signup').send({
        name: 'Fan',
        email: 'dup@example.com',
        password: 'secure-password',
      });

      const duplicate = await request(app).post('/api/auth/signup').send({
        name: 'Fan Two',
        email: 'DUP@EXAMPLE.COM',
        password: 'secure-password',
      });

      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error).toMatch(/already exists/i);
    });

    it('never allows public signup to create an admin account', async () => {
      const response = await request(app).post('/api/auth/signup').send({
        name: 'Attacker',
        email: 'attacker@example.com',
        password: 'secure-password',
        role: 'admin',
      });

      expect(response.status).toBe(201);
      expect(response.body.user.role).toBe('fan');

      const dbUser = await UserModel.findOne({ email: 'attacker@example.com' }).lean();
      expect(dbUser?.role).toBe('fan');
    });

    it('returns 503 without creating a user when JWT_SECRET is missing', async () => {
      const previousSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = '';
      try {
        const response = await request(app).post('/api/auth/signup').send({
          name: 'No Secret Fan',
          email: 'nosecret@example.com',
          password: 'secure-password',
        });

        expect(response.status).toBe(503);
        expect(await UserModel.findOne({ email: 'nosecret@example.com' }).lean()).toBeNull();
      } finally {
        process.env.JWT_SECRET = previousSecret;
      }
    });
  });

  describe('POST /api/auth/login', () => {
    beforeEach(async () => {
      await request(app).post('/api/auth/signup').send({
        name: 'Cricket Fan',
        email: 'fan@example.com',
        password: 'secure-password',
      });
    });

    it('authenticates valid credentials and normalizes email', async () => {
      const response = await request(app).post('/api/auth/login').send({
        email: '  FAN@EXAMPLE.COM ',
        password: 'secure-password',
      });

      expect(response.status).toBe(200);
      expect(typeof response.body.token).toBe('string');
      expect(response.body.user).toEqual({
        id: expect.any(String),
        name: 'Cricket Fan',
        email: 'fan@example.com',
        role: 'fan',
      });
      expect(response.body.user.passwordHash).toBeUndefined();
    });

    it('returns generic 401 for invalid password and unknown email', async () => {
      const badPassword = await request(app).post('/api/auth/login').send({
        email: 'fan@example.com',
        password: 'wrong-password',
      });
      const unknownEmail = await request(app).post('/api/auth/login').send({
        email: 'nobody@example.com',
        password: 'secure-password',
      });

      expect(badPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(badPassword.body).toEqual(unknownEmail.body);
      expect(badPassword.body.error).toBe('Invalid email or password.');
    });

    it('rejects missing login fields with 400', async () => {
      const response = await request(app).post('/api/auth/login').send({
        email: 'fan@example.com',
      });

      expect(response.status).toBe(400);
    });
  });

  describe('JWT authentication and GET /api/users/me', () => {
    it('returns authenticated user profile without passwordHash', async () => {
      const signup = await request(app).post('/api/auth/signup').send({
        name: 'Profile Fan',
        email: 'profile@example.com',
        password: 'secure-password',
      });

      const response = await request(app)
        .get('/api/users/me')
        .set('Authorization', `Bearer ${signup.body.token}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        user: {
          id: signup.body.user.id,
          name: 'Profile Fan',
          email: 'profile@example.com',
          role: 'fan',
          xp: 0,
          level: 1,
        },
      });
      expect(response.body.user.passwordHash).toBeUndefined();
    });

    it('rejects missing, malformed, invalid, and expired tokens with 401', async () => {
      const signup = await request(app).post('/api/auth/signup').send({
        name: 'Token Fan',
        email: 'token@example.com',
        password: 'secure-password',
      });

      const missing = await request(app).get('/api/users/me');
      expect(missing.status).toBe(401);

      const malformed = await request(app)
        .get('/api/users/me')
        .set('Authorization', 'Token abc');
      expect(malformed.status).toBe(401);

      const invalid = await request(app)
        .get('/api/users/me')
        .set('Authorization', 'Bearer invalid.jwt.token');
      expect(invalid.status).toBe(401);

      const expiredToken = signAuthToken(
        { sub: signup.body.user.id, role: 'fan' },
        { expiresIn: '-1s' },
      );
      const expired = await request(app)
        .get('/api/users/me')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(expired.status).toBe(401);
    });

    it('rejects valid token if user no longer exists in database', async () => {
      const signup = await request(app).post('/api/auth/signup').send({
        name: 'Deleted Fan',
        email: 'deleted@example.com',
        password: 'secure-password',
      });

      await UserModel.deleteOne({ _id: signup.body.user.id });

      const response = await request(app)
        .get('/api/users/me')
        .set('Authorization', `Bearer ${signup.body.token}`);

      expect(response.status).toBe(401);
    });
  });

  describe('Role authorization and admin provisioning', () => {
    it('allows fan on fan routes, blocks fan on admin routes, and allows admin on admin routes', async () => {
      const fanSignup = await request(app).post('/api/auth/signup').send({
        name: 'Regular Fan',
        email: 'regular@example.com',
        password: 'secure-password',
      });
      const fanToken = fanSignup.body.token as string;

      // Unauthenticated cannot access protected or admin routes
      expect((await request(app).get('/api/users/me')).status).toBe(401);
      expect((await request(app).get('/api/admin/status')).status).toBe(401);

      // Fan can access fan route, but cannot access admin route
      expect(
        (await request(app).get('/api/users/me').set('Authorization', `Bearer ${fanToken}`)).status,
      ).toBe(200);
      expect(
        (await request(app).get('/api/admin/status').set('Authorization', `Bearer ${fanToken}`))
          .status,
      ).toBe(403);

      // Stale/forged role claim in token cannot elevate a fan whose DB role is 'fan'
      const spoofedRoleToken = signAuthToken({ sub: fanSignup.body.user.id, role: 'admin' });
      expect(
        (
          await request(app)
            .get('/api/admin/status')
            .set('Authorization', `Bearer ${spoofedRoleToken}`)
        ).status,
      ).toBe(403);

      // Admin seeded via seedAdmin can log in and access admin routes
      const seeded = await seedAdmin({
        email: 'Admin@Krikbuzz.local',
        password: 'AdminStrongPassword!123',
        name: 'Match Admin',
      });
      expect(seeded).toEqual({ status: 'created', email: 'admin@krikbuzz.local' });

      const adminLogin = await request(app).post('/api/auth/login').send({
        email: 'admin@krikbuzz.local',
        password: 'AdminStrongPassword!123',
      });
      expect(adminLogin.status).toBe(200);
      expect(adminLogin.body.user.role).toBe('admin');

      const adminStatus = await request(app)
        .get('/api/admin/status')
        .set('Authorization', `Bearer ${adminLogin.body.token}`);
      expect(adminStatus.status).toBe(200);
      expect(adminStatus.body).toEqual({ status: 'ok', role: 'admin' });
    });

    it('keeps admin seed idempotent and refuses to promote an existing fan', async () => {
      const first = await seedAdmin({
        email: 'admin@example.com',
        password: 'AdminStrongPassword!123',
      });
      expect(first.status).toBe('created');

      const second = await seedAdmin({
        email: 'admin@example.com',
        password: 'AdminStrongPassword!123',
      });
      expect(second.status).toBe('already-exists');

      // Existing fan account cannot be silently promoted
      await UserModel.create({
        name: 'Existing Fan',
        email: 'existingfan@example.com',
        passwordHash: await hashPassword('FanPassword123!'),
        role: 'fan',
      });

      await expect(
        seedAdmin({
          email: 'existingfan@example.com',
          password: 'AdminStrongPassword!123',
        }),
      ).rejects.toThrow(/promote/i);

      await expect(
        seedAdmin({
          email: 'weakadmin@example.com',
          password: 'short',
        }),
      ).rejects.toThrow(/12 characters/i);
    });
  });

  describe('Auth rate limiting', () => {
    it('blocks excessive requests with HTTP 429', async () => {
      process.env.ENABLE_TEST_RATE_LIMIT = 'true';
      try {
        const testApp = express();
        testApp.post('/limited', createAuthRateLimiter({ windowMs: 60_000, limit: 2 }), (_req, res) => {
          res.status(200).json({ ok: true });
        });

        expect((await request(testApp).post('/limited')).status).toBe(200);
        expect((await request(testApp).post('/limited')).status).toBe(200);
        const third = await request(testApp).post('/limited');
        expect(third.status).toBe(429);
        expect(third.body.error).toMatch(/Too many/i);
      } finally {
        delete process.env.ENABLE_TEST_RATE_LIMIT;
      }
    });
  });
});
