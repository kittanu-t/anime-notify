import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy } from 'wrangler';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A real local D1 (SQLite in workerd, in memory) with the project migrations applied. */
export async function testDatabase() {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: resolve(root, 'wrangler.jsonc'), persist: false });
  const db = proxy.env.DB;
  const dir = resolve(root, 'migrations');
  for (const name of (await readdir(dir)).filter(n => n.endsWith('.sql')).sort()) {
    const sql = (await readFile(resolve(dir, name), 'utf-8')).replace(/--.*$/gm, '');
    await db.batch(sql.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  }
  return { db, dispose: () => proxy.dispose() };
}
