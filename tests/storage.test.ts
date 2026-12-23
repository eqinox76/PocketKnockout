import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_HISTORY, getSpotStats, SYMBOL_BY_ID, SYMBOLS } from '../src/data/symbols.ts';
import {
  DEFAULT_SOLVER_SETTINGS,
  isValidIsoDate,
  loadAllCachedEod,
  loadCachedEod,
  loadCachedFan,
  loadCachedKnockouts,
  loadCachedSolvedKnockouts,
  loadHistory,
  loadPositionCert,
  loadPositions,
  loadSolverSettings,
  normalizeIsin,
  parsePositionPrice,
  recordHistory,
  saveCachedEod,
  saveCachedFan,
  saveCachedKnockouts,
  saveCachedSolvedKnockouts,
  savePositionCert,
  savePositions,
  saveSolverSettings,
} from '../src/storage.ts';
import type {
  CachedEod,
  CachedFan,
  CachedKnockouts,
  CachedSolvedKnockouts,
  KoPosition,
  PositionCertInfo,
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
  assert.equal(SYMBOLS.length, 7);
  const dax = SYMBOL_BY_ID.get('DAX')!;
  assert.equal(dax.yahooSymbol, '^GDAXI');

  const mstr = SYMBOL_BY_ID.get('MSTR')!;
  assert.equal(mstr.yahooSymbol, 'MSTR');
  assert.equal(mstr.issuers.hsbc, 'US5949724083');
  assert.equal(mstr.issuers.sg, 4016);

  assert.ok(DEFAULT_HISTORY.includes('MSTR'));
  assert.ok(DEFAULT_HISTORY.includes('EURUSD'));

  for (const sym of SYMBOLS) {
    const { hsbc, sg, ubs, vontobel } = sym.issuers;
    const configuredCount = [hsbc, sg, ubs, vontobel].filter((id) => id !== undefined).length;
    assert.ok(configuredCount >= 1);
    if (hsbc !== undefined) assert.ok(hsbc.length > 0);
    if (sg !== undefined) assert.ok(sg > 0);
    if (ubs !== undefined) assert.ok(ubs > 0);
    if (vontobel !== undefined) assert.ok(vontobel > 0);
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

test('positions storage persists, defaults legacy size to 1, cleans up empty lists, filters invalid items, and deduplicates by id', () => {
  withMockLocalStorage((store) => {
    const items: KoPosition[] = [
      { id: 'pos-1', isin: 'DE000VJ70064', buyDate: '2026-12-20', buyPrice: 12.34, size: 10 },
      { id: 'pos-2', isin: 'DE000HS12345', buyDate: '2026-12-18', buyPrice: 0.085, size: 250.5 },
    ];

    assert.deepEqual(loadPositions('DAX'), []);
    savePositions('DAX', items);
    assert.deepEqual(loadPositions('DAX'), items);
    assert.deepEqual(loadPositions('SPX'), []);

    store.set(
      'pk.positions.v1.DAX',
      JSON.stringify([
        items[0],
        items[0],
        { id: '', isin: 'DE000VJ70064', buyDate: '2026-12-20', buyPrice: 1, size: 1 },
        { id: 'bad-isin', isin: 'INVALID', buyDate: '2026-12-20', buyPrice: 1, size: 1 },
        { id: 'bad-date', isin: 'DE000VJ70064', buyDate: '2026-02-30', buyPrice: 1, size: 1 },
        { id: 'bad-price', isin: 'DE000VJ70064', buyDate: '2026-12-20', buyPrice: 0, size: 1 },
        { id: 'bad-size-zero', isin: 'DE000VJ70064', buyDate: '2026-12-20', buyPrice: 1, size: 0 },
        { id: 'bad-size-neg', isin: 'DE000VJ70064', buyDate: '2026-12-20', buyPrice: 1, size: -2 },
        { id: 'legacy-no-size', isin: 'DE000VJ70064', buyDate: '2026-12-19', buyPrice: 9.5 },
        items[1],
      ]),
    );
    assert.deepEqual(loadPositions('DAX'), [
      items[0],
      { id: 'legacy-no-size', isin: 'DE000VJ70064', buyDate: '2026-12-19', buyPrice: 9.5, size: 1 },
      items[1],
    ]);

    store.set('pk.positions.v1.DAX', '{broken');
    assert.deepEqual(loadPositions('DAX'), []);

    savePositions('DAX', items);
    assert.ok(store.has('pk.positions.v1.DAX'));
    savePositions('DAX', []);
    assert.equal(store.has('pk.positions.v1.DAX'), false);
  });
});

test('position cert cache persists valid quoted and unquoted entries and rejects invalid data', () => {
  withMockLocalStorage((store) => {
    const quoted: PositionCertInfo = {
      isin: 'DE000VJ70064',
      issuer: 'VON',
      direction: 'long',
      leverage: 7.31,
      koBarrier: 22001.7286,
      bid: 34.73,
      ask: 34.74,
      spreadPct: 0.0288,
      asOf: '2026-12-22',
      fetchedAt: 1_766_400_000_000,
    };
    const unquoted: PositionCertInfo = {
      ...quoted,
      isin: 'DE000UL87L87',
      issuer: 'UBS',
      bid: null,
      ask: null,
      spreadPct: null,
    };

    assert.equal(loadPositionCert('DE000VJ70064'), null);
    savePositionCert(quoted);
    assert.deepEqual(loadPositionCert('DE000VJ70064'), quoted);
    savePositionCert(unquoted);
    assert.deepEqual(loadPositionCert('DE000UL87L87'), unquoted);

    // Reject partial null quote
    store.set('pk.poscert.v1.DE000VJ70064', JSON.stringify({ ...quoted, ask: null }));
    assert.equal(loadPositionCert('DE000VJ70064'), null);

    // Reject ask < bid
    store.set('pk.poscert.v1.DE000VJ70064', JSON.stringify({ ...quoted, bid: 35, ask: 34 }));
    assert.equal(loadPositionCert('DE000VJ70064'), null);

    // Reject unknown issuer
    store.set('pk.poscert.v1.DE000VJ70064', JSON.stringify({ ...quoted, issuer: 'BAD' }));
    assert.equal(loadPositionCert('DE000VJ70064'), null);

    // Reject bad ISIN / bad date / negative spread
    store.set('pk.poscert.v1.DE000VJ70064', JSON.stringify({ ...quoted, isin: 'BAD' }));
    assert.equal(loadPositionCert('DE000VJ70064'), null);
    store.set('pk.poscert.v1.DE000VJ70064', JSON.stringify({ ...quoted, asOf: '2026-02-30' }));
    assert.equal(loadPositionCert('DE000VJ70064'), null);
    store.set('pk.poscert.v1.DE000VJ70064', JSON.stringify({ ...quoted, spreadPct: -1 }));
    assert.equal(loadPositionCert('DE000VJ70064'), null);
  });
});

test('position input helpers normalize ISINs, parse prices, and validate ISO calendar dates', () => {
  assert.equal(normalizeIsin(' de000 vj70 064 '), 'DE000VJ70064');
  assert.equal(normalizeIsin('DE000VJ7006'), null);
  assert.equal(normalizeIsin('12000VJ70064'), null);
  assert.equal(normalizeIsin('DE000VJ7006!'), null);

  assert.equal(parsePositionPrice('12.34'), 12.34);
  assert.equal(parsePositionPrice('12,34'), 12.34);
  assert.equal(parsePositionPrice(' 0,085 '), 0.085);
  assert.equal(parsePositionPrice('0'), null);
  assert.equal(parsePositionPrice('-5'), null);
  assert.equal(parsePositionPrice('1.2.3'), null);
  assert.equal(parsePositionPrice('abc'), null);
  assert.equal(parsePositionPrice(''), null);

  assert.equal(isValidIsoDate('2026-12-22'), true);
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('22.12.2026'), false);
});
