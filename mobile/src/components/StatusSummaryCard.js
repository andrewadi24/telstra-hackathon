import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

const COUNT_COLORS = {
  ok: colors.ok,
  warn: colors.warn,
  white: colors.white,
};

export function StatusSummaryCard({
  count,
  label,
  icon,
  tone = 'default',
  countTone = 'ok',
  selected = false,
  onPress,
  style,
}) {
  const isDanger = tone === 'danger';
  const countColor = COUNT_COLORS[countTone] ?? colors.textPrimary;

  const content = (
    <>
      <View style={styles.topRow}>
        <Text style={[styles.count, { color: countColor }]}>{count}</Text>
        <View style={styles.iconSlot}>{icon}</View>
      </View>
      <Text
        style={[styles.label, isDanger && styles.dangerLabel]}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {label}
      </Text>
    </>
  );

  const cardStyle = [
    styles.card,
    isDanger ? styles.dangerCard : styles.defaultCard,
    selected && (isDanger ? styles.selectedDanger : styles.selectedDefault),
    style,
  ];

  if (!onPress) {
    return (
      <View
        style={cardStyle}
        accessible
        accessibilityLabel={`${count} ${label}`}
      >
        {content}
      </View>
    );
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${count} ${label}${selected ? ', selected filter' : ''}`}
      style={({ pressed }) => [
        ...cardStyle,
        pressed && styles.pressed,
      ]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 14,
    minHeight: 88,
    justifyContent: 'space-between',
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  defaultCard: {
    backgroundColor: colors.container,
  },
  dangerCard: {
    backgroundColor: colors.dangerBg,
  },
  selectedDefault: {
    borderColor: colors.primary,
  },
  selectedDanger: {
    borderColor: colors.danger,
  },
  pressed: {
    opacity: 0.85,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  count: {
    fontSize: 26,
    fontWeight: '700',
    lineHeight: 30,
  },
  iconSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: '500',
  },
  dangerLabel: {
    color: colors.white,
  },
});

