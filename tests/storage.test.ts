import assert from 'node:assert/strict';
import test from 'node:test';
import { getSpotStats, SYMBOL_BY_ID, SYMBOLS } from '../src/data/symbols.ts';
import {
  DEFAULT_SOLVER_SETTINGS,
  loadAllCachedEod,
  loadCachedEod,
  loadCachedFan,
  loadCachedKnockouts,
  loadCachedSolvedKnockouts,
  loadHistory,
  loadSolverSettings,
  recordHistory,
  saveCachedEod,
  saveCachedFan,
  saveCachedKnockouts,
  saveCachedSolvedKnockouts,
  saveSolverSettings,
} from '../src/storage.ts';
import type {
  CachedEod,
  CachedFan,
  CachedKnockouts,
  CachedSolvedKnockouts,
} from '../src/types.ts';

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

test('symbol catalog provides valid Yahoo and issuer mappings plus spot stats', () => {
  assert.equal(SYMBOLS.length, 6);
  const dax = SYMBOL_BY_ID.get('DAX')!;
  assert.equal(dax.yahooSymbol, '^GDAXI');

  for (const sym of SYMBOLS) {
    assert.ok(sym.issuers.hsbc.length > 0);
    assert.ok(sym.issuers.sg > 0);
    assert.ok(sym.issuers.ubs > 0);
    assert.ok(sym.issuers.vontobel > 0);
  }

  const stats = getSpotStats([
    { time: '2026-12-17', open: 20000, high: 20100, low: 19900, close: 20000 },
    { time: '2026-12-18', open: 20000, high: 20300, low: 19950, close: 20200 },
  ]);
  assert.deepEqual(stats, { spot: 20200, changePct: 1, asOf: '2026-12-18' });
  assert.equal(getSpotStats([]), null);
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

test('knockout storage persists, reloads, and rejects invalid certificates', () => {
  withMockLocalStorage((store) => {
    const sample: CachedKnockouts = {
      asOf: '2026-12-18',
      fetchedAt: 1_766_130_000_000,
      certs: [
        {
          isin: 'DE000VJ70064',
          issuer: 'VON',
          bandKey: '1m',
          direction: 'long',
          leverage: 7.31,
          koBarrier: 22001.7286,
          bid: 34.73,
          ask: 34.74,
          spreadPct: 0.028785,
        },
      ],
    };

    saveCachedKnockouts('DAX', sample);
    assert.deepEqual(loadCachedKnockouts('DAX'), sample);
    assert.equal(loadCachedKnockouts('SPX'), null);

    // Reject ask < bid
    store.set(
      'pk.ko.v1.DAX',
      JSON.stringify({
        ...sample,
        certs: [{ ...sample.certs[0], bid: 35.0, ask: 34.0 }],
      }),
    );
    assert.equal(loadCachedKnockouts('DAX'), null);

    // Reject unknown issuer
    store.set(
      'pk.ko.v1.DAX',
      JSON.stringify({
        ...sample,
        certs: [{ ...sample.certs[0], issuer: 'OTHER' }],
      }),
    );
    assert.equal(loadCachedKnockouts('DAX'), null);

    // Reject bad ISIN
    store.set(
      'pk.ko.v1.DAX',
      JSON.stringify({
        ...sample,
        certs: [{ ...sample.certs[0], isin: 'BAD' }],
      }),
    );
    assert.equal(loadCachedKnockouts('DAX'), null);
  });
});

test('solver settings persist, reload, and fall back safely on invalid values', () => {
  withMockLocalStorage((store) => {
    assert.deepEqual(loadSolverSettings(), DEFAULT_SOLVER_SETTINGS);

    const custom = {
      targetPMode: 0.02 as const,
      financingRate: 0.07 as const,
      chartOverlay: 'm1' as const,
    };
    saveSolverSettings(custom);
    assert.deepEqual(loadSolverSettings(), custom);

    store.set(
      'pk.solver.v1',
      JSON.stringify({
        targetPMode: 0.99,
        financingRate: 0.07,
        chartOverlay: 'invalid',
      }),
    );
    assert.deepEqual(loadSolverSettings(), {
      targetPMode: DEFAULT_SOLVER_SETTINGS.targetPMode,
      financingRate: 0.07,
      chartOverlay: DEFAULT_SOLVER_SETTINGS.chartOverlay,
    });

    store.set('pk.solver.v1', '{broken');
    assert.deepEqual(loadSolverSettings(), DEFAULT_SOLVER_SETTINGS);
  });
});

test('solved knockout storage persists, reloads, and rejects invalid records', () => {
  withMockLocalStorage((store) => {
    const sample: CachedSolvedKnockouts = {
      asOf: '2026-12-18',
      paramsKey: 'long:1m:22000',
      fetchedAt: 1_766_130_000_000,
      certs: [
        {
          isin: 'DE000VJ70064',
          issuer: 'VON',
          bandKey: '1m',
          direction: 'long',
          leverage: 7.31,
          koBarrier: 21950,
          bid: 34.73,
          ask: 34.74,
          spreadPct: 0.028785,
        },
      ],
    };

    saveCachedSolvedKnockouts('DAX', sample);
    assert.deepEqual(loadCachedSolvedKnockouts('DAX'), sample);
    assert.equal(loadCachedSolvedKnockouts('SPX'), null);

    store.set(
      'pk.m1ko.v1.DAX',
      JSON.stringify({
        ...sample,
        paramsKey: 123,
      }),
    );
    assert.equal(loadCachedSolvedKnockouts('DAX'), null);
  });
});
