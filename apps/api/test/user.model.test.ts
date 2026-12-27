import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  UserModel,
  isDuplicateKeyError,
  serializePublicUser,
  serializeUserProfile,
} from '../src/models/User.js';
import { hashPassword, verifyPassword } from '../src/utils/password.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

describe('User model and password utilities', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  it('creates a valid user with normalized email, trimmed name, default role, xp and level', async () => {
    const passwordHash = await hashPassword('SecurePass123!');
    const user = await UserModel.create({
      name: '  Virat Fan  ',
      email: '  FAN.Test@Example.COM  ',
      passwordHash,
    });

    expect(user.name).toBe('Virat Fan');
    expect(user.email).toBe('fan.test@example.com');
    expect(user.role).toBe('fan');
    expect(user.xp).toBe(0);
    expect(user.level).toBe(1);
    expect(user.createdAt).toBeInstanceOf(Date);
    expect(user.updatedAt).toBeInstanceOf(Date);
  });

  it('enforces unique email through MongoDB index (error 11000)', async () => {
    const passwordHash = await hashPassword('SecurePass123!');
    await UserModel.create({
      name: 'First Fan',
      email: 'unique@example.com',
      passwordHash,
    });

    let caught: unknown;
    try {
      await UserModel.create({
        name: 'Second Fan',
        email: 'UNIQUE@example.com',
        passwordHash,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(isDuplicateKeyError(caught)).toBe(true);
  });

  it('rejects unsupported roles via Mongoose validation', async () => {
    const passwordHash = await hashPassword('SecurePass123!');
    await expect(
      UserModel.create({
        name: 'Invalid Role',
        email: 'rolecheck@example.com',
        passwordHash,
        role: 'superadmin' as 'fan',
      }),
    ).rejects.toThrow();
  });

  it('hashes and verifies passwords with bcrypt', async () => {
    const plain = 'MyCricketPass99!';
    const hash = await hashPassword(plain);

    expect(hash).not.toBe(plain);
    expect(hash.startsWith('$2')).toBe(true);
    await expect(verifyPassword(plain, hash)).resolves.toBe(true);
    await expect(verifyPassword('WrongPassword!', hash)).resolves.toBe(false);
  });

  it('excludes passwordHash from default queries, toJSON and serializers', async () => {
    const passwordHash = await hashPassword('SecurePass123!');
    const created = await UserModel.create({
      name: 'Safe User',
      email: 'safe@example.com',
      passwordHash,
      favouriteTeam: 'Coastal Strikers',
    });

    const fetched = await UserModel.findById(created._id);
    expect(fetched).not.toBeNull();
    expect(fetched?.get('passwordHash')).toBeUndefined();

    const json = created.toJSON() as unknown as Record<string, unknown>;
    expect(json.passwordHash).toBeUndefined();
    expect(json.id).toBe(String(created._id));

    const publicUser = serializePublicUser(created);
    expect(publicUser).toEqual({
      id: String(created._id),
      name: 'Safe User',
      email: 'safe@example.com',
      role: 'fan',
    });
    expect('passwordHash' in publicUser).toBe(false);

    const profileUser = serializeUserProfile(created);
    expect(profileUser).toEqual({
      id: String(created._id),
      name: 'Safe User',
      email: 'safe@example.com',
      role: 'fan',
      favouriteTeam: 'Coastal Strikers',
      xp: 0,
      level: 1,
    });
    expect('passwordHash' in profileUser).toBe(false);
  });
});
