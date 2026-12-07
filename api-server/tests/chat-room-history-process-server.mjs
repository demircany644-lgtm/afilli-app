// Mount the real API routes without starting unrelated recurring jobs.
import app from '../src/app.ts';
import { pool } from '@workspace/db';

const port = Number(process.env.CHAT_ROOM_HISTORY_TEST_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('A dedicated room-history test port is required.');
}

const server = app.listen(port, '127.0.0.1', () => {
  process.stdout.write(`READY ${port}\n`);
});

server.on('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});

const shutdown = () => {
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
