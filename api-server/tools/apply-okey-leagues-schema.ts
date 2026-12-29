import { readFile } from 'node:fs/promises';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Okey league schema update');

const sql = await readFile(new URL('./okey-leagues.sql', import.meta.url), 'utf8');
const { pool } = await import('@workspace/db');
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(sql);
  await client.query('COMMIT');
  console.log('Okey league, VIP, and audit tables are ready in the development database.');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
