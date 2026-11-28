import React from 'react';
import { Text, type TextProps } from 'react-native';
import { useTheme } from '@/hooks/useTheme';

type StyledNicknameProps = Omit<TextProps, 'children'> & {
  children: React.ReactNode;
  color?: string | null;
  effect?: string | null;
};

/** Applies account-owned Premium name styling without changing default text styles. */
export function StyledNickname({ children, color, effect, style, ...props }: StyledNicknameProps) {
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
  return (
    <Text {...props}
      style={[style, color && color !== 'default' && colors[color] ? { color: colors[color] } : null,
        emphasis ? { textShadowColor: emphasis, textShadowRadius: 4, textShadowOffset: { width: 0, height: 1 } } : null]}>
      {children}
    </Text>
  );
}
