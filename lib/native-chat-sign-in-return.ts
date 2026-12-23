export type NativeChatSignInReturnTarget =
  | '/android-web-chat'
  | '/android-web-chat?from=messages';

const allowedTargets: readonly NativeChatSignInReturnTarget[] = [
  '/android-web-chat',
  '/android-web-chat?from=messages',
];

export function resolveNativeChatSignInReturnTarget(value: unknown): NativeChatSignInReturnTarget | null {
  return typeof value === 'string' && allowedTargets.includes(value as NativeChatSignInReturnTarget)
    ? value as NativeChatSignInReturnTarget
    : null;
}
