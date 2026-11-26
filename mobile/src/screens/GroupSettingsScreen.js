import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useState } from 'react';
import {
  Pressable,
  ScrollView,
  Share,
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
  joinCode,
  state,
  onStartTrip,
  onEndTrip,
  onDeleteGroup,
  heartbeat,
  onChangeInterval,
  members = [],
  onBack,
}) {
  const [sharedRecently, setSharedRecently] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const leader = members.find((m) => m.isLeader);

  async function handleShareCode() {
    if (!joinCode) return;
    try {
      await Share.share({
        message: `Join "${groupName}" with group code: ${joinCode}`,
      });
      setSharedRecently(true);
      setTimeout(() => setSharedRecently(false), 2500);
    } catch {
      // User dismissed share sheet.
    }
  }

  async function startTrip() {
    if (starting || !onStartTrip) return;
    setStarting(true);
    setStartError('');
    try {
      await onStartTrip();
    } catch (cause) {
      setStartError(cause.message || 'Unable to start the trip.');
    } finally {
      setStarting(false);
    }
  }

  async function endTrip() {
    if (ending || !onEndTrip) return;
    setEnding(true);
    setEndError('');
    try {
      await onEndTrip();
      setConfirmEnd(false);
    } catch (cause) {
      setEndError(cause.message || 'Unable to end the trip.');
    } finally {
      setEnding(false);
    }
  }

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

        <Text style={styles.sectionLabel}>Trip & Group details</Text>
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Group name</Text>
            <Text style={styles.rowValue} numberOfLines={1}>
              {groupName}
            </Text>
          </View>
          <View style={styles.divider} />
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Trip status</Text>
            <Text style={styles.rowValue}>
              {state === 'ended' ? 'Trip ended' : state === 'in_progress' ? 'Trip started' : 'Not started'}
            </Text>
          </View>
          {leader ? (
            <>
              <View style={styles.divider} />
              <View style={styles.row}>
                <Text style={styles.rowLabel}>Trip leader</Text>
                <Text style={styles.rowValue} numberOfLines={1}>
                  {leader.name}
                </Text>
              </View>
            </>
          ) : null}
          <View style={styles.divider} />
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Members</Text>
            <Text style={styles.rowValue}>{members.length}</Text>
          </View>
          {joinCode ? (
            <>
              <View style={styles.divider} />
              <View style={styles.row}>
                <View style={styles.codeCol}>
                  <Text style={styles.rowLabel}>Group code</Text>
                  <Text style={styles.codeValue}>{joinCode}</Text>
                </View>
                <Pressable
                  onPress={handleShareCode}
                  accessibilityRole="button"
                  accessibilityLabel="Share group code"
                  style={({ pressed }) => [styles.shareBtn, pressed && styles.pressed]}
                >
                  <MaterialIcons name="share" size={16} color={colors.surface} />
                  <Text style={styles.shareBtnText}>
                    {sharedRecently ? 'Shared' : 'Share code'}
                  </Text>
                </Pressable>
              </View>
            </>
          ) : null}

          {onStartTrip ? (
            <View style={styles.actionBlock}>
              <Pressable
                accessibilityRole="button"
                disabled={starting || confirmDelete}
                onPress={startTrip}
                style={({ pressed }) => [styles.startBtn, pressed && styles.pressed]}
              >
                <Text style={styles.startBtnText}>
                  {starting ? 'Starting…' : 'Start trip'}
                </Text>
              </Pressable>
              {startError ? <Text style={styles.errorText}>{startError}</Text> : null}
            </View>
          ) : null}

          {onEndTrip ? (
            <View style={styles.actionBlock}>
              {confirmEnd ? (
                <View style={styles.deleteConfirmation}>
                  <Text style={styles.confirmText}>
                    End the trip only when everyone is back. Check-ins and alerts stop for the whole group, and the trip cannot be restarted.
                  </Text>
                  {endError ? (
                    <Text accessibilityLiveRegion="polite" style={styles.errorText}>
                      {endError}
                    </Text>
                  ) : null}
                  <View style={styles.deleteActions}>
                    <Pressable
                      accessibilityRole="button"
                      disabled={ending}
                      style={({ pressed }) => [styles.cancelBtn, pressed && styles.pressed]}
                      onPress={() => setConfirmEnd(false)}
                    >
                      <Text style={styles.cancelBtnText}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={ending}
                      style={({ pressed }) => [styles.deleteBtn, pressed && styles.pressed]}
                      onPress={endTrip}
                    >
                      <Text style={styles.deleteBtnText}>
                        {ending ? 'Ending…' : 'End for everyone'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  disabled={confirmDelete}
                  onPress={() => {
                    setEndError('');
                    setConfirmEnd(true);
                  }}
                  style={({ pressed }) => [styles.startBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.startBtnText}>End trip</Text>
                </Pressable>
              )}
            </View>
          ) : null}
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
                  disabled={starting}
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
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: 12,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginVertical: 4,
  },
  rowLabel: {
    color: colors.textSecondary,
    fontSize: 14,
  },
  rowValue: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  codeCol: {
    gap: 2,
  },
  codeValue: {
    color: colors.primary,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: 12,
  },
  shareBtnText: {
    color: colors.surface,
    fontSize: 13,
    fontWeight: '600',
  },
  actionBlock: {
    marginTop: 12,
    gap: 8,
  },
  startBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.navPill,
    minHeight: 46,
    borderRadius: 12,
    paddingHorizontal: 16,
  },
  startBtnText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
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
