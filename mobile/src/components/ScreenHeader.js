import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';
import { BackArrowIcon } from './Icons';

export function ScreenHeader({ title, onBack, rightAction, style }) {
  return (
    <View style={[styles.container, style]}>
      <View style={styles.leftGroup}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            hitSlop={6}
            style={({ pressed }) => [
              styles.backButton,
              pressed && styles.pressed,
            ]}
          >
            <BackArrowIcon size={20} color={colors.textPrimary} />
          </Pressable>
        ) : null}
        <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
          {title}
        </Text>
      </View>
      {rightAction ? <View style={styles.rightGroup}>{rightAction}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
  },
  leftGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: -10,
  },
  pressed: {
    backgroundColor: colors.containerHi,
  },
  title: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: 0.1,
  },
  rightGroup: {
    marginLeft: 12,
  },
});

