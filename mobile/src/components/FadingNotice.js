import { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { colors } from '../theme/colors';

const FADE_IN_MS = 200;
const SHOWN_MS = 2500;
const FADE_OUT_MS = 600;

// A short confirmation over the screen: fades in, stays a moment, fades out, then calls onDone.
// Keep onDone the same function between renders (useCallback), or the timing starts again.
export function FadingNotice({ message, onDone }) {
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.sequence([
      Animated.timing(opacity, { toValue: 1, duration: FADE_IN_MS, useNativeDriver: true }),
      Animated.delay(SHOWN_MS),
      Animated.timing(opacity, { toValue: 0, duration: FADE_OUT_MS, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => { if (finished) onDone(); });
    return () => animation.stop();
  }, [opacity, onDone]);

  return (
    <Animated.View pointerEvents="none" accessibilityLiveRegion="polite" style={[styles.badge, { opacity }]}>
      <MaterialIcons name="check-circle" size={20} color={colors.ok} accessible={false} />
      <Text style={styles.text}>{message}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  badge: { position: 'absolute', bottom: 16, alignSelf: 'center', flexDirection: 'row', alignItems: 'center',
    gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 24, backgroundColor: colors.okBadgeBg },
  text: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
});
