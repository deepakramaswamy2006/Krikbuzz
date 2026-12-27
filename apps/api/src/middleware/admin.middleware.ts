import type { RequestHandler } from 'express';
import type { UserRole } from '@krikbuzz/shared';

export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  return (request, response, next) => {
    if (!request.user) {
      response.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(request.user.role)) {
      response.status(403).json({ error: 'Forbidden' });
      return;
    }

    next();
  };
}

export const requireAdmin: RequestHandler = requireRole('admin');
