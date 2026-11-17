import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';
import { NoSignalIcon, OffRouteIcon, SignalBarsIcon } from './Icons';

const BADGE_CONFIG = {
  off_route: {
    label: 'Off route',
    bg: colors.dangerBg,
    fg: colors.white,
    renderIcon: (fg) => <OffRouteIcon size={13} color={fg} markColor={colors.dangerBg} />,
  },
  no_signal: {
    label: 'No signal',
    bg: colors.dangerBg,
    fg: colors.white,
    renderIcon: (fg) => <NoSignalIcon size={13} color={fg} />,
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

export function StatusBadge({ variant = 'good', label, style }) {
  const config = BADGE_CONFIG[variant] ?? BADGE_CONFIG.good;
  const displayLabel = label ?? config.label;

  return (
    <View
      style={[styles.badge, { backgroundColor: config.bg }, style]}
      accessible
      accessibilityLabel={displayLabel}
    >
      {config.renderIcon(config.fg)}
      <Text style={[styles.text, { color: config.fg }]} numberOfLines={1}>
        {displayLabel}
      </Text>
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
  text: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.1,
  },
});

