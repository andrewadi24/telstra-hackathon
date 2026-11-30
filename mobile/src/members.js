// Turns a member from GET /groups/{groupId} into what the screens draw.
//
// The server sends facts: status ("ok", "warning" or null before the start and after the end), a list
// of issues, the signal tier, last check-in time, battery, location and raw telemetry. The screens
// want a badge, a summary group, "N min ago" and a sentence. This is the only place that knows both.
const MINUTE = 60_000;

// Issues that mean the group cannot reach this person. Everything else is only a warning.
const UNREACHABLE = ['lost_connection', 'missed_check_in'];

const ISSUE_TEXT = {
  lost_connection: 'Telstra reports this phone has lost its connection.',
  missed_check_in: 'Missed a check-in.',
};

export function initials(name) {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[words.length - 1][0];
  return letters.toUpperCase();
}

// "LTE signal -98 dBm, quality -11 dB." or "No network service." Null when there is no usable reading.
function radioText(telephony) {
  if (!telephony) return null;
  if (telephony.serviceState === 'emergency_only') return 'Emergency calls only.';
  if (telephony.serviceState === 'out_of_service') return 'No network service.';
  if (telephony.serviceState === 'power_off') return 'Radio is off.';
  if (telephony.serviceState === 'in_service' && telephony.rsrp != null) {
    const quality = telephony.rsrq != null ? `, quality ${telephony.rsrq} dB` : '';
    return `${telephony.technology ?? 'Mobile'} signal ${telephony.rsrp} dBm${quality}.`;
  }
  return null;
}

function reasonText(member) {
  const parts = [];
  const onWifi = member.telemetry?.signalSource === 'wifi';
  for (const issue of member.issues) {
    if (ISSUE_TEXT[issue]) parts.push(ISSUE_TEXT[issue]);
    else if (issue === 'low_battery') parts.push(`Battery is ${member.battery}%.`);
    else if (issue === 'weak_signal' && !onWifi) {
      parts.push(member.signal === 'none' ? 'No Signal.' : 'Weak signal.');
    }
  }
  if (onWifi) {
    parts.push(member.signal === 'unavailable' ? 'Wi-Fi signal strength is unavailable.' : `Wi-Fi signal is ${member.signal}.`);
  } else {
    const radio = radioText(member.telemetry?.telephony);
    if (radio) parts.push(radio);
  }
  return parts.join(' ');
}

// Badge shown for the member: one of the StatusBadge variants.
function badgeFor(member) {
  if (member.issues.some(issue => UNREACHABLE.includes(issue))) return { badgeVariant: 'no_signal', summaryGroup: 'danger' };
  if (member.issues.includes('low_battery')) return { badgeVariant: 'low_battery', summaryGroup: 'warn' };
  const signalGroup = member.issues.includes('weak_signal') ? 'warn' : 'ok';
  if (member.signal === 'none') return { badgeVariant: 'no_signal_warning', summaryGroup: signalGroup };
  if (member.signal === 'weak') return { badgeVariant: 'weak', summaryGroup: signalGroup };
  if (member.signal === 'fair') return { badgeVariant: 'fair', summaryGroup: 'ok' };
  if (member.signal === 'good') return { badgeVariant: 'good', summaryGroup: 'ok' };
  // "unavailable": the phone has not reported a usable signal, so claim nothing about it.
  return { badgeVariant: 'unavailable', summaryGroup: 'ok' };
}

export function toMember(member, { selfPhone, leaderPhone, now = Date.now() }) {
  const { badgeVariant, summaryGroup } = badgeFor(member);
  const checkedIn = member.lastCheckInAt != null;
  const lastSeenMinutes = checkedIn ? Math.max(0, Math.floor((now - member.lastCheckInAt) / MINUTE)) : undefined;
  const reconnectedAt = member.lastCheckInRecovery?.reconnectedAt;
  const recoveryNotice = reconnectedAt == null ? null
    : `Reconnected after a missed check-in · ${new Date(reconnectedAt).toLocaleString([], {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })}`;
  const isSelf = member.phone === selfPhone;
  return {
    id: member.phone,
    phone: member.phone,
    name: isSelf ? `${member.name} (you)` : member.name,
    initials: initials(member.name),
    isSelf,
    isLeader: member.phone === leaderPhone,
    status: member.status,
    issues: member.issues,
    badgeVariant, summaryGroup,
    avatarStatus: summaryGroup,
    lastSeenMinutes,
    recoveryNotice,
    subtitle: checkedIn ? '' : 'Not checked in yet',
    missedHeartbeats: member.issues.includes('missed_check_in') ? 1 : 0,
    reason: reasonText(member),
    lat: member.location?.latitude,
    lng: member.location?.longitude,
    battery: member.battery,
    signal: member.signal,
    telemetry: member.telemetry,
  };
}
