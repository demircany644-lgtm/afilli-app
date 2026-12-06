import type { CommunityChatMessage } from '@workspace/api-client-react';

export function mergeCommunityChatChanges(
  currentPageItems: CommunityChatMessage[],
  olderRows: CommunityChatMessage[],
  changes: CommunityChatMessage[],
  currentNextCursor: string | null,
): { items: CommunityChatMessage[]; nextCursor: string | null; olderRows: CommunityChatMessage[] } {
  const clearEvent = changes
    .filter((item) => item.type === 'system')
    .sort((a, b) => {
      const left = BigInt(a.sequence), right = BigInt(b.sequence);
      return left === right ? 0 : left > right ? -1 : 1;
    })[0];
  if (clearEvent) {
    const clearSequence = BigInt(clearEvent.sequence);
    const afterClear = new Map<string, CommunityChatMessage>();
    for (const item of [...currentPageItems, ...olderRows, ...changes]) {
      if (item.id === clearEvent.id || (item.type !== 'system' && BigInt(item.sequence) > clearSequence)) {
        afterClear.set(item.id, item);
      }
    }
    const sortedAfterClear = [...afterClear.values()].sort((a, b) => {
      const left = BigInt(a.sequence), right = BigInt(b.sequence);
      return left === right ? 0 : left > right ? -1 : 1;
    });
    const items = sortedAfterClear.slice(0, 50);
    const nextCursor = sortedAfterClear.length > 50
      ? items[49]?.sequence ?? null
      : currentNextCursor && BigInt(currentNextCursor) > clearSequence ? currentNextCursor : null;
    return { items, nextCursor, olderRows: sortedAfterClear.slice(50) };
  }

  const itemsById = new Map(currentPageItems.map((item) => [item.id, item]));
  const newestSequence = currentPageItems.reduce(
    (newest, item) => BigInt(item.sequence) > newest ? BigInt(item.sequence) : newest,
    0n,
  );

  for (const item of changes) {
    if (itemsById.has(item.id) || BigInt(item.sequence) > newestSequence) {
      itemsById.set(item.id, item);
    }
  }

  const sorted = [...itemsById.values()].sort((a, b) => {
    const left = BigInt(a.sequence), right = BigInt(b.sequence);
    return left === right ? 0 : left > right ? -1 : 1;
  });
  const changedById = new Map(changes.map((item) => [item.id, item]));
  const latestItems = sorted.slice(0, 50);
  const latestIds = new Set(latestItems.map((item) => item.id));
  const olderById = new Map<string, CommunityChatMessage>();

  for (const item of olderRows) {
    if (!latestIds.has(item.id)) olderById.set(item.id, changedById.get(item.id) ?? item);
  }
  for (const item of currentPageItems) {
    if (!latestIds.has(item.id)) olderById.set(item.id, changedById.get(item.id) ?? item);
  }
  const sortedOlderRows = [...olderById.values()].sort((a, b) => {
    const left = BigInt(a.sequence), right = BigInt(b.sequence);
    return left === right ? 0 : left > right ? -1 : 1;
  });

  return {
    items: latestItems,
    nextCursor: sorted.length > 50 ? sorted[49]?.sequence ?? currentNextCursor : currentNextCursor,
    olderRows: sortedOlderRows,
  };
}
