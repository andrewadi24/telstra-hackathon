import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import * as Location from 'expo-location';
import { hasLocationPermission } from './locationPermission';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { defaultClock, startHeartbeatClock } from './heartbeatClock';
import { checkInNow, heartbeatRunning } from './heartbeatService';
import { toMember } from './members';
import { api, flushCheckIns, oldestQueuedAt, queueCheckIn } from './tripClient';

const MINUTE = 60_000;

export function useTrip(groupId, memberId) {
  const context = useMemo(() => ({ groupId, memberId }), [groupId, memberId]);
  const clockKey = `trip:group:${groupId}:heartbeat-clock:${memberId}`;
  const [group, setGroup] = useState(null);
  const [error, setError] = useState(null);
  const location = useRef(null);
  const startWatching = useRef(null);
  const busy = useRef(false);
  const mounted = useRef(false);
  const showing = useRef(false);
  const nudgedOffline = useRef(false);
  const timer = useRef(null);
  const schedule = useRef(defaultClock);
  const scheduleRevision = useRef(0);
  const running = useRef(false);
  const startKey = `trip:group:${groupId}:started-check-in:${memberId}`;
  const startHandled = useRef(null);
  const checkInRef = useRef(null);

  // The server keeps no shared clock now: a member is late when their own last check-in is older than
  // the interval plus 30 seconds. So each phone just checks in every `checkInMinutes`, counted on its
  // own clock, with slots at fixed multiples of the interval (anchor 0, no offset).
  const syncSchedule = useCallback(checkInMinutes => {
    const intervalMs = checkInMinutes * MINUTE;
    const previous = schedule.current;
    if (previous !== defaultClock && previous.intervalMs === intervalMs &&
        previous.anchorAt === 0 && previous.offset === 0) return;
    const updated = { ...defaultClock, intervalMs };
    schedule.current = updated;
    timer.current?.sync(updated);
    AsyncStorage.setItem(clockKey, JSON.stringify(updated)).catch(() => {});
    // A shorter interval makes the server's deadline earlier, possibly already past. Check in now.
    if (previous !== defaultClock && intervalMs < previous.intervalMs) checkInRef.current?.();
  }, [clockKey]);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const revision = scheduleRevision.current;
    try {
      const data = await api(`/groups/${groupId}`);
      // A poll started before a successful edit can still carry the old interval.
      if (mounted.current && revision === scheduleRevision.current) {
        running.current = data.state === 'in_progress';
        if (running.current) syncSchedule(data.checkInMinutes);
        setGroup(data);
        setError(null);
        // Check in once as soon as this phone sees the trip running, so the group gets its battery,
        // signal and location without waiting for the next slot. This covers members present at the
        // start and anyone who joins later. Once per group: a trip cannot be restarted.
        if (running.current && startHandled.current !== startKey) {
          startHandled.current = startKey;
          AsyncStorage.getItem(startKey).then(async raw => {
            if (raw) return; // Already done before an app restart.
            await AsyncStorage.setItem(startKey, '1');
            checkInRef.current?.();
          }).catch(() => {});
        }
      }
    } catch {
      if (mounted.current && revision === scheduleRevision.current) {
        setError('Cannot reach the trip server. Check-ins are queued on this phone.');
      }
    } finally {
      busy.current = false;
    }
  }, [groupId, startKey, syncSchedule]);

  const changeInterval = useCallback(async checkInMinutes => {
    const updated = await api(`/groups/${groupId}/check-in-interval`, { checkInMinutes }, 'PUT');
    if (mounted.current) {
      scheduleRevision.current += 1;
      if (running.current) syncSchedule(updated.checkInMinutes);
      setGroup(previous => previous ? { ...previous, checkInMinutes: updated.checkInMinutes } : previous);
      setError(null);
    }
  }, [groupId, syncSchedule]);

  const startTrip = useCallback(async () => {
    const result = await api(`/groups/${groupId}/start`, undefined, 'POST');
    if (mounted.current) {
      scheduleRevision.current += 1;
      setGroup(previous => previous
        ? { ...previous, state: result.state, startedAt: result.startedAt } : previous);
      await refresh();
    }
  }, [groupId, refresh]);

  // The background service stops by itself: the app syncs it with the new state, and on phones with the
  // app closed the server's refusal (409) tells it the trip is over.
  const endTrip = useCallback(async () => {
    const result = await api(`/groups/${groupId}/end`, undefined, 'POST');
    if (mounted.current) {
      scheduleRevision.current += 1;
      running.current = false;
      setGroup(previous => previous ? { ...previous, state: result.state } : previous);
      await refresh();
    }
  }, [groupId, refresh]);

  const checkIn = useCallback(async (heartbeatAt, observedAt = Date.now() + schedule.current.offset) => {
    if (!mounted.current) return;
    // The background service takes over every check-in while it runs, so there is only one sender. It
    // keeps its own timing: only a manual check-in (no slot) has to be passed on.
    if (heartbeatRunning() && (heartbeatAt != null || checkInNow(groupId))) return;
    startWatching.current?.();
    try {
      const fix = location.current;
      const fresh = fix && Date.now() - fix.observedAt < 2 * MINUTE;
      const position = fresh ? { ...fix, observedAt: fix.observedAt + schedule.current.offset } : null;
      await queueCheckIn(position, observedAt, heartbeatAt, context, () => mounted.current);
    } catch {
      if (mounted.current) setError('Unable to save the check-in on this phone.');
      return;
    }
    if (!mounted.current) return;
    try {
      await flushCheckIns(context);
      nudgedOffline.current = false;
    } catch {
      const oldest = await oldestQueuedAt(context).catch(() => null);
      if (oldest && observedAt - oldest >= schedule.current.intervalMs && !nudgedOffline.current
          && mounted.current && AppState.currentState === 'active') {
        nudgedOffline.current = true;
        Alert.alert('Check-in pending', 'Your group has not received your check-in. This phone will retry when the connection returns.');
      }
    }
    await refresh();
  }, [context, groupId, refresh]);

  useEffect(() => { checkInRef.current = checkIn; }, [checkIn]);

  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    let watcher;
    // Never asks for permission. Joining or creating a group and the Maps screen do that. If it is
    // granted later, the next check-in or return to the foreground starts the watcher.
    let starting = false;
    async function watchLocation() {
      if (watcher || starting || stopped) return;
      starting = true;
      try {
        if (!await hasLocationPermission() || stopped) return;
        const started = await Location.watchPositionAsync({
          accuracy: Location.Accuracy.Balanced, timeInterval: MINUTE, distanceInterval: 0,
        }, ({ coords, timestamp }) => {
          location.current = { latitude: coords.latitude, longitude: coords.longitude,
            accuracy: coords.accuracy, observedAt: timestamp };
        });
        if (stopped) started.remove();
        else watcher = started;
      } finally {
        starting = false;
      }
    }
    startWatching.current = () => watchLocation().catch(() => {}); // Check-ins also work without a fix.
    startWatching.current();
    const foreground = () => AppState.currentState === 'active';
    timer.current = startHeartbeatClock((slot, now) => {
      refresh();
      if (running.current) checkIn(slot, now);
    }, foreground);
    if (schedule.current !== defaultClock) timer.current.sync(schedule.current);
    AsyncStorage.getItem(clockKey).then(raw => {
      if (!stopped && raw && schedule.current === defaultClock) {
        const cached = JSON.parse(raw);
        if (cached.intervalMs > 0 && Number.isFinite(cached.offset)) {
          running.current = true;
          schedule.current = cached;
          timer.current.sync(cached);
        }
      }
    }).catch(() => {});
    refresh();
    const poll = setInterval(() => { if (foreground()) refresh(); }, 10_000);
    const network = NetInfo.addEventListener(state => {
      if (state.isConnected) flushCheckIns(context).then(refresh).catch(() => {});
    });
    const state = AppState.addEventListener('change', next => {
      if (next === 'active') {
        startWatching.current?.();
        timer.current.resume();
        flushCheckIns(context).catch(() => {});
        refresh();
      }
    });
    return () => {
      mounted.current = false;
      stopped = true;
      timer.current.stop();
      clearInterval(poll);
      watcher?.remove();
      network();
      state.remove();
    };
  }, [checkIn, clockKey, context, refresh]);

  // Tapping a member explains their status. Alerts themselves arrive as push notifications.
  const openMember = useCallback(member => {
    if (showing.current) return;
    const buttons = [{ text: 'Close', onPress: () => { showing.current = false; } }];
    if (member.isSelf && member.status === 'warning') {
      buttons.push({ text: 'Check in', onPress: () => { showing.current = false; checkIn(); } });
    }
    showing.current = true;
    Alert.alert(member.name, member.reason || 'No issues.', buttons, {
      cancelable: true, onDismiss: () => { showing.current = false; },
    });
  }, [checkIn]);

  const state = group?.state;
  const isLeader = Boolean(group) && group.leaderPhone === memberId;
  const intervalMs = group ? group.checkInMinutes * MINUTE : null;
  const now = Date.now();
  return {
    // Slots sit at fixed multiples of the interval, the same ones the heartbeat clock fires on.
    heartbeat: intervalMs ? { intervalMs, nextAt: now - (now % intervalMs) + intervalMs } : undefined,
    groupId, joinCode: group?.joinCode, state, startedAt: group?.startedAt,
    onStartTrip: groupId && state === 'not_started' && isLeader ? startTrip : undefined,
    onEndTrip: groupId && state === 'in_progress' && isLeader ? endTrip : undefined,
    onChangeInterval: isLeader && state !== 'ended' ? changeInterval : undefined,
    groupName: group?.name, loading: !group && !error, error, onRetry: refresh,
    members: (group?.members || []).map(m => toMember(m, {
      selfPhone: memberId, leaderPhone: group.leaderPhone, now,
    })),
    onMemberPress: openMember,
  };
}
