export const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';

export class LinePushError extends Error {
  constructor(public status: number, body: string) { super(`LINE push failed: HTTP ${status} ${body.slice(0, 200)}`); }
}

/**
 * Sends one text message with the Messaging API push endpoint.
 * The retry key makes a retried request idempotent on LINE's side (409 = already accepted).
 */
export async function pushText(token: string, to: string, text: string, retryKey: string, fetcher: typeof fetch = fetch): Promise<void> {
  const res = await fetcher(LINE_PUSH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Line-Retry-Key': retryKey },
    body: JSON.stringify({ to, messages: [{ type: 'text', text }] }),
    // A hung request would otherwise hold the claims until the Worker is evicted.
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok || res.status === 409) return;
  throw new LinePushError(res.status, await res.text().catch(() => ''));
}
