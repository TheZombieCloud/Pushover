import type { ErrorResponse } from '../shared/api';

export const call = async <T,>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> => {
  const res = await fetch(`/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    const data: Partial<ErrorResponse> | null = await res.json().catch(() => null);
    throw new Error(typeof data?.message === 'string' ? data.message : `HTTP ${res.status}`);
  }
  const data: T = await res.json();
  return data;
};

/** The words to show for something that went wrong. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

export const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
