export class AdminRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
export async function adminRequest<T>(path: string, token: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const body = await response.json();
  if (!response.ok) throw new AdminRequestError(body.error?.message || 'The dashboard could not load. Please try again.', response.status);
  return body as T;
}
export const number = (value: number) => value.toLocaleString();
export const latency = (ms: number) => ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
export const timestamp = (value: string) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const usd = (value: number | null | undefined) => value === null || value === undefined ? 'Unavailable' : value > 0 && value < .01 ? '<$0.01' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
