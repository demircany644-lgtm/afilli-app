import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { QueryClient, QueryObserver } from '@tanstack/react-query';

const premium = await readFile(new URL('../app/premium.tsx', import.meta.url), 'utf8');

test('previous appearance ownership still refreshes with account-scoped, read-only queries', () => {
  assert.match(premium, /const ownedItems = new Set\(wallet\.data\?\.ownedItems \?\? \[\]\)/);
  assert.match(premium, /queryKey: scoped\(getGetWalletMeQueryKey\(\{ offset: 0 \}\), userId\)/);
  assert.match(premium, /refetchInterval: focusedForeground \? 30_000 : false/);
  assert.match(premium, /void Promise\.all\(\[wallet\.refetch\(\), account\.refetch\(\)\]\)/);
  assert.match(premium, /Son doğrulanmış bilgiler korunuyor/);
});

test('failed ownership refresh retains last verified entitlements without crossing accounts', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = (owner) => ['getWalletMe', { offset: 0 }, { as: owner }];
  const original = { balance: 7, ownedItems: ['profile_frame_gold'] };
  client.setQueryData(key('reader-a'), original);
  client.setQueryData(key('reader-b'), { balance: 91, ownedItems: [] });
  await assert.rejects(client.fetchQuery({
    queryKey: key('reader-a'), staleTime: 0,
    queryFn: async () => { throw new Error('offline'); },
  }));
  assert.deepEqual(client.getQueryData(key('reader-a')), original);
  assert.deepEqual(client.getQueryData(key('reader-b')).ownedItems, []);
  client.clear();
});

test('late ownership responses for an old session never replace the active account', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const pending = new Map();
  const key = (userId) => ['getWalletMe', { offset: 0 }, { as: userId }];
  const options = (userId) => ({
    enabled: false, queryKey: key(userId),
    queryFn: () => new Promise((resolve) => pending.set(userId, resolve)),
  });
  const observer = new QueryObserver(client, options('reader-a'));
  const unsubscribe = observer.subscribe(() => {});
  const oldRefresh = observer.refetch();
  observer.setOptions(options('reader-b'));
  const newRefresh = observer.refetch();
  const active = { balance: 91, ownedItems: ['profile_frame_rose'] };
  pending.get('reader-b')(active);
  await newRefresh;
  pending.get('reader-a')({ balance: 7, ownedItems: ['profile_frame_gold'] });
  await oldRefresh;
  assert.deepEqual(observer.getCurrentResult().data, active);
  unsubscribe();
  client.clear();
});
