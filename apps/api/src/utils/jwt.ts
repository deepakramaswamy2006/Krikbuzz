import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { userRoleSchema, type UserRole } from '@krikbuzz/shared';
import { getJwtExpiresIn, getJwtSecret } from '../config.js';

const tokenClaimsSchema = z.object({
  sub: z.string().min(1),
  role: userRoleSchema,
  iat: z.number().optional(),
  exp: z.number().optional(),
});

export type AuthTokenClaims = z.infer<typeof tokenClaimsSchema>;

export function signAuthToken(
  payload: { sub: string; role: UserRole },
  options?: { expiresIn?: SignOptions['expiresIn'] },
): string {
  const secret = getJwtSecret();
  const expiresIn = (options?.expiresIn ?? getJwtExpiresIn()) as SignOptions['expiresIn'];
  return jwt.sign({ role: payload.role }, secret, {
    subject: payload.sub,
    expiresIn,
    algorithm: 'HS256',
  });
}

export function verifyAuthToken(token: string): AuthTokenClaims {
  const secret = getJwtSecret();
  const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  return tokenClaimsSchema.parse(decoded);
}
