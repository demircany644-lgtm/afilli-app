import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Afilli wallet schema setup');

const client = await pool.connect();
try {
  await client.query(await readFile(new URL('./wallet.sql', import.meta.url), 'utf8'));
  const result = await client.query(`SELECT
    to_regclass('afilli_wallets') IS NOT NULL
    AND to_regclass('afilli_wallet_ledger') IS NOT NULL
    AND to_regclass('afilli_wallet_owned_items') IS NOT NULL
    AND to_regclass('afilli_wallet_transfers') IS NOT NULL
    AND to_regclass('afilli_coin_credit_requests') IS NOT NULL
    AND to_regclass('afilli_wallet_transfer_corrections') IS NOT NULL
    AND to_regclass('afilli_root_treasury') IS NOT NULL
    AND to_regclass('afilli_root_treasury_ledger') IS NOT NULL AS ok`);
  if (!result.rows[0]?.ok) throw new Error('Wallet schema verification failed.');
  console.log('Development wallet, Coin request, transfer, and Root Admin treasury tables verified; existing account and content records were not changed.');
} finally {
  client.release();
  await pool.end();
}
