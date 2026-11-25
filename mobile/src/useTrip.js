import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import * as Location from 'expo-location';
import { hasLocationPermission } from './locationPermission';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { defaultClock, startHeartbeatClock } from './heartbeatClock';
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
  const delivered = useRef(new Set());
  const nudgedOffline = useRef(false);
  const timer = useRef(null);
  const schedule = useRef(defaultClock);
  const scheduleRevision = useRef(0);
  const running = useRef(false);
  const startKey = `trip:group:${groupId}:started-check-in:${memberId}`;
  const startHandled = useRef(null);
  const checkInRef = useRef(null);

  const syncHeartbeat = useCallback((heartbeat, started) => {
    const { anchorAt, intervalMs, graceMs, serverNow } = heartbeat;
    const updated = { anchorAt, intervalMs, graceMs,
      offset: Math.round(serverNow - (started + Date.now()) / 2) };
    const previous = schedule.current;
    schedule.current = updated;
    timer.current?.sync(updated);
    if (previous === defaultClock || intervalMs !== previous.intervalMs || anchorAt !== previous.anchorAt ||
        Math.abs(updated.offset - previous.offset) > 1000) {
      AsyncStorage.setItem(clockKey, JSON.stringify(updated)).catch(() => {});
    }
  }, [clockKey]);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const revision = scheduleRevision.current;
    try {
      const started = Date.now();
      const data = await api(`/groups/${groupId}`);
      // A poll started before a successful edit can still carry the old schedule.
      if (mounted.current && revision === scheduleRevision.current) {
        running.current = data.startedAt != null;
        if (data.heartbeat && running.current) syncHeartbeat(data.heartbeat, started);
        setGroup(data);
        setError(null);
        // Check in once as soon as this phone sees the trip running, so nobody waits for the
        // next slot. This covers members present at the start and anyone who joins later.
        if (running.current && startHandled.current !== `${startKey}:${data.startedAt}`) {
          startHandled.current = `${startKey}:${data.startedAt}`;
          const startedAt = data.startedAt;
          AsyncStorage.getItem(startKey).then(async raw => {
            if (Number(raw) === startedAt) return; // Already done before an app restart.
            await AsyncStorage.setItem(startKey, String(startedAt));
            // The server rejects a sample from before the trip started.
            checkInRef.current?.(undefined, Math.max(Date.now() + schedule.current.offset, startedAt));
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
  }, [groupId, startKey, syncHeartbeat]);

  const changeInterval = useCallback(async intervalMinutes => {
    const started = Date.now();
    const heartbeat = await api(`/groups/${groupId}/check-in-interval`, { intervalMinutes }, 'PUT');
    if (mounted.current) {
      scheduleRevision.current += 1;
      if (running.current) syncHeartbeat(heartbeat, started);
      setGroup(previous => ({ ...previous, heartbeat }));
      setError(null);
    }
  }, [groupId, syncHeartbeat]);

  const startTrip = useCallback(async () => {
    const result = await api(`/groups/${groupId}/start`, undefined, 'POST');
    if (mounted.current) {
      scheduleRevision.current += 1;
      setGroup(previous => previous ? { ...previous, startedAt: result.startedAt } : previous);
      await refresh();
    }
  }, [groupId, refresh]);

  const checkIn = useCallback(async (heartbeatAt, observedAt = Date.now() + schedule.current.offset) => {
    if (!mounted.current) return;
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
  }, [context, refresh]);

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

  const openMember = useCallback(member => {
    if (showing.current) return;
    const stage = member.alerts.at(-1);
    const owner = group?.members.find(m => m.id === member.claimedBy);
    const details = [member.reason, stage?.stage === 'family_sms' && `Family SMS (${stage.delivery})`,
      stage?.message, owner && `Follow-up claimed by ${owner.name}.`];
    const buttons = [{ text: 'Close', onPress: () => { showing.current = false; } }];
    if (member.id === memberId && stage) {
      buttons.push({ text: 'Check in', onPress: () => { showing.current = false; checkIn(); } });
    } else if (stage && stage.stage !== 'nudge' && !owner) {
      buttons.push({ text: 'Claim follow-up', onPress: async () => {
        showing.current = false;
        try {
          await api(`/groups/${groupId}/incidents/${member.incidentId}/claim`, undefined, 'POST');
        } catch (e) {
          Alert.alert('Unable to claim alert', e.message);
        }
        await refresh();
      } });
    }
    showing.current = true;
    Alert.alert(member.name, details.filter(Boolean).join('\n\n'), buttons, {
      cancelable: true, onDismiss: () => { showing.current = false; },
    });
  }, [group, checkIn, groupId, memberId, refresh]);

  useEffect(() => {
    if (showing.current || error || AppState.currentState !== 'active') return;
    for (const member of group?.members || []) {
      const event = member.alerts.at(-1);
      if (!event || (event.stage === 'nudge' && member.id !== memberId)) continue;
      const key = `${member.incidentId}:${event.stage}`;
      if (!delivered.current.has(key)) {
        delivered.current.add(key);
        openMember(member);
        break;
      }
    }
  }, [group, error, memberId, openMember]);

  return {
    heartbeat: group?.heartbeat,
    groupId, joinCode: group?.joinCode, startedAt: group?.startedAt,
    onStartTrip: groupId && group?.startedAt === null && group?.leaderId === memberId ? startTrip : undefined,
    onChangeInterval: group?.leaderId === memberId ? changeInterval : undefined,
    groupName: group?.groupName, loading: !group && !error, error, onRetry: refresh,
    members: (group?.members || []).map(m => ({
      ...m, isSelf: m.id === memberId, isLeader: m.id === group.leaderId,
      name: m.id === memberId ? `${m.name} (you)` : m.name,
    })),
    onMemberPress: openMember,
  };
}
