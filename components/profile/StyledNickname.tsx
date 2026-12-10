import React from 'react';
import { Text, type TextProps } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import type { StaffIdentity } from '@workspace/api-client-react';

type StyledNicknameProps = Omit<TextProps, 'children'> & {
  children: React.ReactNode;
  color?: string | null;
  effect?: string | null;
  staff?: StaffIdentity | null;
  usernameColor?: string | null;
  nicknameColorOverride?: string | null;
};

/** Applies account-owned Premium name styling without changing default text styles. */
export function StyledNickname({ children, color, effect, staff, usernameColor, nicknameColorOverride, style, ...props }: StyledNicknameProps) {
  const { light: L, social: S } = useTheme();
  const colors: Record<string, string> = {
    gold: L.gold,
    wine: S.foilDeep,
    rose: S.igPink,
    violet: S.igPurple,
  };
  const effects: Record<string, string> = {
    gold: S.foilMid,
    rose: S.igPink,
    violet: S.igPurple,
  };
  const emphasis = effect && effect !== 'none' ? effects[effect] : null;
  const roleColor = nicknameColorOverride ?? staff?.color ?? usernameColor ?? null;
  return (
    <Text {...props}
      style={[style, roleColor ? { color: roleColor } : color && color !== 'default' && colors[color] ? { color: colors[color] } : null,
        !staff && !usernameColor && emphasis ? { textShadowColor: emphasis, textShadowRadius: 4, textShadowOffset: { width: 0, height: 1 } } : null]}>
      {staff ? <Text>@</Text> : null}{children}
      {staff ? <Text style={{ color: staff.badgeTextColor, backgroundColor: staff.color, fontSize: 9, fontWeight: '700' }}>{` ${staff.label} `}</Text> : null}
    </Text>
  );
}
