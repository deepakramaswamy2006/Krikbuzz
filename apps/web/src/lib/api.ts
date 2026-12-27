import { apiUrl } from './endpoints';
import {
  adminMatchStatusSchema,
  adminSimulateStepResponseSchema,
  adminSimulationControlResponseSchema,
  askMatchRequestSchema,
  askMatchResponseSchema,
  authResponseSchema,
  ballsResponseSchema,
  chatListResponseSchema,
  chatMessageRequestSchema,
  chatPostResponseSchema,
  commentaryListResponseSchema,
  createPredictionResponseSchema,
  createRoomRequestSchema,
  crowdPulseResponseSchema,
  joinRoomRequestSchema,
  leaderboardResponseSchema,
  matchDetailResponseSchema,
  matchListResponseSchema,
  myPredictionsResponseSchema,
  profileResponseSchema,
  progressionResponseSchema,
  roomDetailResponseSchema,
  roomLeaderboardResponseSchema,
  roomListResponseSchema,
  type AdminMatchStatus,
  type AdminSimulateStepResponse,
  type AdminSimulationControlResponse,
  type AskMatchResponse,
  type AuthResponse,
  type BallsResponse,
  type ChatListResponse,
  type ChatPostResponse,
  type CommentaryListResponse,
  type CreatePredictionRequest,
  type CreatePredictionResponse,
  type CreateRoomRequest,
  type CrowdPulseResponse,
  type JoinRoomRequest,
  type LeaderboardResponse,
  type LoginRequest,
  type MatchDetailResponse,
  type MatchListResponse,
  type MyPredictionsResponse,
  type ProfileResponse,
  type ProgressionResponse,
  type RoomDetailResponse,
  type RoomLeaderboardResponse,
  type RoomListResponse,
  type SignupRequest,
} from '@krikbuzz/shared';

const TOKEN_STORAGE_KEY = 'krikbuzz.auth.token';

export class ApiError extends Error {
  readonly status: number;
  readonly fieldErrors?: Record<string, string>;

  constructor(status: number, message: string, fieldErrors?: Record<string, string>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

let onUnauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorizedHandler = handler;
}

/**
 * Tokens are stored in sessionStorage (tab-scoped, cleared when the tab/browser closes)
 * rather than localStorage to limit persistence across sessions. For production hardening,
 * migrating to HttpOnly SameSite cookies is recommended to eliminate JS token access.
 */
export function getStoredAuthToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeAuthToken(token: string): void {
  try {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota or restricted-context errors gracefully.
  }
}

export function clearStoredAuthToken(): void {
  try {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore restricted-context errors gracefully.
  }
}

async function apiRequest<T>(
  path: string,
  options: RequestInit & { auth?: boolean } = {},
): Promise<T> {
  const { auth = true, headers, ...rest } = options;
  const requestHeaders = new Headers(headers);

  if (rest.body && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json');
  }

  if (auth) {
    const token = getStoredAuthToken();
    if (token) {
      requestHeaders.set('Authorization', `Bearer ${token}`);
    }
  }

  let response: Response;
  try {
    response = await fetch(apiUrl(path), { ...rest, headers: requestHeaders });
  } catch {
    throw new ApiError(0, 'Unable to reach the server. Please check your connection and try again.');
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const data = (payload && typeof payload === 'object' ? payload : {}) as {
      error?: unknown;
      fieldErrors?: unknown;
    };
    const message =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : response.status >= 500
          ? 'Something went wrong on the server. Please try again.'
          : 'Request failed.';

    const fieldErrors =
      data.fieldErrors && typeof data.fieldErrors === 'object'
        ? (data.fieldErrors as Record<string, string>)
        : undefined;

    if (response.status === 401 && auth && onUnauthorizedHandler) {
      onUnauthorizedHandler();
    }

    throw new ApiError(response.status, message, fieldErrors);
  }

  return payload as T;
}

export const authApi = {
  async signup(input: SignupRequest): Promise<AuthResponse> {
    const data = await apiRequest<unknown>('/api/auth/signup', {
      method: 'POST',
      auth: false,
      body: JSON.stringify(input),
    });
    return authResponseSchema.parse(data);
  },

  async login(input: LoginRequest): Promise<AuthResponse> {
    const data = await apiRequest<unknown>('/api/auth/login', {
      method: 'POST',
      auth: false,
      body: JSON.stringify(input),
    });
    return authResponseSchema.parse(data);
  },

  async getMe(): Promise<ProfileResponse> {
    const data = await apiRequest<unknown>('/api/users/me', {
      method: 'GET',
      auth: true,
    });
    return profileResponseSchema.parse(data);
  },

  async getMyProgression(): Promise<ProgressionResponse> {
    const data = await apiRequest<unknown>('/api/users/me/progression', {
      method: 'GET',
      auth: true,
    });
    return progressionResponseSchema.parse(data);
  },
};

export const matchesApi = {
  async listMatches(): Promise<MatchListResponse> {
    const data = await apiRequest<unknown>('/api/matches', {
      method: 'GET',
      auth: false,
    });
    return matchListResponseSchema.parse(data);
  },

  async getMatch(matchId: string): Promise<MatchDetailResponse> {
    const data = await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchId)}`, {
      method: 'GET',
      auth: false,
    });
    return matchDetailResponseSchema.parse(data);
  },

  async getBalls(matchId: string, since = 0, limit = 100): Promise<BallsResponse> {
    const params = new URLSearchParams({
      since: String(since),
      limit: String(limit),
    });
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?${params.toString()}`,
      {
        method: 'GET',
        auth: false,
      },
    );
    return ballsResponseSchema.parse(data);
  },

  async getCommentary(matchId: string, limit = 20): Promise<CommentaryListResponse> {
    const params = new URLSearchParams({ limit: String(limit) });
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/commentary?${params.toString()}`,
      {
        method: 'GET',
        auth: false,
      },
    );
    return commentaryListResponseSchema.parse(data);
  },
};

export const aiApi = {
  async askMatch(matchId: string, question: string): Promise<AskMatchResponse> {
    const body = askMatchRequestSchema.parse({ question });
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      {
        method: 'POST',
        auth: true,
        body: JSON.stringify(body),
      },
    );
    return askMatchResponseSchema.parse(data);
  },
};

export const chatApi = {
  async listMessages(matchId: string, limit = 50): Promise<ChatListResponse> {
    const params = new URLSearchParams({ limit: String(limit) });
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/chat?${params.toString()}`,
      {
        method: 'GET',
        auth: false,
      },
    );
    return chatListResponseSchema.parse(data);
  },

  async sendMessage(
    matchId: string,
    text: string,
    clientRequestId?: string,
  ): Promise<ChatPostResponse> {
    const body = chatMessageRequestSchema.parse({ text, clientRequestId });
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        auth: true,
        body: JSON.stringify(body),
      },
    );
    return chatPostResponseSchema.parse(data);
  },
};

export const predictionsApi = {
  async submitPrediction(
    matchId: string,
    input: CreatePredictionRequest,
  ): Promise<CreatePredictionResponse> {
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        auth: true,
        body: JSON.stringify(input),
      },
    );
    return createPredictionResponseSchema.parse(data);
  },

  async getMyPredictions(
    matchId: string,
    cycle?: number,
  ): Promise<MyPredictionsResponse> {
    const suffix = cycle !== undefined ? `?cycle=${cycle}` : '';
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me${suffix}`,
      {
        method: 'GET',
        auth: true,
      },
    );
    return myPredictionsResponseSchema.parse(data);
  },

  async getCrowdPulse(
    matchId: string,
    innings?: 1 | 2,
    over?: number,
  ): Promise<CrowdPulseResponse> {
    const params = new URLSearchParams();
    if (innings !== undefined) params.set('innings', String(innings));
    if (over !== undefined) params.set('over', String(over));
    const qs = params.toString();
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/crowd${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        auth: false,
      },
    );
    return crowdPulseResponseSchema.parse(data);
  },

  async getLeaderboard(
    matchId: string,
    page = 1,
    limit = 10,
  ): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({
      page: String(page),
      limit: String(limit),
    });
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard?${params.toString()}`,
      {
        method: 'GET',
        auth: true,
      },
    );
    return leaderboardResponseSchema.parse(data);
  },
};

export const roomsApi = {
  async listRooms(): Promise<RoomListResponse> {
    const data = await apiRequest<unknown>('/api/rooms', {
      method: 'GET',
      auth: true,
    });
    return roomListResponseSchema.parse(data);
  },

  async createRoom(input: CreateRoomRequest): Promise<RoomDetailResponse> {
    const body = createRoomRequestSchema.parse(input);
    const data = await apiRequest<unknown>('/api/rooms', {
      method: 'POST',
      auth: true,
      body: JSON.stringify(body),
    });
    return roomDetailResponseSchema.parse(data);
  },

  async joinRoom(input: JoinRoomRequest): Promise<RoomDetailResponse> {
    const body = joinRoomRequestSchema.parse(input);
    const data = await apiRequest<unknown>('/api/rooms/join', {
      method: 'POST',
      auth: true,
      body: JSON.stringify(body),
    });
    return roomDetailResponseSchema.parse(data);
  },

  async getRoom(roomId: string): Promise<RoomDetailResponse> {
    const data = await apiRequest<unknown>(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: 'GET',
      auth: true,
    });
    return roomDetailResponseSchema.parse(data);
  },

  async leaveRoom(roomId: string): Promise<{ left: true; deletedRoom: boolean }> {
    return apiRequest<{ left: true; deletedRoom: boolean }>(
      `/api/rooms/${encodeURIComponent(roomId)}/leave`,
      {
        method: 'POST',
        auth: true,
      },
    );
  },

  async getRoomLeaderboard(roomId: string): Promise<RoomLeaderboardResponse> {
    const data = await apiRequest<unknown>(
      `/api/rooms/${encodeURIComponent(roomId)}/leaderboard`,
      {
        method: 'GET',
        auth: true,
      },
    );
    return roomLeaderboardResponseSchema.parse(data);
  },
};

export const adminApi = {
  async getMatchStatus(matchId = 'demo'): Promise<AdminMatchStatus> {
    const data = await apiRequest<unknown>(
      `/api/admin/matches/${encodeURIComponent(matchId)}/status`,
      {
        method: 'GET',
        auth: true,
      },
    );
    return adminMatchStatusSchema.parse(data);
  },

  async startSimulation(matchId = 'demo'): Promise<AdminSimulationControlResponse> {
    const data = await apiRequest<unknown>(
      `/api/admin/matches/${encodeURIComponent(matchId)}/start`,
      {
        method: 'POST',
        auth: true,
      },
    );
    return adminSimulationControlResponseSchema.parse(data);
  },

  async pauseSimulation(matchId = 'demo'): Promise<AdminSimulationControlResponse> {
    const data = await apiRequest<unknown>(
      `/api/admin/matches/${encodeURIComponent(matchId)}/pause`,
      {
        method: 'POST',
        auth: true,
      },
    );
    return adminSimulationControlResponseSchema.parse(data);
  },

  async resumeSimulation(matchId = 'demo'): Promise<AdminSimulationControlResponse> {
    const data = await apiRequest<unknown>(
      `/api/admin/matches/${encodeURIComponent(matchId)}/resume`,
      {
        method: 'POST',
        auth: true,
      },
    );
    return adminSimulationControlResponseSchema.parse(data);
  },

  async simulateStep(matchId = 'demo'): Promise<AdminSimulateStepResponse> {
    const data = await apiRequest<unknown>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        auth: true,
      },
    );
    return adminSimulateStepResponseSchema.parse(data);
  },
};
