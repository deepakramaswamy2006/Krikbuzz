import { create } from 'zustand';
import type { AuthResponse, PublicUser, UserProfile } from '@krikbuzz/shared';
import {
  authApi,
  clearStoredAuthToken,
  getStoredAuthToken,
  setUnauthorizedHandler,
  storeAuthToken,
} from '../lib/api';
import { useDemoStore } from './demoStore';

export type AuthenticatedUser = PublicUser | UserProfile;

type AuthState = {
  token: string | null;
  user: AuthenticatedUser | null;
  isHydrating: boolean;
  setSession: (auth: AuthResponse) => void;
  setProfile: (profile: UserProfile) => void;
  clearSession: () => void;
  hydrate: () => Promise<void>;
};

const initialToken = getStoredAuthToken();

export const useAuthStore = create<AuthState>((set, get) => ({
  token: initialToken,
  user: null,
  isHydrating: Boolean(initialToken),

  setSession: (auth) => {
    storeAuthToken(auth.token);
    set({ token: auth.token, user: auth.user, isHydrating: false });
    useDemoStore.getState().setName(auth.user.name);
  },

  setProfile: (profile) => {
    set({ user: profile, isHydrating: false });
    useDemoStore.getState().setName(profile.name);
  },

  clearSession: () => {
    clearStoredAuthToken();
    set({ token: null, user: null, isHydrating: false });
    useDemoStore.getState().setName('Guest Fan');
  },

  hydrate: async () => {
    const token = getStoredAuthToken();
    if (!token) {
      set({ token: null, user: null, isHydrating: false });
      return;
    }

    set({ token, isHydrating: true });
    try {
      const { user } = await authApi.getMe();
      // Only commit if token has not changed while in flight.
      if (get().token === token) {
        set({ user, isHydrating: false });
        useDemoStore.getState().setName(user.name);
      }
    } catch {
      clearStoredAuthToken();
      set({ token: null, user: null, isHydrating: false });
      useDemoStore.getState().setName('Guest Fan');
    }
  },
}));

setUnauthorizedHandler(() => {
  useAuthStore.getState().clearSession();
});
