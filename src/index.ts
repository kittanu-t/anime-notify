import { runNotify, type Env } from './notify';

export default {
  // Awaited (not waitUntil) so a failed run is reported as a failed cron invocation.
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runNotify(env);
  },

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/') return new Response('anime-notify is running. Notifications are sent by a cron trigger.\n');
    return new Response('Not found\n', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
