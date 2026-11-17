import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

const STATUS_DOT_COLORS = {
  ok: colors.ok,
  warn: colors.warn,
  danger: colors.danger,
  neutral: colors.textSecondary,
};

export function AvatarWithStatus({
  initials,
  status = 'ok',
  size = 42,
  borderColor = colors.container,
}) {
  const dotColor = STATUS_DOT_COLORS[status] ?? colors.textSecondary;
  const dotSize = Math.round(size * 0.3);

  return (
    <View style={[styles.wrapper, { width: size, height: size }]}>
      <View
        style={[
          styles.circle,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
          },
        ]}
      >
        <Text style={[styles.initials, { fontSize: Math.round(size * 0.36) }]}>
          {initials}
        </Text>
      </View>
      <View
        style={[
          styles.dot,
          {
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: dotColor,
            borderColor,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'relative',
  },
  circle: {
    backgroundColor: colors.avatarBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    color: colors.primary,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  dot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    borderWidth: 2,
  },
});
