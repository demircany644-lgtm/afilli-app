import { createServer } from 'node:http';
import { pool } from '@workspace/db';
import app from '../../src/app.ts';
import { attachOkeySocketServer } from '../../src/lib/okey-realtime.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1') {
  throw new Error('The isolated Okey restart server is development-only.');
}

if (!process.send) throw new Error('The isolated Okey server must be started by its test parent.');

const server = createServer(app);
const io = attachOkeySocketServer(server);
let stopping = false;

server.once('error', (error) => {
  process.send?.({ type: 'startup-error', message: error.message });
  process.exitCode = 1;
  void pool.end().finally(() => process.exit(1));
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') {
    process.send?.({ type: 'startup-error', message: 'Could not determine the local test port.' });
    process.exit(1);
    return;
  }
  process.send?.({ type: 'ready', port: address.port });
});

async function shutdown() {
  if (stopping) return;
  stopping = true;
  const timeout = setTimeout(() => process.exit(1), 8_000);
  timeout.unref();
  io.close(async (error) => {
    try {
      await pool.end();
      clearTimeout(timeout);
      if (error) {
        console.error(`Okey test server shutdown failed: ${error.message}`);
        process.exit(1);
        return;
      }
      process.exit(0);
    } catch (shutdownError) {
      console.error(shutdownError);
      process.exit(1);
    }
  });
}

process.on('message', (message) => {
  if (message?.type === 'shutdown') void shutdown();
});
process.once('SIGTERM', () => void shutdown());
