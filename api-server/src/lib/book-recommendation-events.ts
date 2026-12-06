import type { Request, Response } from 'express';
import { pool, type PoolClient } from '@workspace/db';
import { logger } from './logger';

const channel = 'afilli_book_recommendations_v1';
const subscribers = new Set<Response>();
let listener: PoolClient | null = null;
let connecting: Promise<void> | null = null;

// PostgreSQL delivers these only after commit, also to other API instances.
export async function notifyBookRecommendations(db: PoolClient) {
  await db.query('SELECT pg_notify($1,$2)', [channel, 'changed']);
}

async function ensureListener() {
  if (listener) return;
  if (connecting) return connecting;
  connecting = (async () => {
    const client = await pool.connect();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (listener === client) listener = null;
      client.release(true);
      for (const res of subscribers) res.end();
    };
    client.on('error', (err) => { logger.error({ err }, 'Recommendation listener disconnected'); release(); });
    client.on('end', release);
    client.on('notification', event => {
      if (event.channel !== channel) return;
      for (const res of subscribers) {
        if (!res.destroyed) res.write('event: change\ndata: {}\n\n');
      }
    });
    try {
      await client.query(`LISTEN ${channel}`);
      listener = client;
    } catch (err) { release(); throw err; }
  })().finally(() => { connecting = null; });
  return connecting;
}

export async function streamBookRecommendations(_req: Request, res: Response) {
  await ensureListener();
  if (res.destroyed) return;
  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  subscribers.add(res);
  res.write('event: change\ndata: {}\n\n');
  const timer = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
  res.once('close', () => { clearInterval(timer); subscribers.delete(res); });
}
