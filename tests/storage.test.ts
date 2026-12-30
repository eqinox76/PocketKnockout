import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getSpotStats,
  hasIssuers,
  sortUnderlyingsByPosition,
  SYMBOL_BY_ID,
  SYMBOLS,
} from '../src/data/symbols.ts';
import {
  DEFAULT_SOLVER_SETTINGS,
  isValidIsoDate,
  loadAllCachedEod,
  loadCachedEod,
  loadCachedFan,
  loadCachedSolvedKnockouts,
  loadPositionCert,
  loadPositions,
  loadPositionValuesBySymbol,
  loadSolverSettings,
  normalizeIsin,
  parsePositionPrice,
  saveCachedEod,
  saveCachedFan,
  saveCachedSolvedKnockouts,
  savePositionCert,
  savePositions,
  saveSolverSettings,
} from '../src/storage.ts';
import type {
  CachedEod,
  CachedFan,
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

test('loadPositionValuesBySymbol sums live bid or buyPrice fallback per symbol and sortUnderlyingsByPosition sorts by value desc then name desc', () => {
  withMockLocalStorage(() => {
    savePositions('DAX', [
      { id: 'd1', isin: 'DE000VJ70064', buyDate: '2026-12-20', buyPrice: 10, size: 5 },
      { id: 'd2', isin: 'DE000HS12345', buyDate: '2026-12-21', buyPrice: 2, size: 100 },
    ]);
    savePositionCert({
      isin: 'DE000VJ70064',
      issuer: 'VON',
      direction: 'long',
      leverage: 7.31,
      koBarrier: 22000,
      bid: 20, // 5 * 20 = 100 (instead of 5 * 10 = 50)
      ask: 20.1,
      spreadPct: 0.4975,
      asOf: '2026-12-22',
      fetchedAt: 1_766_400_000_000,
    });
    savePositions('NVDA', [
      { id: 'n1', isin: 'DE000SG99999', buyDate: '2026-12-20', buyPrice: 5, size: 100 }, // 500
    ]);

    const values = loadPositionValuesBySymbol(SYMBOLS.map((s) => s.symbol));
    assert.deepEqual(values, { DAX: 300, NVDA: 500 });

    const sorted = sortUnderlyingsByPosition(SYMBOLS, values);
    assert.equal(sorted.length, SYMBOLS.length);
    assert.equal(sorted[0].symbol, 'NVDA');
    assert.equal(sorted[1].symbol, 'DAX');
    for (let i = 2; i < sorted.length - 1; i += 1) {
      assert.ok(
        sorted[i].name.localeCompare(sorted[i + 1].name) >= 0,
        `expected ${sorted[i].name} >= ${sorted[i + 1].name}`,
      );
    }
  });
});

test('symbol catalog provides valid Yahoo and issuer mappings plus spot stats', () => {
  assert.equal(SYMBOLS.length, 29);
  const dax = SYMBOL_BY_ID.get('DAX')!;
  assert.equal(dax.yahooSymbol, '^GDAXI');

  const sxxp = SYMBOL_BY_ID.get('SXXP')!;
  assert.equal(sxxp.yahooSymbol, '^STOXX');
  assert.equal(sxxp.issuers.vontobel, 141202225);

  const ukx = SYMBOL_BY_ID.get('UKX')!;
  assert.equal(ukx.yahooSymbol, '^FTSE');
  assert.equal(ukx.issuers.sg, 461);
  assert.equal(ukx.issuers.vontobel, 69);

  const ant = SYMBOL_BY_ID.get('ANT')!;
  assert.equal(ant.yahooSymbol, 'ANT');
  assert.equal(ant.issuers.hsbc, 'US03703U1079');
  assert.equal(ant.issuers.sg, 5963);
  assert.equal(ant.issuers.ubs, 70166469);
  assert.equal(ant.issuers.vontobel, 8008039004);

  const spcx = SYMBOL_BY_ID.get('SPCX')!;
  assert.equal(spcx.yahooSymbol, 'SPCX');
  assert.equal(spcx.issuers.hsbc, 'US84615Q1031');
  assert.equal(spcx.issuers.sg, 5816);
  assert.equal(spcx.issuers.ubs, 65120375);
  assert.equal(spcx.issuers.vontobel, 5909457359);

  const mstr = SYMBOL_BY_ID.get('MSTR')!;
  assert.equal(mstr.yahooSymbol, 'MSTR');
  assert.equal(mstr.issuers.hsbc, 'US5949724083');
  assert.equal(mstr.issuers.sg, 4016);

  const koSymbols = [
    'DAX',
    'SPX',
    'NDX',
    'SXXP',
    'UKX',
    'NVDA',
    'ANT',
    'SPCX',
    'SAP',
    'MSTR',
    'EURUSD',
  ];
  for (const id of koSymbols) {
    assert.equal(hasIssuers(SYMBOL_BY_ID.get(id)!), true, `${id} should have issuers`);
  }

  for (const sym of SYMBOLS) {
    assert.ok(sym.yahooSymbol.length > 0);
    const { hsbc, sg, ubs, vontobel } = sym.issuers;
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

test('solver settings persist, reload, and fall back safely on invalid values', () => {
  withMockLocalStorage((store) => {
    assert.deepEqual(loadSolverSettings(), DEFAULT_SOLVER_SETTINGS);

    const custom = {
      targetPMode: 0.02 as const,
      financingRate: 0.07 as const,
    };
    saveSolverSettings(custom);
    assert.deepEqual(loadSolverSettings(), custom);

    store.set(
      'pk.solver.v1',
      JSON.stringify({
        targetPMode: 0.99,
        financingRate: 0.07,
      }),
    );
    assert.deepEqual(loadSolverSettings(), {
      targetPMode: DEFAULT_SOLVER_SETTINGS.targetPMode,
      financingRate: 0.07,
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
      'pk.ko.v2.DAX',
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
