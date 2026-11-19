import { Pressable, StyleSheet, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { GroupsIcon, ScreenHeader } from '../components';
import { colors } from '../theme/colors';

export function GroupListScreen({ groupName = 'Group Name', memberCount, onOpenGroup }) {
  return (
    <View>
      <ScreenHeader title="Groups" />
      <Pressable accessibilityRole="button" accessibilityHint="Opens the group member list"
        onPress={onOpenGroup} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        <GroupsIcon color={colors.primary} />
        <View style={styles.info}>
          <Text style={styles.name}>{groupName}</Text>
          {memberCount != null && (
            <Text style={styles.count}>{memberCount} {memberCount === 1 ? 'member' : 'members'}</Text>
          )}
        </View>
        <MaterialIcons name="chevron-right" size={24} color={colors.textSecondary} accessible={false} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 16,
    padding: 16, borderRadius: 16, backgroundColor: colors.container },
  pressed: { backgroundColor: colors.containerHi },
  info: { flex: 1, gap: 4 },
  name: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
  count: { color: colors.textSecondary, fontSize: 13 },
});
