import { parentPort, workerData } from 'node:worker_threads';
import { safeCollect } from './snapshot.js';
import { ingestHistory } from './history.js';
import { Store } from './store.js';

const { file, sources, collection } = workerData;
const store = new Store(file, collection);
const caches = new Map(sources.map(source => [source.id, {}]));
const samples = new Map();
const historyFailures = new Set();
let prunedAt = -Infinity;

function sampleKey(snapshot) {
  const value = ({ capacity, counts }) => [capacity, counts.active, counts.free + counts.backup];
  return JSON.stringify([value(snapshot), ...snapshot.pools.map(pool => [pool.id, ...value(pool)])]);
}

parentPort.on('message', () => {
  const startedAt = Date.now();
  if (startedAt < prunedAt || startedAt - prunedAt >= 5 * 60_000) {
    store.prune(startedAt);
    prunedAt = startedAt;
  }
  for (const source of sources) {
    const now = Date.now();
    const cache = caches.get(source.id);
    const previous = cache.snapshot;
    const result = safeCollect(source, collection, now, cache);
    const changed = Boolean(result.snapshot && result.snapshot !== previous);
    const history = ingestHistory(store, source, now, historyFailures.has(source.id));
    if (history.status === 'historyUnavailable') historyFailures.add(source.id);
    else historyFailures.delete(source.id);
    let samplingError = false;
    if (result.snapshot) {
      const last = samples.get(source.id);
      const bucket = Math.floor(now / 900_000);
      const key = last?.snapshot === result.snapshot ? last.key : sampleKey(result.snapshot);
      if (last?.bucket !== bucket || last?.key !== key) {
        try {
          store.sample(result.snapshot, now);
          samples.set(source.id, { bucket, key, snapshot: result.snapshot });
        } catch { samplingError = true; }
      } else if (last.snapshot !== result.snapshot) samples.set(source.id, { bucket, key, snapshot: result.snapshot });
    }
    parentPort.postMessage({ source: source.id, snapshot: changed ? result.snapshot : null, error: result.error,
      readAt: result.snapshot ? new Date(now).toISOString() : null, history, samplingError, checkedAt: now });
  }
  parentPort.postMessage({ complete: true });
});
