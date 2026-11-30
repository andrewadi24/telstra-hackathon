import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActivityIndicator, AppState, BackHandler, Platform, StatusBar as RNStatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomNavBar, FadingNotice, GroupsIcon, MapIcon } from './src/components';
import { useBackgroundSetup } from './src/backgroundSetup';
import { checkInNow, stopHeartbeat, syncHeartbeat } from './src/heartbeatService';
import { dismissGroupAlerts, ensureNotificationPermission, useAlertTap, usePushRegistration } from './src/push';
import { BackgroundSetupScreen } from './src/screens/BackgroundSetupScreen';
import { EmergencyContactScreen } from './src/screens/EmergencyContactScreen';
import { GroupDetailScreen } from './src/screens/GroupDetailScreen';
import { GroupListScreen } from './src/screens/GroupListScreen';
import { GroupSettingsScreen } from './src/screens/GroupSettingsScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { MapsScreen } from './src/screens/MapsScreen';
import { RegisterScreen } from './src/screens/RegisterScreen';
import { clearSession, loadSession, subscribeSession, updateProfile } from './src/session';
import { ensureLocationPermission } from './src/locationPermission';
import { ensureTelephonyPermission } from './src/telephony';
import { colors } from './src/theme/colors';
import { useTrip } from './src/useTrip';
import { api, clearUserData, discardGroupData } from './src/tripClient';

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

function GroupSession({ groupId, memberId, onUpdate }) {
  const trip = useTrip(groupId, memberId);
  const signature = JSON.stringify({ groupName: trip.groupName, heartbeat: trip.heartbeat,
    joinCode: trip.joinCode, state: trip.state, startedAt: trip.startedAt, members: trip.members,
    loading: trip.loading, error: trip.error });
  useEffect(() => {
    onUpdate(groupId, trip);
  }, [groupId, onUpdate, signature, trip.onChangeInterval, trip.onStartTrip, trip.onEndTrip, trip.onRetry]);
  return null;
}

function MainApp({ profile }) {
  // Everyone is their phone number, and the server takes the caller from the token.
  const memberId = profile.phone;
  const groupsKey = `trip:joined-groups:${memberId}`;
  const [groups, setGroups] = useState([]);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [sessions, setSessions] = useState({});
  const [selectedGroup, setSelectedGroup] = useState(null);
  const groupsRevision = useRef(0);
  const previousGroups = useRef([]);
  const serverAnswered = useRef(false);
  const setup = useBackgroundSetup();
  const [showSetup, setShowSetup] = useState(false);
  const setupOpen = showSetup && Boolean(setup.items);
  const [showContact, setShowContact] = useState(false);
  const [notice, setNotice] = useState('');
  const clearNotice = useCallback(() => setNotice(''), []);
  const [activeTab, setActiveTab] = useState('maps');
  const [showMembers, setShowMembers] = useState(true);
  const [showGroupSettings, setShowGroupSettings] = useState(false);
  const insets = useSafeAreaInsets();
  const topInset = Math.max(insets.top, Platform.OS === 'android' ? RNStatusBar.currentHeight ?? 0 : 44);
  const bottomInset = Math.max(insets.bottom, Platform.OS === 'ios' ? 20 : 0);
  const selectedGroupInfo = selectedGroup
    ? groups.find(group => group.id === selectedGroup)
    : groups.find(group => group.isDefault);
  const trip = sessions[selectedGroupInfo?.id];
  const viewingMembers = showMembers && (Boolean(selectedGroupInfo) || loadingGroups);

  const updateSession = useCallback((id, value) => {
    setSessions(previous => ({ ...previous, [id]: value }));
  }, []);

  // When the last missing setting is turned on, close the setup screen and say so. Opening the app with
  // everything already on says nothing.
  const wasMissingSetup = useRef(false);
  useEffect(() => {
    if (!setup.items) return; // Not read yet.
    if (wasMissingSetup.current && !setup.missing) {
      setShowSetup(false);
      setNotice('All permissions are on');
    }
    wasMissingSetup.current = setup.missing > 0;
  }, [setup.items, setup.missing]);

  // The saved profile can be out of date, for example an emergency contact added on another phone.
  useEffect(() => {
    let stopped = false;
    api('/me').then(result => stopped ? undefined : updateProfile(result))
      .catch(() => {}); // Keep the saved profile while offline.
    return () => { stopped = true; };
  }, []);

  // Show the last list for this account straight away, then let the server list replace it.
  useEffect(() => {
    let stopped = false;
    AsyncStorage.getItem(groupsKey).then(cached => {
      if (cached && !stopped) setGroups(previous => previous.length ? previous : JSON.parse(cached));
    }).catch(() => {});
    return () => { stopped = true; };
  }, [groupsKey]);

  useEffect(() => {
    let stopped = false;
    async function refreshGroups() {
      const revision = groupsRevision.current;
      try {
        const result = await api('/groups');
        if (!stopped && revision === groupsRevision.current) {
          serverAnswered.current = true;
          setGroups(result.groups);
        }
      } catch {
        // Keep the last list while offline.
      } finally {
        if (!stopped) setLoadingGroups(false);
      }
    }
    refreshGroups();
    const poll = setInterval(refreshGroups, 10_000);
    return () => { stopped = true; clearInterval(poll); };
  }, []);

  useEffect(() => {
    // Wait for the first server answer, so the empty starting list cannot overwrite the saved one.
    if (!loadingGroups) AsyncStorage.setItem(groupsKey, JSON.stringify(groups)).catch(() => {});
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
  }, [groups, groupsKey, loadingGroups]);

  // Keep the background heartbeat in step with the groups. Runs on every change that matters to it and
  // when the app comes back on screen, which also picks up settings the user has just turned on.
  const heartbeatGroups = JSON.stringify(groups.map(({ id, state, checkInMinutes }) => ({ id, state, checkInMinutes })));
  useEffect(() => {
    const sync = () => {
      const list = JSON.parse(heartbeatGroups);
      // An empty list only means "no groups" once the server has said so.
      if (AppState.currentState === 'active' && (list.length || serverAnswered.current)) syncHeartbeat(memberId, list);
    };
    sync();
    const subscription = AppState.addEventListener('change', sync);
    return () => subscription.remove();
  }, [heartbeatGroups, memberId, loadingGroups, setup.missing]);

  const openGroup = useCallback(id => {
    setSelectedGroup(id);
    setShowMembers(true);
    setShowGroupSettings(false);
  }, []);

  usePushRegistration();

  // A tapped alert opens its trip. The app starts on Maps, so switch tabs as well.
  const openFromAlert = useCallback(({ groupId, type }) => {
    setActiveTab('groups');
    setShowSetup(false);
    setShowContact(false);
    openGroup(groupId);
    // The reminder asks for a check-in and there is no button for one, so the tap sends it. If the
    // background service is not running this does nothing: syncHeartbeat above starts it, and it sends
    // at once when a check-in is due.
    if (type === 'reminder') checkInNow(groupId);
  }, [openGroup]);
  useAlertTap(openFromAlert);

  // Android shows one permission dialog at a time, so ask in turn. None can fail the join or create.
  // This runs before the trip screen opens, so its location watcher finds the permission already granted.
  async function askTripPermissions() {
    await ensureLocationPermission();
    await ensureTelephonyPermission();
    await ensureNotificationPermission();
    const items = await setup.refresh();
    if (items?.some(item => !item.done)) setShowSetup(true); // The rest needs the phone's settings.
  }

  async function createGroup(name) {
    const group = await api('/groups', { name });
    await askTripPermissions();
    groupsRevision.current += 1;
    setGroups(previous => [...previous.filter(item => item.id !== group.id), group]);
    openGroup(group.id);
  }

  async function joinGroup(joinCode) {
    const group = await api('/groups/join', { joinCode });
    await askTripPermissions();
    groupsRevision.current += 1;
    setGroups(previous => [...previous.filter(item => item.id !== group.id), group]);
    openGroup(group.id);
  }

  async function deleteGroup({ id: groupId }) {
    await api(`/groups/${groupId}`, undefined, 'DELETE');
    groupsRevision.current += 1;
    setGroups(previous => previous.filter(group => group.id !== groupId));
  }

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (setupOpen) {
        setShowSetup(false);
      } else if (activeTab === 'maps') {
        setActiveTab('groups');
      } else if (showContact) {
        setShowContact(false);
      } else if (showGroupSettings) {
        setShowGroupSettings(false);
      } else if (viewingMembers) {
        setShowMembers(false);
      } else {
        return false;
      }
      return true;
    });
    return () => subscription.remove();
  }, [activeTab, setupOpen, showContact, viewingMembers, showGroupSettings]);

  async function logOut() {
    // Tell the server first so it forgets this device's push token. A failure must not trap the user.
    try { await api('/auth/logout', undefined, 'POST'); } catch {}
    await clearSession(); // This unmounts the app, so the trip hooks stop before their data is cleared.
    await clearUserData(memberId).catch(() => {});
  }

  function selectTab(tab) {
    setShowSetup(false);
    setShowContact(false);
    if (tab === 'groups') {
      setShowMembers(false);
      setShowGroupSettings(false);
    }
    setActiveTab(tab);
  }

  return (
    <View style={[styles.container, { paddingTop: topInset }]}>
      <StatusBar style="light" />
      {groups.map(group => (
        <GroupSession key={group.id} groupId={group.id} memberId={memberId} onUpdate={updateSession} />
      ))}
      <View style={styles.content}>
        {setupOpen ? (
          <BackgroundSetupScreen items={setup.items} missing={setup.missing} onRefresh={setup.refresh}
            onClose={() => setShowSetup(false)} />
        ) : activeTab === 'maps' ? (
          <MapsScreen onBackToGroups={() => setActiveTab('groups')} />
        ) : showContact ? (
          <EmergencyContactScreen profile={profile} onClose={() => setShowContact(false)}
            onSaved={() => { setShowContact(false); setNotice('Emergency contact added'); }} />
        ) : showGroupSettings && selectedGroupInfo ? (
          <GroupSettingsScreen
            key={`settings-${selectedGroupInfo.id}`}
            {...(trip || { members: [] })}
            groupName={trip?.groupName || selectedGroupInfo.groupName}
            groupId={selectedGroupInfo.id}
            onBack={() => setShowGroupSettings(false)}
            onDeleteGroup={selectedGroupInfo.leaderPhone === memberId
              ? async () => {
                await deleteGroup(selectedGroupInfo);
                setShowGroupSettings(false);
                setShowMembers(false);
              }
              : undefined}
          />
        ) : viewingMembers ? (
          <GroupDetailScreen
            key={selectedGroupInfo?.id}
            {...(trip || { loading: true, members: [] })}
            onBack={() => setShowMembers(false)}
            setupMissing={setup.missing}
            onOpenSetup={() => setShowSetup(true)}
            onOpenSettings={selectedGroupInfo ? () => setShowGroupSettings(true) : undefined}
          />
        ) : (
          <GroupListScreen
            groups={groups}
            onOpenGroup={openGroup}
            onCreate={createGroup}
            onJoin={joinGroup}
            profile={profile}
            onLogout={logOut}
            onAddEmergencyContact={profile.emergencyContactPhone ? undefined : () => setShowContact(true)}
            setupMissing={setup.missing}
            onOpenSetup={() => setShowSetup(true)}
          />
        )}
        {notice ? <FadingNotice key={notice} message={notice} onDone={clearNotice} /> : null}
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

  // Logged out, or the session ended: the background heartbeat must not go on as this account, and its
  // group alerts come off the screen.
  useEffect(() => {
    if (session !== null) return;
    stopHeartbeat();
    dismissGroupAlerts();
  }, [session]);

  if (session === undefined) {
    return (
      <SafeAreaProvider>
        <View style={styles.loading}>
          <StatusBar style="light" />
          <ActivityIndicator color={colors.primary} />
        </View>
      </SafeAreaProvider>
    );
  }
  if (!session) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        {authScreen === 'login'
          ? <LoginScreen onShowRegister={() => setAuthScreen('register')} />
          : <RegisterScreen onShowLogin={() => setAuthScreen('login')} />}
      </SafeAreaProvider>
    );
  }
  // Keyed by phone so nothing from a previous account carries over.
  return (
    <SafeAreaProvider>
      <MainApp key={session.profile.phone} profile={session.profile} />
    </SafeAreaProvider>
  );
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
