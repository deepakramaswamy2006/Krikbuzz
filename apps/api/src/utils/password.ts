import bcrypt from 'bcryptjs';
import { getBcryptRounds } from '../config.js';

export async function hashPassword(plainPassword: string, rounds?: number): Promise<string> {
  const cost = rounds ?? getBcryptRounds();
  return bcrypt.hash(plainPassword, cost);
}

export async function verifyPassword(plainPassword: string, passwordHash: string): Promise<boolean> {
  if (!plainPassword || !passwordHash) return false;
  return bcrypt.compare(plainPassword, passwordHash);
}
