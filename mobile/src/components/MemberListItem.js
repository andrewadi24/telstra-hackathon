import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';
import { AvatarWithStatus } from './AvatarWithStatus';
import { StatusBadge } from './StatusBadge';

export function MemberListItem({
  name,
  initials,
  avatarStatus = 'ok',
  subtitle,
  badgeVariant = 'good',
  badgeLabel,
  stale = false,
  showDivider = false,
  onPress,
}) {
  const rowContent = (
    <View style={styles.row}>
      <AvatarWithStatus
        initials={initials}
        status={avatarStatus}
        size={42}
        borderColor={colors.container}
      />
      <View style={styles.info}>
        <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
          {name}
        </Text>
        <Text
          style={[styles.subtitle, stale && styles.subtitleStale]}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {subtitle}
        </Text>
      </View>
      <StatusBadge variant={badgeVariant} label={badgeLabel} />
    </View>
  );

  return (
    <View>
      {onPress ? (
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={`${name}, ${subtitle}${stale ? ', stale check-in' : ''}`}
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          {rowContent}
        </Pressable>
      ) : (
        rowContent
      )}
      {showDivider ? <View style={styles.divider} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 70,
    gap: 14,
  },
  pressed: {
    backgroundColor: colors.containerHi,
  },
  info: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  name: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  subtitleStale: {
    color: colors.warn,
    fontWeight: '500',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginHorizontal: 16,
  },
});

