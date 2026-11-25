import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  MemberListItem,
  MemberStatusSheet,
  ScreenHeader,
  SignalBarsIcon,
  StatusSummaryCard,
} from '../components';
import { colors } from '../theme/colors';
import { HeartbeatIntervalSelector } from '../components/HeartbeatIntervalSelector';

export const DUMMY_MEMBERS = [
  {
    id: '1',
    name: 'Sam Lee',
    initials: 'SL',
    avatarStatus: 'danger',
    subtitle: '18 min ago · 2.4 km NE',
    lat: -37.7982,
    lng: 144.9814,
    badgeVariant: 'no_signal',
    summaryGroup: 'danger',
  },
  {
    id: '2',
    name: 'Priya Nair',
    initials: 'PN',
    avatarStatus: 'danger',
    subtitle: '22 min ago · 620 m NW',
    lat: -37.8091,
    lng: 144.9582,
    badgeVariant: 'no_signal',
    summaryGroup: 'danger',
  },
  {
    id: '3',
    name: 'Josh Tan',
    initials: 'JT',
    avatarStatus: 'warn',
    subtitle: '3 min ago · 350 m N',
    lat: -37.8105,
    lng: 144.9631,
    badgeVariant: 'weak',
    summaryGroup: 'warn',
  },
  {
    id: '4',
    name: 'Andrew (you)',
    initials: 'AM',
    avatarStatus: 'ok',
    subtitle: 'Just now · Current location',
    lat: -37.8136,
    lng: 144.9631,
    badgeVariant: 'good',
    summaryGroup: 'ok',
    isSelf: true,
    isLeader: true,
  },
  {
    id: '5',
    name: 'Mia Chen',
    initials: 'MC',
    avatarStatus: 'ok',
    subtitle: '20 min ago · 410 m SW',
    lat: -37.8162,
    lng: 144.9598,
    badgeVariant: 'fair',
    summaryGroup: 'ok',
  },
  {
    id: '6',
    name: "Liam O'Brien",
    initials: 'LO',
    avatarStatus: 'ok',
    subtitle: '2 min ago · 120 m E',
    lat: -37.8136,
    lng: 144.9645,
    badgeVariant: 'good',
    summaryGroup: 'ok',
  },
  {
    id: '7',
    name: 'Hana Sato',
    initials: 'HS',
    avatarStatus: 'ok',
    subtitle: '4 min ago · 180 m S',
    lat: -37.8152,
    lng: 144.9631,
    badgeVariant: 'good',
    summaryGroup: 'ok',
  },
];

const STALE_MINUTES = 10;

const STATUS_PRIORITY = {
  off_route: 0,
  no_signal: 0,
  weak: 1,
  fair: 2,
  good: 2,
};

function getLastSeenMinutes(member) {
  if (typeof member.lastSeenMinutes === 'number') {
    return member.lastSeenMinutes;
  }
  // for dummy data
  const text = member.subtitle ?? '';
  if (/just now/i.test(text)) return 0;
  const match = text.match(/(\d+)\s*min/i);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function isSelfMember(member) {
  return Boolean(member.isSelf) || /\(you\)\s*$/i.test(member.name ?? '');
}

function formatListSubtitle(member) {
  const timeText =
    typeof member.lastSeenMinutes === 'number'
      ? member.lastSeenMinutes > 0
        ? `${member.lastSeenMinutes} min ago`
        : 'Just now'
      : (member.subtitle ?? '').split('·')[0].trim();
  return member.isLeader && timeText ? `Trip leader · ${timeText}` : timeText;
}

export function sortMembers(members) {
  return [...members].sort((a, b) => {
    const priorityDiff =
      (STATUS_PRIORITY[a.badgeVariant] ?? 99) - (STATUS_PRIORITY[b.badgeVariant] ?? 99);
    if (priorityDiff !== 0) return priorityDiff;

    const tier = STATUS_PRIORITY[a.badgeVariant] ?? 99;
    if (tier < 2) {
      // Surface the longest-unreachable alert member first.
      const stalenessDiff = getLastSeenMinutes(b) - getLastSeenMinutes(a);
      if (stalenessDiff !== 0) return stalenessDiff;
    } else {
      // Pin the current user first among connected members, then stalest check-in first.
      const selfDiff = Number(isSelfMember(b)) - Number(isSelfMember(a));
      if (selfDiff !== 0) return selfDiff;

      const stalenessDiff = getLastSeenMinutes(b) - getLastSeenMinutes(a);
      if (stalenessDiff !== 0) return stalenessDiff;
    }

    return (a.name ?? '').localeCompare(b.name ?? '');
  });
}

export function GroupDetailScreen({
  groupName = 'Group Name',
  groupId,
  joinCode,
  state,
  onStartTrip,
  onEndTrip,
  onDeleteGroup,
  heartbeat,
  onChangeInterval,
  members = DUMMY_MEMBERS,
  loading = false,
  error = null,
  onRetry,
  onBack,
  onMemberPress,
  onPingMember,
  setupMissing = 0,
  onOpenSetup,
}) {
  const [statusFilter, setStatusFilter] = useState(null);
  const [selectedMember, setSelectedMember] = useState(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  async function startTrip() {
    if (starting) return;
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
    if (ending) return;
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
    if (deleting) return;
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

  const counts = useMemo(() => {
    return members.reduce(
      (acc, member) => {
        if (member.summaryGroup === 'danger') acc.danger += 1;
        else if (member.summaryGroup === 'warn') acc.warn += 1;
        else acc.ok += 1;
        return acc;
      },
      { ok: 0, warn: 0, danger: 0 }
    );
  }, [members]);

  const visibleMembers = useMemo(() => {
    const filtered = statusFilter
      ? members.filter((member) => member.summaryGroup === statusFilter)
      : members;
    return sortMembers(filtered);
  }, [members, statusFilter]);

  const toggleFilter = (group) => {
    setStatusFilter((prev) => (prev === group ? null : group));
  };

  return (
    <View style={styles.root}>
      <ScreenHeader title={groupName} onBack={onBack} />

      {loading ? (
          <View style={styles.stateContainer}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.stateSubtitle}>Loading group members...</Text>
          </View>
        ) : error ? (
          <View style={styles.stateContainer}>
            <AlertTriangleIcon size={32} color={colors.danger} markColor={colors.surface} />
            <Text style={styles.stateTitle}>Unable to load group</Text>
            <Text style={styles.stateSubtitle}>{error}</Text>
            {onRetry ? (
              <Pressable
                onPress={onRetry}
                accessibilityRole="button"
                style={({ pressed }) => [styles.actionButton, pressed && styles.pressed]}
              >
                <Text style={styles.actionButtonText}>Try again</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {setupMissing > 0 && state !== 'ended' && (
              <Pressable accessibilityRole="button" onPress={onOpenSetup}
                style={({ pressed }) => [styles.tripCard, pressed && styles.pressed]}>
                <Text style={styles.setupTitle}>Check-ins may stop when the app is closed</Text>
                <Text style={styles.tripDetail}>Tap to turn on the phone settings they need.</Text>
              </Pressable>
            )}
            {groupId && (
              <View style={styles.tripCard}>
                <Text style={styles.tripText}>Group code  {joinCode}</Text>
                <Text style={styles.tripDetail}>
                  {state === 'ended' ? 'Trip ended'
                    : state === 'in_progress' ? 'Trip started' : 'Waiting for the leader to start the trip'}
                </Text>
                {onStartTrip && (
                  <Pressable accessibilityRole="button" disabled={starting || confirmDelete} onPress={startTrip}
                    style={({ pressed }) => [styles.startButton, pressed && styles.pressed]}>
                    <Text style={styles.actionButtonText}>{starting ? 'Starting…' : 'Start trip'}</Text>
                  </Pressable>
                )}
                {startError ? <Text style={styles.tripError}>{startError}</Text> : null}
                {onEndTrip && (
                  confirmEnd ? (
                    <View style={styles.deleteConfirmation}>
                      <Text style={styles.tripDetail}>
                        End the trip only when everyone is back. Check-ins and alerts stop for the whole group, and the trip cannot be restarted.
                      </Text>
                      {endError ? (
                        <Text accessibilityLiveRegion="polite" style={styles.tripError}>{endError}</Text>
                      ) : null}
                      <View style={styles.deleteActions}>
                        <Pressable accessibilityRole="button" disabled={ending}
                          style={styles.startButton} onPress={() => setConfirmEnd(false)}>
                          <Text style={styles.actionButtonText}>Cancel</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" disabled={ending}
                          style={[styles.startButton, styles.deleteButton]} onPress={endTrip}>
                          <Text style={styles.actionButtonText}>{ending ? 'Ending…' : 'End for everyone'}</Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <Pressable accessibilityRole="button" disabled={confirmDelete}
                      onPress={() => { setEndError(''); setConfirmEnd(true); }}
                      style={({ pressed }) => [styles.startButton, pressed && styles.pressed]}>
                      <Text style={styles.actionButtonText}>End trip</Text>
                    </Pressable>
                  )
                )}
                {onDeleteGroup && (
                  confirmDelete ? (
                    <View style={styles.deleteConfirmation}>
                      <Text style={styles.tripDetail}>
                        This ends monitoring and permanently removes {groupName}, its check-ins and alerts for everyone.
                      </Text>
                      {deleteError ? (
                        <Text accessibilityLiveRegion="polite" style={styles.tripError}>{deleteError}</Text>
                      ) : null}
                      <View style={styles.deleteActions}>
                        <Pressable accessibilityRole="button" disabled={deleting}
                          style={styles.startButton} onPress={() => setConfirmDelete(false)}>
                          <Text style={styles.actionButtonText}>Cancel</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" disabled={deleting}
                          style={[styles.startButton, styles.deleteButton]} onPress={deleteGroup}>
                          <Text style={styles.actionButtonText}>{deleting ? 'Deleting…' : 'Delete permanently'}</Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <Pressable accessibilityRole="button" disabled={starting || Boolean(onEndTrip && confirmEnd)} style={styles.deleteLink}
                      onPress={() => { setDeleteError(''); setConfirmDelete(true); }}>
                      <Text style={styles.deleteText}>Delete group</Text>
                    </Pressable>
                  )
                )}
              </View>
            )}
            {heartbeat && <HeartbeatIntervalSelector heartbeat={heartbeat} onChangeInterval={onChangeInterval}
              started={!groupId || state === 'in_progress'} />}
            <Text style={styles.sectionLabel}>Status</Text>
            <View style={styles.summaryRow}>
              <StatusSummaryCard
                count={counts.ok}
                label="Connected"
                countTone="ok"
                icon={<CheckCircleIcon size={20} color={colors.ok} checkColor={colors.surface} />}
                selected={statusFilter === 'ok'}
                onPress={() => toggleFilter('ok')}
              />
              <StatusSummaryCard
                count={counts.warn}
                label="Weak signal"
                countTone="warn"
                icon={
                  <SignalBarsIcon
                    size={18}
                    strength={2}
                    activeColor={colors.warn}
                    inactiveColor="#4D5550"
                  />
                }
                selected={statusFilter === 'warn'}
                onPress={() => toggleFilter('warn')}
              />
              <StatusSummaryCard
                count={counts.danger}
                label="Need help"
                tone="danger"
                countTone="white"
                icon={<AlertTriangleIcon size={20} color={colors.white} markColor={colors.dangerBg} />}
                selected={statusFilter === 'danger'}
                onPress={() => toggleFilter('danger')}
              />
            </View>

            <View style={styles.membersHeader}>
              <Text style={styles.sectionLabel}>
                {statusFilter
                  ? `${visibleMembers.length} of ${members.length} Members`
                  : `${members.length} Members`}
              </Text>
              {statusFilter ? (
                <Pressable
                  onPress={() => setStatusFilter(null)}
                  accessibilityRole="button"
                  hitSlop={8}
                  style={styles.clearFilterBtn}
                >
                  <Text style={styles.clearFilterText}>Show all</Text>
                </Pressable>
              ) : null}
            </View>

            {visibleMembers.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.stateTitle}>No members in this state</Text>
                <Text style={styles.stateSubtitle}>
                  No group members currently match the selected status filter.
                </Text>
              </View>
            ) : (
              <View style={styles.membersCard}>
                {visibleMembers.map((member, index) => {
                  const isStale =
                    !isSelfMember(member) &&
                    (heartbeat
                      ? member.missedHeartbeats > 0
                      : getLastSeenMinutes(member) >= STALE_MINUTES);

                  return (
                    <MemberListItem
                      key={member.id}
                      name={member.name}
                      initials={member.initials}
                      subtitle={formatListSubtitle(member)}
                      badgeVariant={member.badgeVariant}
                      badgeLabel={member.badgeLabel}
                      stale={isStale}
                      showBadge={!groupId || state === 'in_progress'}
                      showDivider={index < visibleMembers.length - 1}
                      onPress={onMemberPress ? () => onMemberPress(member) : undefined}
                      onBadgePress={() => setSelectedMember(member)}
                    />
                  );
                })}
              </View>
            )}
          </ScrollView>
        )}

      <MemberStatusSheet
        member={selectedMember}
        stale={
          selectedMember
            ? !isSelfMember(selectedMember) &&
              getLastSeenMinutes(selectedMember) >= STALE_MINUTES
            : false
        }
        visible={Boolean(selectedMember)}
        onClose={() => setSelectedMember(null)}
        onPing={onPingMember}
      />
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
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 24,
  },
  sectionLabel: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
    marginBottom: 12,
  },
  tripCard: {
    backgroundColor: colors.container,
    borderRadius: 12,
    padding: 14,
    marginBottom: 14,
    gap: 6,
  },
  tripText: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  setupTitle: { color: colors.warn, fontSize: 14, fontWeight: '600' },
  tripDetail: { color: colors.textSecondary, fontSize: 13 },
  tripError: { color: colors.danger, fontSize: 13 },
  deleteLink: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center' },
  deleteText: { color: colors.danger, fontSize: 14, fontWeight: '600' },
  deleteConfirmation: { gap: 8, marginTop: 6, paddingTop: 12, borderTopWidth: 1, borderColor: colors.borderSubtle },
  deleteActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  deleteButton: { backgroundColor: colors.dangerBg },
  startButton: {
    alignSelf: 'flex-start',
    backgroundColor: colors.navPill,
    paddingHorizontal: 16,
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: 10,
    marginTop: 4,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 24,
  },
  membersHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  clearFilterBtn: {
    minHeight: 32,
    justifyContent: 'center',
    marginBottom: 12,
  },
  clearFilterText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  membersCard: {
    backgroundColor: colors.container,
    borderRadius: 16,
    overflow: 'hidden',
  },
  emptyCard: {
    backgroundColor: colors.container,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    gap: 6,
  },
  stateContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 12,
  },
  stateTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  stateSubtitle: {
    color: colors.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  actionButton: {
    marginTop: 8,
    backgroundColor: colors.navPill,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
    minHeight: 44,
    justifyContent: 'center',
  },
  actionButtonText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.85,
  },
});

