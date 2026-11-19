import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { defaultClock, startHeartbeatClock } from './heartbeatClock';
import { api, flushCheckIns, MEMBER_ID, oldestQueuedAt, queueCheckIn } from './tripClient';

const MINUTE = 60_000;
const clockKey = 'trip:heartbeat-clock';

export function useTrip() {
  const [group, setGroup] = useState(null);
  const [error, setError] = useState(null);
  const location = useRef(null);
  const busy = useRef(false);
  const mounted = useRef(false);
  const showing = useRef(false);
  const delivered = useRef(new Set());
  const nudgedOffline = useRef(false);
  const timer = useRef(null);
  const schedule = useRef(defaultClock);
  const scheduleRevision = useRef(0);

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
  }, []);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const revision = scheduleRevision.current;
    try {
      const started = Date.now();
      const data = await api('/group');
      // A poll started before a successful edit can still carry the old schedule.
      if (mounted.current && revision === scheduleRevision.current) {
        if (data.heartbeat) syncHeartbeat(data.heartbeat, started);
        setGroup(data);
        setError(null);
      }
    } catch {
      if (mounted.current && revision === scheduleRevision.current) {
        setError('Cannot reach the trip server. Check-ins are queued on this phone.');
      }
    } finally {
      busy.current = false;
    }
  }, [syncHeartbeat]);

  const changeInterval = useCallback(async intervalMinutes => {
    const started = Date.now();
    const heartbeat = await api('/group/heartbeat', { memberId: MEMBER_ID, intervalMinutes }, 'PUT');
    if (mounted.current) {
      scheduleRevision.current += 1;
      syncHeartbeat(heartbeat, started);
      setGroup(previous => ({ ...previous, heartbeat }));
      setError(null);
    }
  }, [syncHeartbeat]);

  const checkIn = useCallback(async (heartbeatAt, observedAt = Date.now() + schedule.current.offset) => {
    try {
      const fix = location.current;
      const fresh = fix && Date.now() - fix.observedAt < 2 * MINUTE;
      const position = fresh ? { ...fix, observedAt: fix.observedAt + schedule.current.offset } : null;
      await queueCheckIn(position, observedAt, heartbeatAt);
    } catch {
      if (mounted.current) setError('Unable to save the check-in on this phone.');
      return;
    }
    try {
      await flushCheckIns();
      nudgedOffline.current = false;
    } catch {
      const oldest = await oldestQueuedAt().catch(() => null);
      if (oldest && observedAt - oldest >= schedule.current.intervalMs && !nudgedOffline.current
          && mounted.current && AppState.currentState === 'active') {
        nudgedOffline.current = true;
        Alert.alert('Check-in pending', 'Your group has not received your check-in. This phone will retry when the connection returns.');
      }
    }
    await refresh();
  }, [refresh]);

  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    let watcher;
    async function watchLocation() {
      const { granted } = await Location.requestForegroundPermissionsAsync();
      if (!granted || stopped) return;
      watcher = await Location.watchPositionAsync({
        accuracy: Location.Accuracy.Balanced, timeInterval: MINUTE, distanceInterval: 0,
      }, ({ coords, timestamp }) => {
        location.current = { latitude: coords.latitude, longitude: coords.longitude,
          accuracy: coords.accuracy, observedAt: timestamp };
      });
      if (stopped) watcher.remove();
    }
    watchLocation().catch(() => {}); // Check-ins also work without a location fix.
    const foreground = () => AppState.currentState === 'active';
    timer.current = startHeartbeatClock((slot, now) => {
      refresh();
      checkIn(slot, now);
    }, foreground);
    if (schedule.current !== defaultClock) timer.current.sync(schedule.current);
    AsyncStorage.getItem(clockKey).then(raw => {
      if (!stopped && raw && schedule.current === defaultClock) {
        const cached = JSON.parse(raw);
        if (cached.intervalMs > 0 && Number.isFinite(cached.offset)) {
          schedule.current = cached;
          timer.current.sync(cached);
        }
      }
    }).catch(() => {});
    refresh();
    const poll = setInterval(() => { if (foreground()) refresh(); }, 10_000);
    const network = NetInfo.addEventListener(state => {
      if (state.isConnected) flushCheckIns().then(refresh).catch(() => {});
    });
    const state = AppState.addEventListener('change', next => {
      if (next === 'active') {
        timer.current.resume();
        flushCheckIns().catch(() => {});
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
  }, [checkIn, refresh]);

  const openMember = useCallback(member => {
    if (showing.current) return;
    const stage = member.alerts.at(-1);
    const owner = group?.members.find(m => m.id === member.claimedBy);
    const details = [member.reason, stage?.stage === 'family_sms' && `Family SMS (${stage.delivery})`,
      stage?.message, owner && `Follow-up claimed by ${owner.name}.`];
    const buttons = [{ text: 'Close', onPress: () => { showing.current = false; } }];
    if (member.id === MEMBER_ID && stage) {
      buttons.push({ text: 'Check in', onPress: () => { showing.current = false; checkIn(); } });
    } else if (stage && stage.stage !== 'nudge' && !owner) {
      buttons.push({ text: 'Claim follow-up', onPress: async () => {
        showing.current = false;
        try {
          await api(`/incidents/${member.incidentId}/claim`, { memberId: MEMBER_ID });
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
  }, [group, checkIn, refresh]);

  useEffect(() => {
    if (showing.current || error || AppState.currentState !== 'active') return;
    for (const member of group?.members || []) {
      const event = member.alerts.at(-1);
      if (!event || (event.stage === 'nudge' && member.id !== MEMBER_ID)) continue;
      const key = `${member.incidentId}:${event.stage}`;
      if (!delivered.current.has(key)) {
        delivered.current.add(key);
        openMember(member);
        break;
      }
    }
  }, [group, error, openMember]);

  return {
    heartbeat: group?.heartbeat,
    onChangeInterval: group?.leaderId === MEMBER_ID ? changeInterval : undefined,
    groupName: group?.groupName, loading: !group && !error, error, onRetry: refresh,
    members: (group?.members || []).map(m => ({
      ...m, isSelf: m.id === MEMBER_ID, isLeader: m.id === group.leaderId,
      name: m.id === MEMBER_ID ? `${m.name} (you)` : m.name,
    })),
    onMemberPress: openMember,
  };
}
