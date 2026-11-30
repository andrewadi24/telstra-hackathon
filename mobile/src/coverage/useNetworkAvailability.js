// Asks the server whether Telstra reports outages or planned work in some suburbs.
import { useEffect, useState } from 'react';
import { api } from '../tripClient';
import { summarizeSuburb } from './availability';

const FRESH_MS = 5 * 60_000; // As long as the server keeps an answer.
const RETRY_MS = 30_000;     // How long a failed check waits before it is tried again.
const PARALLEL = 2;

const answers = new Map(); // suburb key -> {status, at, summary or message}. Shared by all screens.
const pending = new Map(); // suburb key -> the request in progress

function isDue(key) {
  const answer = answers.get(key);
  if (!answer) return true;
  return Date.now() - answer.at >= (answer.status === 'ok' ? FRESH_MS : RETRY_MS);
}

function check(suburb) {
  if (!pending.has(suburb.key)) {
    const { name, state, postcode } = suburb;
    const query = `suburb=${encodeURIComponent(name)}&state=${state}&postcode=${postcode}`;
    pending.set(suburb.key, api(`/network-availability?${query}`)
      .then((report) => ({ status: 'ok', summary: summarizeSuburb(report, suburb) }))
      // Only the server's own explanations are worth showing, not a phone's "Aborted".
      .catch((error) => ({ status: 'error', message: error.status ? error.message : null }))
      .then((answer) => {
        answers.set(suburb.key, { ...answer, at: Date.now() });
        pending.delete(suburb.key);
      }));
  }
  return pending.get(suburb.key);
}

/**
 * One {suburb, status, summary, message} for each suburb given, in the same order. `status` is
 * 'loading', 'ok' or 'error'. An answer older than five minutes counts as loading again.
 */
export function useNetworkAvailability(suburbs) {
  const [, setVersion] = useState(0);
  const keys = suburbs.map((suburb) => suburb.key).join(';');

  useEffect(() => {
    if (!keys) return undefined;
    let active = true;
    const redraw = () => active && setVersion((version) => version + 1);

    function refresh() {
      const queue = suburbs.filter((suburb) => isDue(suburb.key));
      async function worker() {
        while (active && queue.length) {
          await check(queue.shift());
          redraw();
        }
      }
      for (let i = 0; i < PARALLEL; i += 1) worker();
      redraw(); // An answer may have gone stale.
    }

    refresh();
    const timer = setInterval(refresh, RETRY_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // The keys say which suburbs these are: a new array with the same ones changes nothing.
  }, [keys]);

  return suburbs.map((suburb) => {
    const answer = answers.get(suburb.key);
    const stale = answer?.status === 'ok' && Date.now() - answer.at >= FRESH_MS;
    return answer && !stale ? { ...answer, suburb } : { suburb, status: 'loading' };
  });
}
