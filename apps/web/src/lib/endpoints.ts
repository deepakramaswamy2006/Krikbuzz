const apiOrigin = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return `${apiOrigin}${path}`;
}

export function websocketOrigin(): string | undefined {
  return apiOrigin ? apiOrigin.replace(/^http/, 'ws') : undefined;
}
