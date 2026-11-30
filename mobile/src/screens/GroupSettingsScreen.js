import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ScreenHeader } from '../components';
import { HeartbeatIntervalSelector } from '../components/HeartbeatIntervalSelector';
import { colors } from '../theme/colors';

export function GroupSettingsScreen({
  groupName = 'Group Name',
  groupId,
  state,
  onDeleteGroup,
  heartbeat,
  onChangeInterval,
  onBack,
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  async function deleteGroup() {
    if (deleting || !onDeleteGroup) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await onDeleteGroup();
    } catch (cause) {
      setDeleteError(cause.message || 'Unable to delete the group.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <View style={styles.root}>
      <ScreenHeader title="Group Settings" onBack={onBack} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.sectionLabel}>Check-in schedule</Text>
        <View style={styles.card}>
          {heartbeat ? (
            <HeartbeatIntervalSelector
              heartbeat={heartbeat}
              onChangeInterval={onChangeInterval}
              started={!groupId || state === 'in_progress'}
            />
          ) : (
            <Text style={styles.mutedText}>
              Heartbeat schedule is unavailable while offline.
            </Text>
          )}
        </View>

        {onDeleteGroup ? (
          <>
            <Text style={styles.sectionLabel}>Danger zone</Text>
            <View style={styles.card}>
              {confirmDelete ? (
                <View style={styles.deleteConfirmation}>
                  <Text style={styles.confirmText}>
                    This ends monitoring and permanently removes {groupName}, its check-ins and alerts for everyone.
                  </Text>
                  {deleteError ? (
                    <Text accessibilityLiveRegion="polite" style={styles.errorText}>
                      {deleteError}
                    </Text>
                  ) : null}
                  <View style={styles.deleteActions}>
                    <Pressable
                      accessibilityRole="button"
                      disabled={deleting}
                      style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
                      onPress={() => setConfirmDelete(false)}
                    >
                      <Text style={styles.cancelBtnText}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={deleting}
                      style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}
                      onPress={deleteGroup}
                    >
                      <Text style={styles.deleteBtnText}>
                        {deleting ? 'Deleting…' : 'Delete permanently'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setDeleteError('');
                    setConfirmDelete(true);
                  }}
                  style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}
                >
                  <MaterialIcons name="delete-outline" size={20} color={colors.white} />
                  <Text style={styles.deleteBtnText}>Delete group</Text>
                </Pressable>
              )}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 28,
    gap: 12,
  },
  sectionLabel: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
    marginTop: 6,
  },
  card: {
    backgroundColor: colors.container,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: 14,
  },
  mutedText: {
    color: colors.textSecondary,
    fontSize: 14,
  },
  deleteConfirmation: {
    gap: 12,
  },
  confirmText: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  deleteActions: {
    flexDirection: 'row',
    gap: 10,
  },
  cancelBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.containerHi,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  cancelBtnText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  deleteBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.dangerBg,
    minHeight: 46,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  deleteBtnText: {
    color: colors.white,
    fontSize: 14,
    fontWeight: '600',
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
  },
  pressed: {
    opacity: 0.85,
  },
});
