import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';
import { AvatarWithStatus } from './AvatarWithStatus';
import { AlertTriangleIcon } from './Icons';
import { getStatusBadgeLabel, StatusBadge } from './StatusBadge';

export function MemberListItem({
  name,
  initials,
  subtitle,
  recoveryNotice,
  badgeVariant = 'good',
  badgeLabel,
  stale = false,
  showBadge = true,
  showDivider = false,
  onPress,
}) {
  const rowContent = (
    <View style={styles.row}>
      <AvatarWithStatus initials={initials} size={42} />
      <View style={styles.info}>
        <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
          {name}
        </Text>
        <View style={styles.subtitleRow}>
          <Text
            style={[styles.subtitle, stale && styles.subtitleStale]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {subtitle}
          </Text>
          {stale ? <AlertTriangleIcon size={13} color={colors.warn} /> : null}
        </View>
        {recoveryNotice ? <Text style={styles.subtitle}>{recoveryNotice}</Text> : null}
      </View>
      {showBadge ? (
        <StatusBadge
          variant={badgeVariant}
          label={badgeLabel}
          accessible={!onPress}
        />
      ) : null}
    </View>
  );

  return (
    <View>
      {onPress ? (
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={[
            name,
            subtitle,
            stale && 'stale check-in',
            recoveryNotice,
            showBadge && getStatusBadgeLabel(badgeVariant, badgeLabel),
          ].filter(Boolean).join(', ')}
          accessibilityHint="Opens member details"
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
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  subtitle: {
    flexShrink: 1,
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

