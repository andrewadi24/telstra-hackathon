// What the server's network availability answers mean on the map. No React or native code.
//
// An outage report says nothing about signal: a suburb with no outages can still be a dead zone.
// A check that failed or has not finished is never shown as "no outages".

export const MAX_ROUTE_SUBURBS = 12; // Telstra is asked about one suburb at a time.
const LISTED_SUBURBS = 3;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The coverage map is about 4G, so work that only touches 5G does not count against a suburb.
const only5G = (event) => /^\s*5g\s*$/i.test(event.technology ?? '');
const affects4G = (event) => !only5G(event);

// "2 Oct 08:00", in the phone's time zone.
export function formatWhen(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function earliest(events) {
  return [...events].sort((a, b) => (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity))[0];
}

/**
 * One suburb's report ({current, upcoming, scheduled}) boiled down to what the map shows.
 *
 * `level` is, worst first: 'outage', 'maintenance' (both now), 'soon' (next 24 hours), 'minor'
 * (5G only), 'later' or 'clear'. `areas` is what to shade: a list of MultiPolygon coordinates,
 * empty unless something affects 4G right now.
 */
export function summarizeSuburb(report, suburb) {
  const { current, upcoming, scheduled } = report;

  const now = current.filter(affects4G);
  if (now.length) {
    const unplanned = now.filter((event) => !event.planned);
    const level = unplanned.length ? 'outage' : 'maintenance';
    const shown = unplanned[0] ?? now[0];
    // Telstra's own outline where it sent one, otherwise the whole suburb.
    const areas = now.map((event) => event.area).filter(Boolean);
    if (areas.length < now.length && suburb) areas.push(suburb.polygons);
    return {
      level,
      label: level === 'outage' ? 'Outage now' : 'Planned maintenance now',
      detail: shown.endsAt ? `Until ${formatWhen(shown.endsAt)}` : 'No end time given',
      areas,
    };
  }

  const soon = upcoming.filter(affects4G);
  if (soon.length) {
    const shown = earliest(soon);
    return {
      level: 'soon',
      label: soon.every((event) => event.planned)
        ? 'Planned maintenance within 24 hours'
        : 'Outage expected within 24 hours',
      detail: shown.startsAt ? `From ${formatWhen(shown.startsAt)}` : null,
      areas: [],
    };
  }

  if (current.length || upcoming.length) {
    return { level: 'minor', label: '5G-only work or outage reported', detail: null, areas: [] };
  }

  if (scheduled.length) {
    const shown = earliest(scheduled);
    return {
      level: 'later',
      label: 'Work scheduled later',
      detail: shown.startsAt ? `From ${formatWhen(shown.startsAt)}` : null,
      areas: [],
    };
  }

  return { level: 'clear', label: 'No reported outages', detail: null, areas: [] };
}

const SEVERITY = ['outage', 'maintenance', 'soon'];
const plural = (count) => `${count} suburb${count === 1 ? '' : 's'}`;

/**
 * The route's network status. `results` is one {suburb, status, summary} per suburb that was asked
 * about, `status` being 'loading', 'ok' or 'error'. `total` counts the suburbs the route crosses,
 * and `outside` says that part of it is in no known suburb.
 *
 * Returns {tone, lines}. The tone is 'alert' (something now), 'warn' (something soon, or the check
 * is incomplete) or 'plain'.
 */
export function summarizeRoute({ results, total, outside }) {
  if (!results.length) return { tone: 'warn', lines: ['Network status not checked: no suburb data'] };

  const checked = results.filter((result) => result.status === 'ok');
  const loading = results.filter((result) => result.status === 'loading').length;
  const failed = results.filter((result) => result.status === 'error').length;
  const affected = checked
    .filter((result) => SEVERITY.includes(result.summary.level))
    .sort((a, b) => SEVERITY.indexOf(a.summary.level) - SEVERITY.indexOf(b.summary.level));

  const lines = affected
    .slice(0, LISTED_SUBURBS)
    .map((result) => `${result.suburb.name}: ${result.summary.label}`);
  if (affected.length > LISTED_SUBURBS) {
    lines.push(`+${affected.length - LISTED_SUBURBS} more affected`);
  }
  if (loading) lines.push(`Checking network status (${results.length - loading} of ${results.length})...`);
  if (failed) lines.push(`Couldn't check ${failed} of ${plural(results.length)}`);
  if (total > results.length) lines.push(`Only the first ${results.length} of ${total} suburbs were checked`);
  if (outside) lines.push('Part of the route is outside the suburb data');

  if (!lines.length) {
    return { tone: 'plain', lines: [`No 4G outages now or within 24 hours (${plural(checked.length)})`] };
  }
  const now = affected.some((result) => result.summary.level !== 'soon');
  const incomplete = failed > 0 || total > results.length || outside;
  return { tone: now ? 'alert' : affected.length || incomplete ? 'warn' : 'plain', lines };
}
