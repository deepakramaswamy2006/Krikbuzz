import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { connectDatabase, disconnectDatabase } from './connection.js';
import { UserModel } from '../models/User.js';
import { hashPassword } from '../utils/password.js';

const adminSeedInputSchema = z.object({
  email: z
    .string()
    .trim()
    .email('ADMIN_EMAIL must be a valid email address.')
    .transform((value) => value.toLowerCase()),
  password: z
    .string()
    .min(12, 'ADMIN_PASSWORD must be at least 12 characters.')
    .max(128, 'ADMIN_PASSWORD must be 128 characters or fewer.')
    .refine((value) => value.trim().length >= 12, 'ADMIN_PASSWORD cannot be only whitespace.'),
  name: z
    .string()
    .trim()
    .min(2, 'ADMIN_NAME must be at least 2 characters.')
    .max(40, 'ADMIN_NAME must be 40 characters or fewer.')
    .default('Krikbuzz Admin'),
});

export type SeedAdminResult = 'created' | 'already-exists';

export async function seedAdmin(input?: {
  email?: string;
  password?: string;
  name?: string;
}): Promise<{ status: SeedAdminResult; email: string }> {
  const rawEmail = input?.email ?? process.env.ADMIN_EMAIL ?? '';
  const rawPassword = input?.password ?? process.env.ADMIN_PASSWORD ?? '';
  const rawName = input?.name ?? process.env.ADMIN_NAME;

  if (!rawEmail.trim() || !rawPassword) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD must be configured.');
  }

  const parsed = adminSeedInputSchema.safeParse({
    email: rawEmail,
    password: rawPassword,
    name: rawName?.trim() ? rawName : undefined,
  });

  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? 'Invalid administrator configuration.');
  }

  const { email, password, name } = parsed.data;
  const existing = await UserModel.findOne({ email }).select('role email').lean();

  if (existing) {
    if (existing.role === 'admin') {
      return { status: 'already-exists', email };
    }
    throw new Error('Refusing to silently promote an existing non-admin account.');
  }

  const passwordHash = await hashPassword(password);
  await UserModel.create({
    name,
    email,
    passwordHash,
    role: 'admin',
  });

  return { status: 'created', email };
}

async function runCli(): Promise<void> {
  try {
    const dbStatus = await connectDatabase();
    if (dbStatus === 'unconfigured') {
      console.error('MONGODB_URI is not configured.');
      process.exitCode = 1;
      return;
    }

    const result = await seedAdmin();
    if (result.status === 'created') {
      console.log(`Administrator account created for ${result.email}.`);
    } else {
      console.log(`Administrator account already exists for ${result.email}; no changes made.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Administrator seed failed.';
    console.error(message);
    process.exitCode = 1;
  } finally {
    await disconnectDatabase();
  }
}

const isEntryPoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntryPoint) {
  await runCli();
}
