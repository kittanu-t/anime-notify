import { LinePushError } from './line';
import { ConfigError, notifyAired, type Deps, type Env } from './notify';
import { parseNotifyBody } from './payload';

/** Compares SHA-256 digests in constant time, so response timing does not leak the secret. */
async function secretMatches(given: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(s => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(a!), y = new Uint8Array(b!);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function handleRequest(request: Request, env: Env, deps: Deps = {}): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === '/' && request.method === 'GET') {
    return new Response('anime-notify is running. Aired episodes are posted to /notify by the GitHub Actions job.\n');
  }
  if (pathname !== '/notify') return json({ error: 'not found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  if (!env.NOTIFY_SECRET) return json({ error: 'NOTIFY_SECRET is not configured on the Worker' }, 500);
  const auth = request.headers.get('Authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !(await secretMatches(token, env.NOTIFY_SECRET))) return json({ error: 'unauthorized' }, 401);

  const parsed = parseNotifyBody(await request.json().catch(() => null));
  if ('error' in parsed) return json({ error: parsed.error }, 400);

  try {
    return json(await notifyAired(env, parsed.episodes, deps));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    (deps.log ?? console.error)(`[anime-notify] ${message}`);
    if (err instanceof ConfigError) return json({ error: message }, 500);
    if (err instanceof LinePushError) return json({ error: message }, 502);
    return json({ error: 'internal error' }, 500);
  }
}

export default {
  fetch: (request, env) => handleRequest(request, env),
} satisfies ExportedHandler<Env>;
