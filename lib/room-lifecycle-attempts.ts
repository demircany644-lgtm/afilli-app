export type RoomLifecycleAction = 'close' | 'reopen' | 'archive';
export type RoomLifecycleAttempt = {
  owner: string; roomId: string; action: RoomLifecycleAction; reason: string; clientId: string;
};
export const isRoomLifecycleAction = (action: string): action is RoomLifecycleAction =>
  action === 'close' || action === 'reopen' || action === 'archive';

// Retain the identity of an uncertain request, not a second command for the same desired state.
export class RoomLifecycleAttempts {
  private attempts = new Map<string, RoomLifecycleAttempt>();
  private readonly createId: () => string;
  constructor(createId: () => string) { this.createId = createId; }
  private key(owner: string, roomId: string, action: RoomLifecycleAction) {
    return JSON.stringify([owner, roomId, action]);
  }
  get(owner: string, roomId: string, action: RoomLifecycleAction, reason = '') {
    const key = this.key(owner, roomId, action), previous = this.attempts.get(key), normalized = reason.trim();
    if (previous?.reason === normalized) return previous;
    const attempt = { owner, roomId, action, reason: normalized, clientId: this.createId() };
    this.attempts.set(key, attempt);
    return attempt;
  }
  reset(owner: string, roomId: string, action: RoomLifecycleAction) {
    this.attempts.delete(this.key(owner, roomId, action));
  }
  complete(attempt: RoomLifecycleAttempt) {
    if (this.attempts.get(this.key(attempt.owner, attempt.roomId, attempt.action))?.clientId === attempt.clientId)
      this.reset(attempt.owner, attempt.roomId, attempt.action);
  }
}
