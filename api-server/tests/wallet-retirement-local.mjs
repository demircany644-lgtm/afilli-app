import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import walletRouter from '../src/routes/wallet.ts';
import adminWalletRouter from '../src/routes/admin-wallets.ts';
import adminTreasuryRouter from '../src/routes/admin-treasury.ts';
import premiumRouter from '../src/routes/premium.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Coin retirement route tests cannot run in production');

const app = express();
app.use(express.json());
app.use(walletRouter, adminWalletRouter, adminTreasuryRouter, premiumRouter);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
const base = `http://127.0.0.1:${address.port}`;
const cases = [
  ['GET', '/wallet/catalog'],
  ['GET', '/wallet/me?offset=0'],
  ['POST', '/wallet/daily-reward'],
  ['POST', '/wallet/purchase'],
  ['POST', '/wallet/coin-credit-requests'],
  ['GET', '/wallet/transfers/notifications'],
  ['POST', '/wallet/transfers'],
  ['GET', '/admin/wallets'],
  ['POST', '/admin/wallets/synthetic-user/adjust'],
  ['GET', '/admin/wallet-coin-requests'],
  ['POST', '/admin/wallet-coin-requests/00000000-0000-0000-0000-000000000001/approve'],
  ['GET', '/admin/wallet-transfers'],
  ['POST', '/admin/wallet-transfers/00000000-0000-0000-0000-000000000001/correct'],
  ['GET', '/admin/coin-premium-purchases'],
  ['GET', '/admin/treasury'],
  ['POST', '/admin/treasury/adjust'],
  ['POST', '/admin/treasury/transfers'],
  ['POST', '/premium/coin-pass/purchase'],
];

try {
  for (const [method, path] of cases) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: '{}' }),
    });
    const payload = await response.json();
    assert.equal(response.status, 410, `${method} ${path} must be retired without authentication`);
    assert.equal(payload.code, 'COIN_FEATURE_RETIRED', `${method} ${path} must have a stable retirement code`);
    assert.match(payload.error, /kullanımdan kaldırıldı/i);
  }
  console.log(`PASS ${cases.length} synthetic API route checks: wallet, transfers, rewards, admin reserve, and Coin Premium writes return 410 without reading or changing account data.`);
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
