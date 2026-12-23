import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSpreadPct,
  filterKnockoutBands,
  getBandTargetRanges,
  getSolvedBarrierTargetRanges,
  isKnockoutsFresh,
  isPositionCertFresh,
  isSolvedKnockoutsFresh,
  parseGermanNumber,
  parseHsbcSnapshotResponse,
  parseHsbcUidlResponse,
  parseSgSearchResponse,
  parseUbsDetailResponse,
  parseUbsListResponse,
  parseVontobelSearchResponse,
  selectBestKnockouts,
  selectBestKnockoutsForTargets,
  type RawKnockoutCandidate,
} from '../src/data/knockoutLogic.ts';
import type {
  CachedKnockouts,
  CachedSolvedKnockouts,
  PositionCertInfo,
  SolvedBarrier,
  VolatilityBand,
} from '../src/types.ts';

const SAMPLE_BANDS: readonly VolatilityBand[] = [
  {
    key: '1m',
    label: '1M',
    horizonDays: 21,
    sampleReturns: 21,
    annualizedVol: 0.16,
    lower: 22000,
    upper: 26000,
    lowerPct: -8.3,
    upperPct: 8.3,
  },
];

function makeBand(
  key: '1y' | '1q' | '1m',
  horizonDays: number,
  annualizedVol: number,
): VolatilityBand {
  return {
    key,
    label: key.toUpperCase() as '1Y' | '1Q' | '1M',
    horizonDays,
    sampleReturns: horizonDays,
    annualizedVol,
    lower: 22000,
    upper: 26000,
    lowerPct: -8.3,
    upperPct: 8.3,
  };
}

test('filterKnockoutBands drops longer-term bands when shorter-term vol is higher', () => {
  const keys = (bands: readonly VolatilityBand[]) => filterKnockoutBands(bands).map((b) => b.key);

  // Normal regime: 1M <= 1Q <= 1Y -> keep all
  assert.deepEqual(
    keys([makeBand('1y', 252, 0.2), makeBand('1q', 63, 0.16), makeBand('1m', 21, 0.12)]),
    ['1y', '1q', '1m'],
  );

  // Equal vols -> keep all
  assert.deepEqual(
    keys([makeBand('1y', 252, 0.15), makeBand('1q', 63, 0.15), makeBand('1m', 21, 0.15)]),
    ['1y', '1q', '1m'],
  );

  // 1M spike above both 1Q and 1Y -> keep only 1M
  assert.deepEqual(
    keys([makeBand('1y', 252, 0.15), makeBand('1q', 63, 0.18), makeBand('1m', 21, 0.25)]),
    ['1m'],
  );

  // 1Q above 1Y, 1M calmed below 1Q -> drop 1Y, keep 1Q and 1M
  assert.deepEqual(
    keys([makeBand('1y', 252, 0.12), makeBand('1q', 63, 0.2), makeBand('1m', 21, 0.18)]),
    ['1q', '1m'],
  );

  // 1M above 1Q but still below 1Y -> drop 1Q, keep 1Y and 1M
  assert.deepEqual(
    keys([makeBand('1y', 252, 0.2), makeBand('1q', 63, 0.14), makeBand('1m', 21, 0.16)]),
    ['1y', '1m'],
  );

  assert.deepEqual(filterKnockoutBands([]), []);
});

test('getBandTargetRanges builds 1% buffer outside lower and upper band boundaries', () => {
  const ranges = getBandTargetRanges(SAMPLE_BANDS);
  assert.equal(ranges.length, 2);

  const shortTarget = ranges.find((r) => r.direction === 'short')!;
  assert.equal(shortTarget.bandKey, '1m');
  assert.equal(shortTarget.boundary, 26000);
  assert.equal(shortTarget.minBarrier, 26000);
  assert.equal(shortTarget.maxBarrier, 26260);

  const longTarget = ranges.find((r) => r.direction === 'long')!;
  assert.equal(longTarget.bandKey, '1m');
  assert.equal(longTarget.boundary, 22000);
  assert.equal(longTarget.minBarrier, 21780);
  assert.equal(longTarget.maxBarrier, 22000);
});

test('selectBestKnockouts picks lowest spread within 1% safe buffer and breaks ties by distance then ISIN', () => {
  const candidates: RawKnockoutCandidate[] = [
    // Long candidates: valid range is [21780, 22000]
    // Inside band (unsafe) -> rejected
    { isin: 'DE0000000001', issuer: 'SG', direction: 'long', koBarrier: 22001, leverage: 12, bid: 1.0, ask: 1.001 },
    // Beyond 1% buffer -> rejected
    { isin: 'DE0000000002', issuer: 'SG', direction: 'long', koBarrier: 21779, leverage: 9, bid: 1.0, ask: 1.001 },
    // Closest safe barrier but wider spread
    { isin: 'DE0000000003', issuer: 'HSBC', direction: 'long', koBarrier: 21995, leverage: 11, bid: 20.0, ask: 20.05 },
    // Further within 1% buffer but tighter spread -> MUST win
    { isin: 'DE0000000004', issuer: 'VON', direction: 'long', koBarrier: 21850, leverage: 10.2, bid: 21.49, ask: 21.5 },
    // Invalid quote (ask < bid) -> rejected
    { isin: 'DE0000000005', issuer: 'UBS', direction: 'long', koBarrier: 21900, leverage: 10.5, bid: 10.0, ask: 9.9 },

    // Short candidates: valid range is [26000, 26260]
    // Tie on spreadPct (0.1%), closer barrier wins
    { isin: 'DE0000000010', issuer: 'SG', direction: 'short', koBarrier: 26200, leverage: 10, bid: 9.99, ask: 10.0 },
    { isin: 'DE0000000011', issuer: 'HSBC', direction: 'short', koBarrier: 26050, leverage: 11, bid: 9.99, ask: 10.0 },
    // Same spread and same distance, lexicographically smaller ISIN wins
    { isin: 'DE0000000009', issuer: 'VON', direction: 'short', koBarrier: 26050, leverage: 11, bid: 9.99, ask: 10.0 },
    // Zero bid -> rejected
    { isin: 'DE0000000012', issuer: 'UBS', direction: 'short', koBarrier: 26010, leverage: 11.5, bid: 0, ask: 10.0 },
  ];

  const selected = selectBestKnockouts(candidates, SAMPLE_BANDS);
  assert.equal(selected.length, 2);

  const shortWinner = selected.find((c) => c.direction === 'short')!;
  assert.equal(shortWinner.isin, 'DE0000000009');
  assert.equal(shortWinner.issuer, 'VON');
  assert.ok(Math.abs(shortWinner.spreadPct - 0.1) < 1e-10);

  const longWinner = selected.find((c) => c.direction === 'long')!;
  assert.equal(longWinner.isin, 'DE0000000004');
  assert.equal(longWinner.issuer, 'VON');
  assert.equal(longWinner.bid, 21.49);
  assert.equal(longWinner.ask, 21.5);
  assert.ok(Math.abs(longWinner.spreadPct - computeSpreadPct(21.49, 21.5)!) < 1e-12);
});

test('isKnockoutsFresh checks matching EOD asOf date', () => {
  const cached: CachedKnockouts = { asOf: '2026-12-18', fetchedAt: 1_766_130_000_000, certs: [] };

  assert.equal(isKnockoutsFresh(null, '2026-12-18'), false);
  assert.equal(isKnockoutsFresh(cached, '2026-12-18'), true);
  assert.equal(isKnockoutsFresh(cached, '2026-12-19'), false);
});

test('parseGermanNumber parses localized numbers, strips units/HTML, and rejects placeholders', () => {
  assert.equal(parseGermanNumber('22.484,5924 Pkt.'), 22484.5924);
  assert.equal(parseGermanNumber('29,97 EUR'), 29.97);
  assert.equal(parseGermanNumber('7.653,9078&nbsp;Euro'), 7653.9078);
  assert.equal(parseGermanNumber('1,0656 USD'), 1.0656);
  assert.equal(parseGermanNumber('1000,00'), 1000);
  assert.equal(parseGermanNumber('--'), null);
  assert.equal(parseGermanNumber('n/a'), null);
  assert.equal(parseGermanNumber('k.A.'), null);
  assert.equal(parseGermanNumber(''), null);
});

test('parseHsbcUidlResponse extracts open-end matching-direction rows from nested UIDL HTML', () => {
  const tableHtml = `<table>
    <tr class="footable-header"><th>Header</th></tr>
    <tr>
      <td><div id="expandable-DE000HF40NW2-pre"></div></td>
      <td id="cid0option_type">Call</td>
      <td id="cid0expiry">open end<sup>1</sup></td>
      <td id="cid0barrier">22484,5924 Pkt.</td>
      <td id="cid0bid">29,97 EUR</td>
      <td id="cid0ask">29,99 EUR</td>
      <td id="cid0hebel">8,50</td>
    </tr>
    <tr>
      <td><div id="expandable-DE000HF40NW3-pre"></div></td>
      <td id="cid1option_type">Put</td>
      <td id="cid1expiry">open end</td>
      <td id="cid1barrier">26100,00 Pkt.</td>
      <td id="cid1bid">12,00 EUR</td>
      <td id="cid1ask">12,02 EUR</td>
      <td id="cid1hebel">20,00</td>
    </tr>
    <tr>
      <td><div id="expandable-DE000HF40NW4-pre"></div></td>
      <td id="cid2option_type">Call</td>
      <td id="cid2expiry">18.06.2027</td>
      <td id="cid2barrier">22400,00 Pkt.</td>
      <td id="cid2bid">30,00 EUR</td>
      <td id="cid2ask">30,02 EUR</td>
      <td id="cid2hebel">8,10</td>
    </tr>
  </table>`;

  const payload = { uidl: JSON.stringify({ changes: [['change', {}, tableHtml]] }) };
  const longs = parseHsbcUidlResponse(payload, 'long');
  assert.equal(longs.length, 1);
  assert.deepEqual(longs[0], {
    isin: 'DE000HF40NW2',
    issuer: 'HSBC',
    direction: 'long',
    koBarrier: 22484.5924,
    leverage: 8.5,
    bid: 29.97,
    ask: 29.99,
  });

  const shorts = parseHsbcUidlResponse(payload, 'short');
  assert.equal(shorts.length, 1);
  assert.equal(shorts[0].isin, 'DE000HF40NW3');
});

test('parseSgSearchResponse filters to active open-end products with valid quotes', () => {
  const payload = {
    Products: [
      {
        Isin: 'DE000SU3WQ55',
        PutOrCall: 'Call',
        BarrierTurboCertificate: 19988.62955,
        CurrentLeverage: 4.6295,
        Bid: 54.72,
        Offer: 54.73,
        MaturityDate: null,
        TodayBarrierHitDate: null,
      },
      {
        Isin: 'DE000FH05EJ1',
        PutOrCall: 'Put',
        BarrierTurboCertificate: 26100,
        CurrentLeverage: 12,
        Bid: 1.5,
        Offer: 1.51,
        MaturityDate: '2026-12-23T00:00:00',
        TodayBarrierHitDate: null,
      },
      {
        Isin: 'DE000FA04024',
        PutOrCall: 'Call',
        BarrierTurboCertificate: 17.918,
        CurrentLeverage: 3.75,
        Bid: 6.45,
        Offer: 0,
        MaturityDate: null,
        TodayBarrierHitDate: null,
      },
      {
        Isin: 'DE000FA04099',
        PutOrCall: 'Put',
        BarrierTurboCertificate: 26200,
        CurrentLeverage: 11,
        Bid: 5.0,
        Offer: 5.01,
        MaturityDate: null,
        TodayBarrierHitDate: '2026-12-18T10:00:00',
      },
    ],
  };

  const parsed = parseSgSearchResponse(payload);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], {
    isin: 'DE000SU3WQ55',
    issuer: 'SG',
    direction: 'long',
    koBarrier: 19988.62955,
    leverage: 4.6295,
    bid: 54.72,
    ask: 54.73,
  });
});

test('parseUbsListResponse extracts direct quotes and queues push placeholders', () => {
  const payload = {
    data: {
      rows: [
        {
          isin: { value: 'DE000UJ4YJ27' },
          koLevelRefCurAbsolute: { value: '22.000,0976&nbsp;Euro' },
          leverage: { value: '7,34' },
          bid: {
            value: {
              value: '--',
              pushMetaData: { subscribeString: 'sin:53054051|id_market:3231|EUR|bid|snapshot' },
            },
          },
          ask: {
            value: {
              value: '--',
              pushMetaData: { subscribeString: 'sin:53054051|id_market:3231|EUR|ask|snapshot' },
            },
          },
        },
        {
          isin: { value: 'DE000UJ4YJ99' },
          koLevelRefCurAbsolute: { value: '21.950,00&nbsp;Euro' },
          leverage: { value: '7,20' },
          bid: { value: { value: '35,10' } },
          ask: { value: { value: '35,12' } },
        },
      ],
    },
  };

  const { candidates, pendingPush } = parseUbsListResponse(payload, 'long');
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0], {
    isin: 'DE000UJ4YJ99',
    issuer: 'UBS',
    direction: 'long',
    koBarrier: 21950,
    leverage: 7.2,
    bid: 35.1,
    ask: 35.12,
  });
  assert.equal(pendingPush.length, 1);
  assert.equal(pendingPush[0].isin, 'DE000UJ4YJ27');
  assert.equal(pendingPush[0].bidSub, 'sin:53054051|id_market:3231|EUR|bid|snapshot');
});

test('parseVontobelSearchResponse handles Open-End Turbo (5) and Mini-Future (2) payloads', () => {
  const oePayload = {
    payload: {
      items: [
        {
          direction: 1,
          knockOut: 22001.7286,
          leverage: 7.31,
          primaryFeatures: [{ type: 16 }, { isin: 'DE000VJ70064', type: 27 }],
          price: { bid: 34.73, ask: 34.74 },
        },
      ],
    },
  };
  const oe = parseVontobelSearchResponse(oePayload, 5);
  assert.equal(oe.length, 1);
  assert.deepEqual(oe[0], {
    isin: 'DE000VJ70064',
    issuer: 'VON',
    direction: 'long',
    koBarrier: 22001.7286,
    leverage: 7.31,
    bid: 34.73,
    ask: 34.74,
  });

  const mfPayload = {
    payload: {
      items: [
        {
          direction: 2,
          stopLoss: 26010.0,
          leverage: 27.32,
          primaryFeatures: [{ isin: 'DE000BE7SNH7', type: 27 }],
          price: { bid: 9.35, ask: 9.36 },
        },
      ],
    },
  };
  const mf = parseVontobelSearchResponse(mfPayload, 2);
  assert.equal(mf.length, 1);
  assert.deepEqual(mf[0], {
    isin: 'DE000BE7SNH7',
    issuer: 'VON',
    direction: 'short',
    koBarrier: 26010,
    leverage: 27.32,
    bid: 9.35,
    ask: 9.36,
  });
});

test('getSolvedBarrierTargetRanges, selectBestKnockoutsForTargets, and isSolvedKnockoutsFresh work accurately', () => {
  const barriers: SolvedBarrier[] = [
    {
      key: '1m',
      label: '1M',
      horizonDays: 21,
      direction: 'long',
      sigma: 0.18,
      targetP: 0.05,
      financingRate: 0.045,
      barrier: 5500,
      barrierPct: -7.1,
      terminalBarrier: 5520,
    },
    {
      key: '1q',
      label: '1Q',
      horizonDays: 63,
      direction: 'short',
      sigma: 0.2,
      targetP: 0.02,
      financingRate: 0.045,
      barrier: 6600,
      barrierPct: 11.5,
      terminalBarrier: 6526,
    },
  ];

  const targets = getSolvedBarrierTargetRanges(barriers);
  assert.equal(targets.length, 2);
  assert.deepEqual(targets[0], {
    bandKey: '1m',
    direction: 'long',
    boundary: 5500,
    minBarrier: 5445,
    maxBarrier: 5500,
  });
  assert.deepEqual(targets[1], {
    bandKey: '1q',
    direction: 'short',
    boundary: 6600,
    minBarrier: 6600,
    maxBarrier: 6666,
  });

  const candidates: RawKnockoutCandidate[] = [
    { isin: 'DE0000000101', issuer: 'HSBC', direction: 'long', koBarrier: 5490, leverage: 12, bid: 4.9, ask: 5.0 },
    { isin: 'DE0000000102', issuer: 'UBS', direction: 'long', koBarrier: 5460, leverage: 11, bid: 4.99, ask: 5.0 },
    { isin: 'DE0000000103', issuer: 'SG', direction: 'short', koBarrier: 6620, leverage: 9, bid: 7.98, ask: 8.0 },
  ];
  const selected = selectBestKnockoutsForTargets(candidates, targets);
  assert.equal(selected.length, 2);
  assert.equal(selected[0].isin, 'DE0000000102');
  assert.equal(selected[1].isin, 'DE0000000103');

  const cached: CachedSolvedKnockouts = {
    asOf: '2026-12-18',
    paramsKey: 'long:1m:5500',
    fetchedAt: 1_766_130_000_000,
    certs: selected,
  };
  assert.equal(isSolvedKnockoutsFresh(cached, '2026-12-18', 'long:1m:5500'), true);
  assert.equal(isSolvedKnockoutsFresh(cached, '2026-12-18', 'long:1m:5400'), false);
  assert.equal(isSolvedKnockoutsFresh(cached, '2026-12-19', 'long:1m:5500'), false);
  assert.equal(isSolvedKnockoutsFresh(null, '2026-12-18', 'long:1m:5500'), false);
});

test('parseHsbcSnapshotResponse extracts quoted and unquoted snapshot details and rejects mismatches', () => {
  const html = `
    <table>
      <tr><td>Geldkurs*</td><td id="kursdaten20">2,82 EUR</td></tr>
      <tr><td>Briefkurs*</td><td id="kursdaten21">2,84 EUR</td></tr>
      <tr><td>Knock-out-Barriere</td><td id="stammdaten34">25.817,9044 Pkt.</td></tr>
      <tr><td>Optionsscheintyp</td><td id="stammdaten35">Call</td></tr>
      <tr><td>Hebel</td><td id="kennzahlen40">91,76</td></tr>
    </table>
  `;
  const payload = { uidl: JSON.stringify({ meta: 'DE000HF35221', changes: [html] }) };

  assert.deepEqual(parseHsbcSnapshotResponse(payload, 'DE000HF35221'), {
    isin: 'DE000HF35221',
    issuer: 'HSBC',
    direction: 'long',
    koBarrier: 25817.9044,
    leverage: 91.76,
    bid: 2.82,
    ask: 2.84,
  });

  // Wrong ISIN must return null
  assert.equal(parseHsbcSnapshotResponse(payload, 'DE000HF99999'), null);

  // Off-hours missing bid/ask still returns barrier/leverage/direction with null quotes
  const offHoursHtml = `
    <table>
      <tr><td>Geldkurs*</td><td>--</td></tr>
      <tr><td>Briefkurs*</td><td>--</td></tr>
      <tr><td>Stop-Loss-Barriere</td><td>26.500,00 Pkt.</td></tr>
      <tr><td>Optionsscheintyp</td><td>Put</td></tr>
      <tr><td>Hebel</td><td>14,25</td></tr>
    </table>
  `;
  const offHoursPayload = {
    uidl: JSON.stringify({ meta: 'DE000HF40NW3', changes: [offHoursHtml] }),
  };
  assert.deepEqual(parseHsbcSnapshotResponse(offHoursPayload, 'DE000HF40NW3'), {
    isin: 'DE000HF40NW3',
    issuer: 'HSBC',
    direction: 'short',
    koBarrier: 26500,
    leverage: 14.25,
    bid: null,
    ask: null,
  });
});

test('parseUbsDetailResponse handles OpenEndTurbo fallback, MiniFuture barrier, push quotes, and mismatches', () => {
  const turboPayload = {
    data: {
      instrumentDataLeft: {
        keyFacts: {
          data: {
            isin: { value: 'DE000UL87L87' },
            type: { value: 'Open End Turbo Call' },
            financingLevelRefCurAbsolute: { value: '7.660,2282&nbsp;Euro' },
          },
        },
      },
      instrumentDataRight: {
        keyFigures: {
          data: {
            leverage: { value: '1,42' },
          },
        },
      },
      sellBuyBoxData: {
        bid: {
          value: {
            value: '--',
            pushMetaData: { subscribeString: 'sin:40066874|id_market:3231|EUR|bid|snapshot' },
          },
        },
        ask: {
          value: {
            value: '--',
            pushMetaData: { subscribeString: 'sin:40066874|id_market:3231|EUR|ask|snapshot' },
          },
        },
      },
    },
  };

  const turboParsed = parseUbsDetailResponse(turboPayload, 'DE000UL87L87');
  assert.deepEqual(turboParsed.cert, {
    isin: 'DE000UL87L87',
    issuer: 'UBS',
    direction: 'long',
    koBarrier: 7660.2282,
    leverage: 1.42,
    bid: null,
    ask: null,
  });
  assert.deepEqual(turboParsed.pendingPush, {
    isin: 'DE000UL87L87',
    direction: 'long',
    koBarrier: 7660.2282,
    leverage: 1.42,
    bidSub: 'sin:40066874|id_market:3231|EUR|bid|snapshot',
    askSub: 'sin:40066874|id_market:3231|EUR|ask|snapshot',
  });

  // MiniFuture prefers koLevelRefCurAbsolute over financingLevelRefCurAbsolute
  const miniPayload = {
    data: {
      instrumentDataLeft: {
        keyFacts: {
          data: {
            isin: { value: 'DE000UH817R9' },
            type: { value: 'Mini Future Short' },
            koLevelRefCurAbsolute: { value: '27.100,50&nbsp;Euro' },
            financingLevelRefCurAbsolute: { value: '27.600,00&nbsp;Euro' },
          },
        },
      },
      instrumentDataRight: {
        keyFigures: {
          data: {
            leverage: { value: '8,15' },
          },
        },
      },
      sellBuyBoxData: {
        bid: { value: { value: '29,50' } },
        ask: { value: { value: '29,55' } },
      },
    },
  };
  const miniParsed = parseUbsDetailResponse(miniPayload, 'DE000UH817R9');
  assert.deepEqual(miniParsed.cert, {
    isin: 'DE000UH817R9',
    issuer: 'UBS',
    direction: 'short',
    koBarrier: 27100.5,
    leverage: 8.15,
    bid: 29.5,
    ask: 29.55,
  });
  assert.equal(miniParsed.pendingPush, null);

  // Mismatched ISIN returns null
  assert.deepEqual(parseUbsDetailResponse(miniPayload, 'DE000UH99999'), {
    cert: null,
    pendingPush: null,
  });
});

test('isPositionCertFresh checks matching EOD asOf date', () => {
  const cached: PositionCertInfo = {
    isin: 'DE000UL87L87',
    issuer: 'UBS',
    direction: 'long',
    leverage: 1.42,
    koBarrier: 7660.2282,
    bid: null,
    ask: null,
    spreadPct: null,
    asOf: '2026-12-22',
    fetchedAt: 1_766_400_000_000,
  };
  assert.equal(isPositionCertFresh(null, '2026-12-22'), false);
  assert.equal(isPositionCertFresh(cached, '2026-12-22'), true);
  assert.equal(isPositionCertFresh(cached, '2026-12-23'), false);
});
