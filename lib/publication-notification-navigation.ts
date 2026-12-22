import type { SocialNotification } from '@workspace/api-client-react';

type Notice = Pick<SocialNotification, 'id' | 'kind' | 'actorId' | 'bookId' | 'bulletinId' | 'videoId' | 'chapterId' | 'commentId'>;
type Target = { pathname: '/authored-book/[id]' | '/bulletin/[id]' | '/people/[id]'; params: Record<string, string> };
const bookKinds = new Set(['chapter', 'book_like', 'book_comment', 'comment_reply']);

/** Never guess a replacement publication from ambiguous or missing references. */
export function publicationNotificationTarget(n: Notice): Target | null {
  if (n.kind === 'follow') {
    return n.actorId ? { pathname: '/people/[id]', params: { id: n.actorId } } : null;
  }
  if (n.kind === 'admin_publication') {
    if (n.videoId || Number(!!n.bookId) + Number(!!n.bulletinId) !== 1) return null;
    if (n.bulletinId) return { pathname: '/bulletin/[id]', params: { id: n.bulletinId } };
    if (n.bookId) return { pathname: '/authored-book/[id]', params: { id: n.bookId } };
  }
  if (!bookKinds.has(n.kind) || !n.bookId || n.bulletinId || n.videoId) return null;
  const params: Record<string, string> = { id: n.bookId };
  if (n.commentId) params.focusComment = n.commentId;
  if (n.chapterId) params.chapter = n.chapterId;
  return { pathname: '/authored-book/[id]', params };
}

/** PATCH rechecks server eligibility even when the cached notice is already read. */
export async function openPublicationNotification(n: Notice, actions: {
  isCurrentOwner: () => boolean;
  markRead: (id: string) => Promise<unknown>;
  refresh: () => void;
  navigate: (target: Target) => void;
}) {
  if (!actions.isCurrentOwner()) return 'owner-changed';
  const target = publicationNotificationTarget(n);
  if (!target) { actions.refresh(); return 'invalid'; }
  try {
    await actions.markRead(n.id);
  } catch (error) {
    if (actions.isCurrentOwner()) actions.refresh();
    throw error;
  }
  if (!actions.isCurrentOwner()) return 'owner-changed';
  actions.refresh();
  actions.navigate(target);
  return 'opened';
}
