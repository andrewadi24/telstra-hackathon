import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';
import { AlertTriangleIcon, NoSignalIcon, OffRouteIcon, SignalBarsIcon } from './Icons';

const BADGE_CONFIG = {
  off_route: {
    label: 'Off route',
    bg: colors.dangerBg,
    fg: colors.white,
    renderIcon: (fg) => <OffRouteIcon size={13} color={fg} />,
  },
  no_signal: {
    label: 'Unreachable',
    bg: colors.dangerBg,
    fg: colors.white,
    renderIcon: (fg) => <NoSignalIcon size={13} color={fg} />,
  },
  no_signal_warning: {
    label: 'No signal',
    bg: colors.warnBadgeBg,
    fg: colors.warn,
    renderIcon: (fg) => <NoSignalIcon size={13} color={fg} />,
  },
  low_battery: {
    label: 'Low battery',
    bg: colors.warnBadgeBg,
    fg: colors.warn,
    renderIcon: (fg) => <AlertTriangleIcon size={13} color={fg} />,
  },
  weak: {
    label: 'Weak',
    bg: colors.warnBadgeBg,
    fg: colors.warn,
    renderIcon: (fg) => (
      <SignalBarsIcon size={13} strength={2} activeColor={fg} inactiveColor="#8A6B2F" />
    ),
  },
  fair: {
    label: 'Fair',
    bg: colors.fairBadgeBg,
    fg: colors.fairText,
    renderIcon: (fg) => (
      <SignalBarsIcon size={13} strength={3} activeColor={fg} inactiveColor="#646C67" />
    ),
  },
  good: {
    label: 'Good',
    bg: colors.okBadgeBg,
    fg: colors.ok,
    renderIcon: (fg) => (
      <SignalBarsIcon size={13} strength={4} activeColor={fg} inactiveColor="#2F6E4E" />
    ),
  },
};

BADGE_CONFIG.unavailable = {
  label: 'Unavailable',
  bg: colors.fairBadgeBg,
  fg: colors.fairText,
  renderIcon: (fg) => (
    <SignalBarsIcon size={13} strength={0} activeColor={fg} inactiveColor="#646C67" />
  ),
};

export function getStatusBadgeLabel(variant, label) {
  return label ?? BADGE_CONFIG[variant]?.label ?? BADGE_CONFIG.good.label;
}

export function StatusBadge({ variant = 'good', label, onPress, style, accessible = true }) {
  const config = BADGE_CONFIG[variant] ?? BADGE_CONFIG.good;
  const displayLabel = getStatusBadgeLabel(variant, label);

  const content = (
    <>
      {config.renderIcon(config.fg)}
      <Text style={[styles.text, { color: config.fg }]} numberOfLines={1}>
        {displayLabel}
      </Text>
    </>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`${displayLabel}, view status details`}
        style={({ pressed }) => [
          styles.badge,
          { backgroundColor: config.bg },
          pressed && styles.pressed,
          style,
        ]}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View
      style={[styles.badge, { backgroundColor: config.bg }, style]}
      accessible={accessible}
      accessibilityElementsHidden={!accessible}
      importantForAccessibility={accessible ? 'auto' : 'no-hide-descendants'}
      accessibilityLabel={displayLabel}
    >
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  pressed: {
    opacity: 0.8,
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.1,
  },
});
