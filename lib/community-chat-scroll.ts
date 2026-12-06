export type CommunityChatScrollIntent = 'initial' | 'follow-latest' | 'stay';

export function getCommunityChatScrollIntent(
  previousSequence: string | null,
  nextSequence: string,
  isAtBottom: boolean,
  senderId: string,
  ownerId: string,
): CommunityChatScrollIntent {
  if (previousSequence === null) return 'initial';
  if (BigInt(nextSequence) <= BigInt(previousSequence)) return 'stay';
  return isAtBottom || senderId === ownerId ? 'follow-latest' : 'stay';
}
