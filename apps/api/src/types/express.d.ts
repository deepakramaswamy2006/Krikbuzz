import type { UserProfile } from '@krikbuzz/shared';

declare global {
  namespace Express {
    interface Request {
      user?: UserProfile;
    }
  }
}

export {};
