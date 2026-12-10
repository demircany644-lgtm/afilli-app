import { useRef, useState, type ReactNode } from 'react';
import { Feather } from '@expo/vector-icons';
import { View, type ViewStyle } from 'react-native';

type ReplySwipeProps = {
  children: ReactNode;
  onReply: () => void;
  disabled?: boolean;
  testID?: string;
  style?: ViewStyle;
  color?: string;
};

export function ReplySwipe({ children, onReply, disabled = false, testID, style, color = '#7B5720' }: ReplySwipeProps) {
  const gesture = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | null; fired: boolean } | null>(null);
  const [offset, setOffset] = useState(0);
  const stopTimer = () => {
    if (gesture.current?.timer) clearTimeout(gesture.current.timer);
    if (gesture.current) gesture.current.timer = null;
  };
  const replyOnce = () => {
    const current = gesture.current;
    if (!current || current.fired || disabled) return;
    current.fired = true;
    setOffset(0);
    onReply();
  };
  const onTouchStart = (event: { nativeEvent: { pageX: number; pageY: number } }) => {
    if (disabled) return;
    stopTimer();
    const current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, timer: null as ReturnType<typeof setTimeout> | null, fired: false };
    gesture.current = current;
    current.timer = setTimeout(replyOnce, 480);
  };
  const onTouchMove = (event: { nativeEvent: { pageX: number; pageY: number } }) => {
    const current = gesture.current;
    if (!current || disabled) return;
    const dx = event.nativeEvent.pageX - current.x;
    const dy = event.nativeEvent.pageY - current.y;
    if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
      stopTimer();
      setOffset(0);
      return;
    }
    if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    stopTimer();
    if (Math.abs(dx) >= 64) {
      replyOnce();
      return;
    }
    setOffset(Math.sign(dx) * Math.min(22, Math.round(Math.abs(dx) * 0.3)));
  };
  const finish = () => {
    stopTimer();
    gesture.current = null;
    setOffset(0);
  };

  return (
    <View
      testID={testID}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={finish}
      onTouchCancel={finish}
      style={[style, offset ? { transform: [{ translateX: offset }] } : undefined]}
    >
      {!!offset && (
        <View pointerEvents="none" style={{ position: 'absolute', top: '50%', left: offset > 0 ? -22 : undefined, right: offset < 0 ? -22 : undefined, zIndex: 1, marginTop: -8 }}>
          <Feather name="corner-up-left" size={16} color={color} />
        </View>
      )}
      {children}
    </View>
  );
}
