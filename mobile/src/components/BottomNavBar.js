import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

export function BottomNavBar({ items = [], activeKey, onSelect, bottomInset = 0 }) {
  return (
    <View
      style={[
        styles.bar,
        { paddingBottom: Math.max(12, bottomInset) },
      ]}
      accessibilityRole="tablist"
    >
      {items.map((item) => {
        const isActive = item.key === activeKey;
        const iconColor = isActive ? colors.textPrimary : colors.textSecondary;

        return (
          <Pressable
            key={item.key}
            onPress={() => onSelect?.(item.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
            accessibilityLabel={item.label}
            style={({ pressed }) => [
              styles.tab,
              pressed && styles.pressed,
            ]}
          >
            <View style={[styles.pill, isActive && styles.pillActive]}>
              {item.renderIcon ? item.renderIcon(iconColor, isActive) : null}
            </View>
            <Text
              style={[
                styles.label,
                isActive ? styles.labelActive : styles.labelInactive,
              ]}
              numberOfLines={1}
            >
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: colors.container,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    paddingTop: 10,
    paddingHorizontal: 16,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    gap: 4,
  },
  pressed: {
    opacity: 0.8,
  },
  pill: {
    width: 64,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillActive: {
    backgroundColor: colors.navPill,
     borderRadius: 25,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
  },
  labelActive: {
    color: colors.textPrimary,
  },
  labelInactive: {
    color: colors.textSecondary,
  },
});

