import assert from 'node:assert/strict';
import test from 'node:test';
import { buildKnockouts, getSpotStats, SYMBOL_BY_ID, SYMBOLS } from '../src/data/symbols.ts';
import {
  loadAllCachedEod,
  loadCachedEod,
  loadCachedFan,
  loadHistory,
  recordHistory,
  saveCachedEod,
  saveCachedFan,
} from '../src/storage.ts';
import type { CachedEod, CachedFan } from '../src/types.ts';

function withMockLocalStorage(run: (store: Map<string, string>) => void): void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size;
    },
  };

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: mockStorage,
  });

  try {
    run(map);
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', prevDescriptor);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }
}

test('EOD storage persists, reloads, and validates cached candles', () => {
  withMockLocalStorage((store) => {
    const sample: CachedEod = {
      candles: [
        { time: '2026-12-17', open: 20000, high: 20100, low: 19900, close: 20050 },
        { time: '2026-12-18', open: 20050, high: 20200, low: 20000, close: 20150 },
      ],
      eodThrough: '2026-12-18',
      fetchedAt: 1_766_060_000_000,
    };

    saveCachedEod('DAX', sample);
    assert.deepEqual(loadCachedEod('DAX'), sample);
    assert.equal(loadCachedEod('SPX'), null);

    const all = loadAllCachedEod(['DAX', 'SPX']);
    assert.deepEqual(Object.keys(all), ['DAX']);
    assert.deepEqual(all.DAX, sample);

    // Reject corrupt JSON, unsorted candles, duplicate dates, and bad prices
    store.set('pk.eod.v2.DAX', '{broken');
    assert.equal(loadCachedEod('DAX'), null);

    store.set(
      'pk.eod.v2.DAX',
      JSON.stringify({
        candles: [
          { time: '2026-12-18', open: 10, high: 11, low: 9, close: 10 },
          { time: '2026-12-17', open: 10, high: 11, low: 9, close: 10 },
        ],
        eodThrough: '2026-12-18',
        fetchedAt: 1000,
      }),
    );
    assert.equal(loadCachedEod('DAX'), null);

    store.set(
      'pk.eod.v2.DAX',
      JSON.stringify({
        candles: [
          { time: '2026-12-18', open: 10, high: 11, low: 9, close: -1 },
        ],
        eodThrough: '2026-12-18',
        fetchedAt: 1000,
      }),
    );
    assert.equal(loadCachedEod('DAX'), null);
  });
});

test('history storage loads fallback, filters invalid symbols, and moves recent symbol first', () => {
  withMockLocalStorage((store) => {
    const valid = new Set(SYMBOL_BY_ID.keys());
    const fallback = ['DAX', 'SPX', 'NVDA'];

    assert.deepEqual(loadHistory(valid, fallback), fallback);

    const next = recordHistory(fallback, 'EURUSD');
    assert.deepEqual(next, ['EURUSD', 'DAX', 'SPX', 'NVDA']);
    assert.deepEqual(loadHistory(valid, fallback), ['EURUSD', 'DAX', 'SPX', 'NVDA']);

    store.set('pk.history.v1', JSON.stringify(['UNKNOWN', 'SAP', 'SAP', 123]));
    assert.deepEqual(loadHistory(valid, fallback), ['SAP']);
  });
});

test('symbol catalog builds valid Yahoo mappings, spot stats, and KO barriers', () => {
  assert.equal(SYMBOLS.length, 6);
  const dax = SYMBOL_BY_ID.get('DAX')!;
  assert.equal(dax.yahooSymbol, '^GDAXI');

  const stats = getSpotStats([
    { time: '2026-12-17', open: 20000, high: 20100, low: 19900, close: 20000 },
    { time: '2026-12-18', open: 20000, high: 20300, low: 19950, close: 20200 },
  ]);
  assert.deepEqual(stats, { spot: 20200, changePct: 1, asOf: '2026-12-18' });
  assert.equal(getSpotStats([]), null);

  const kos = buildKnockouts(dax, stats.spot);
  assert.equal(kos.length, 8);
  for (const ko of kos) {
    if (ko.direction === 'short') assert.ok(ko.koBarrier > stats.spot);
    else assert.ok(ko.koBarrier < stats.spot);
    assert.ok(ko.leverage > 1);
  }
});

test('fan storage persists, reloads, and rejects invalid percentile ordering', () => {
  withMockLocalStorage((store) => {
    const sample: CachedFan = {
      asOf: '2026-12-18',
      sourceCount: 250,
      horizonDays: 126,
      runs: 1000,
      blockSize: 5,
      points: [
        { time: '2026-12-18', p05: 100, p25: 100, p50: 100, p75: 100, p95: 100 },
        { time: '2026-12-21', p05: 95, p25: 98, p50: 100.5, p75: 103, p95: 106 },
      ],
    };

    saveCachedFan('DAX', sample);
    assert.deepEqual(loadCachedFan('DAX'), sample);
    assert.equal(loadCachedFan('SPX'), null);

    store.set(
      'pk.fan.v1.DAX',
      JSON.stringify({
        ...sample,
        points: [
          sample.points[0],
          { time: '2026-12-21', p05: 105, p25: 98, p50: 100, p75: 103, p95: 106 },
        ],
      }),
    );
    assert.equal(loadCachedFan('DAX'), null);
  });
});
