import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActivityIndicator, BackHandler, Platform, StatusBar as RNStatusBar, StyleSheet, View } from 'react-native';
import { BottomNavBar, GroupsIcon, MapIcon } from './src/components';
import { GroupDetailScreen } from './src/screens/GroupDetailScreen';
import { GroupListScreen, randomId } from './src/screens/GroupListScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { MapsScreen } from './src/screens/MapsScreen';
import { RegisterScreen } from './src/screens/RegisterScreen';
import { clearSession, loadSession, subscribeSession } from './src/session';
import { colors } from './src/theme/colors';
import { useTrip } from './src/useTrip';
import { api, discardGroupData, MEMBER_ID } from './src/tripClient';

const NAV_ITEMS = [
  {
    key: 'maps',
    label: 'Maps',
    renderIcon: (color) => <MapIcon size={22} color={color} />,
  },
  {
    key: 'groups',
    label: 'Groups',
    renderIcon: (color) => <GroupsIcon size={22} color={color} />,
  },
];

function GroupSession({ groupId, memberId, legacyDemoMember, onUpdate }) {
  const trip = useTrip(groupId, memberId, legacyDemoMember);
  const signature = JSON.stringify({ groupName: trip.groupName, heartbeat: trip.heartbeat,
    joinCode: trip.joinCode, startedAt: trip.startedAt, members: trip.members,
    loading: trip.loading, error: trip.error });
  useEffect(() => {
    onUpdate(groupId, memberId, trip);
  }, [groupId, memberId, onUpdate, signature, trip.onChangeInterval, trip.onStartTrip, trip.onMemberPress, trip.onRetry]);
  return null;
}

function MainApp({ profile }) {
  const [memberId, setMemberId] = useState(null);
  const [groups, setGroups] = useState([]);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [sessions, setSessions] = useState({});
  const [selectedGroup, setSelectedGroup] = useState(null);
  const groupsRevision = useRef(0);
  const previousGroups = useRef([]);
  const [activeTab, setActiveTab] = useState('groups');
  const [showMembers, setShowMembers] = useState(true);
  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight ?? 0 : 44;
  const bottomInset = Platform.OS === 'ios' ? 20 : 0;
  const selectedGroupInfo = selectedGroup
    ? groups.find(group => group.id === selectedGroup)
    : groups.find(group => group.isDefault);
  const selectedMemberId = selectedGroupInfo?.memberId ?? memberId;
  const session = sessions[selectedGroupInfo?.id];
  const trip = session?.memberId === selectedMemberId ? session?.trip : undefined;
  const viewingMembers = showMembers && (Boolean(selectedGroupInfo) || loadingGroups);

  const updateSession = useCallback((id, memberId, value) => {
    setSessions(previous => ({ ...previous, [id]: { memberId, trip: value } }));
  }, []);

  useEffect(() => {
    let stopped = false;
    async function initialize() {
      let id = await AsyncStorage.getItem('trip:device-member-id');
      if (!id) {
        id = randomId();
        await AsyncStorage.setItem('trip:device-member-id', id);
      }
      const cached = await AsyncStorage.getItem('trip:joined-groups');
      if (!stopped) {
        if (cached) setGroups(JSON.parse(cached));
        setMemberId(id);
      }
    }
    initialize().catch(() => { if (!stopped) setLoadingGroups(false); });
    return () => { stopped = true; };
  }, []);

  useEffect(() => {
    if (!memberId) return;
    let stopped = false;
    async function refreshGroups() {
      const revision = groupsRevision.current;
      try {
        const result = await api(`/groups?memberId=${memberId}&demoMemberId=${encodeURIComponent(MEMBER_ID)}`);
        if (!stopped && revision === groupsRevision.current) setGroups(result.groups);
      } catch {
        // Keep the last list while offline.
      } finally {
        if (!stopped) setLoadingGroups(false);
      }
    }
    refreshGroups();
    const poll = setInterval(refreshGroups, 10_000);
    return () => { stopped = true; clearInterval(poll); };
  }, [memberId]);

  useEffect(() => {
    if (memberId) AsyncStorage.setItem('trip:joined-groups', JSON.stringify(groups)).catch(() => {});
    const currentIds = new Set(groups.map(group => group.id));
    const removedGroups = previousGroups.current.filter(group => !currentIds.has(group.id));
    previousGroups.current = groups;
    if (removedGroups.length) {
      setSessions(previous => {
        const remaining = { ...previous };
        for (const group of removedGroups) delete remaining[group.id];
        return remaining;
      });
      discardGroupData(removedGroups).catch(() => {});
    }
  }, [groups, memberId]);

  const openGroup = useCallback(id => {
    setSelectedGroup(id);
    setShowMembers(true);
  }, []);

  async function createGroup(name, groupName, requestId) {
    const group = await api('/groups', { name, groupName, memberId, requestId });
    groupsRevision.current += 1;
    setGroups(previous => [...previous.filter(item => item.id !== group.id), group]);
    openGroup(group.id);
  }

  async function joinGroup(name, joinCode) {
    const group = await api('/groups/join', { name, joinCode, memberId });
    groupsRevision.current += 1;
    setGroups(previous => [...previous.filter(item => item.id !== group.id), group]);
    openGroup(group.id);
  }

  async function deleteGroup({ id: groupId, memberId: actor = memberId }) {
    await api(`/groups/${groupId}`, { memberId: actor }, 'DELETE', { groupId, memberId: actor });
    groupsRevision.current += 1;
    setGroups(previous => previous.filter(group => group.id !== groupId));
  }

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (activeTab === 'maps') {
        setActiveTab('groups');
      } else if (viewingMembers) {
        setShowMembers(false);
      } else {
        return false;
      }
      return true;
    });
    return () => subscription.remove();
  }, [activeTab, viewingMembers]);

  async function logOut() {
    // Tell the server first so it forgets this device's push token. A failure must not trap the user.
    try { await api('/auth/logout', undefined, 'POST'); } catch {}
    await clearSession();
  }

  function selectTab(tab) {
    if (tab === 'groups') setShowMembers(false);
    setActiveTab(tab);
  }

  return (
    <View style={[styles.container, { paddingTop: topInset }]}>
      <StatusBar style="light" />
      {memberId && groups.map(group => (
        <GroupSession key={`${group.id}:${group.memberId ?? memberId}`} groupId={group.id}
          memberId={group.memberId ?? memberId} legacyDemoMember={Boolean(group.memberId)} onUpdate={updateSession} />
      ))}
      <View style={styles.content}>
        {activeTab === 'maps' ? (
          <MapsScreen onBackToGroups={() => setActiveTab('groups')} />
        ) : viewingMembers ? (
          <GroupDetailScreen
            key={selectedGroupInfo?.id}
            {...(trip || { loading: true, members: [] })}
            onBack={() => setShowMembers(false)}
            onDeleteGroup={selectedGroupInfo && selectedGroupInfo.leaderId === selectedMemberId
              ? () => deleteGroup(selectedGroupInfo)
              : undefined}
          />
        ) : (
          <GroupListScreen
            groups={groups}
            onOpenGroup={openGroup}
            onCreate={createGroup}
            onJoin={joinGroup}
            ready={Boolean(memberId)}
            profile={profile}
            onLogout={logOut}
          />
        )}
      </View>
      <BottomNavBar
        items={NAV_ITEMS}
        activeKey={activeTab}
        onSelect={selectTab}
        bottomInset={bottomInset}
      />
    </View>
  );
}

// Decides between the login screens and the app. `undefined` means the stored session is still loading.
export default function App() {
  const [session, setSession] = useState(undefined);
  const [authScreen, setAuthScreen] = useState('login');

  useEffect(() => {
    const unsubscribe = subscribeSession(setSession);
    // A login that finished while the stored session was loading wins over the stored value.
    loadSession().then(stored => setSession(current => (current === undefined ? stored : current)));
    return unsubscribe;
  }, []);

  if (session === undefined) {
    return (
      <View style={styles.loading}>
        <StatusBar style="light" />
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (!session) {
    return (
      <>
        <StatusBar style="light" />
        {authScreen === 'login'
          ? <LoginScreen onShowRegister={() => setAuthScreen('register')} />
          : <RegisterScreen onShowLogin={() => setAuthScreen('login')} />}
      </>
    );
  }
  // Keyed by phone so nothing from a previous account carries over.
  return <MainApp key={session.profile.phone} profile={session.profile} />;
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  content: {
    flex: 1,
  },
});
