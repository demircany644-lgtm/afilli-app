import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { QueryClient, QueryObserver } from '@tanstack/react-query';

const premium = await readFile(new URL('../app/premium.tsx', import.meta.url), 'utf8');

test('appearance preferences and purchased writer badges use the signed-in profile, not wallet APIs', () => {
  assert.match(premium, /queryKey: scoped\(getGetMyProfileQueryKey\(\), userId\)/);
  assert.match(premium, /purchasedWriterBadges = ownProfile\?\.purchasedWriterBadges/);
  assert.doesNotMatch(premium, /useGetWallet|walletCatalog|wallet\.data|wallet\.refetch/);
});

test('failed profile refresh retains acquired badge history without crossing accounts', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = (owner) => ['getMyProfile', { as: owner }];
  const original = { purchasedWriterBadges: ['writer'] };
  client.setQueryData(key('reader-a'), original);
  client.setQueryData(key('reader-b'), { purchasedWriterBadges: [] });
  await assert.rejects(client.fetchQuery({
    queryKey: key('reader-a'), staleTime: 0,
    queryFn: async () => { throw new Error('offline'); },
  }));
  assert.deepEqual(client.getQueryData(key('reader-a')), original);
  assert.deepEqual(client.getQueryData(key('reader-b')).purchasedWriterBadges, []);
  client.clear();
});

test('late ownership responses for an old session never replace the active account', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const pending = new Map();
  const key = (userId) => ['getMyProfile', { as: userId }];
  const options = (userId) => ({
    enabled: false, queryKey: key(userId),
    queryFn: () => new Promise((resolve) => pending.set(userId, resolve)),
  });
  const observer = new QueryObserver(client, options('reader-a'));
  const unsubscribe = observer.subscribe(() => {});
  const oldRefresh = observer.refetch();
  observer.setOptions(options('reader-b'));
  const newRefresh = observer.refetch();
  const active = { purchasedWriterBadges: ['popular'] };
  pending.get('reader-b')(active);
  await newRefresh;
  pending.get('reader-a')({ balance: 7, ownedItems: ['profile_frame_gold'] });
  await oldRefresh;
  assert.deepEqual(observer.getCurrentResult().data, active);
  unsubscribe();
  client.clear();
});
