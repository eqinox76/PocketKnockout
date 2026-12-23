import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDateInTimeZone,
  getExchangeDayInfo,
  parseYahooChartResponse,
  shouldUpdateEod,
} from '../src/data/eodLogic.ts';
import type { CachedEod } from '../src/types.ts';

function makeCache(dates: readonly string[], eodThrough: string): CachedEod {
  return {
    candles: dates.map((time) => ({
      time,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
    })),
    eodThrough,
    fetchedAt: 1_700_000_000_000,
  };
}

test('getExchangeDayInfo detects trading days, weekends, and timezone boundaries', () => {
  // Friday 2026-12-18 13:00 UTC -> Friday in Berlin & New York
  const fri = new Date('2026-12-18T13:00:00Z');
  assert.deepEqual(getExchangeDayInfo(fri, 'Europe/Berlin'), {
    isoDate: '2026-12-18',
    isTradingDay: true,
    latestTradingDate: '2026-12-18',
  });
  assert.deepEqual(getExchangeDayInfo(fri, 'America/New_York'), {
    isoDate: '2026-12-18',
    isTradingDay: true,
    latestTradingDate: '2026-12-18',
  });

  // Early UTC Friday 02:00 UTC -> Friday in Berlin (UTC+1), Thursday in NY (UTC-5)
  const earlyFriUtc = new Date('2026-12-18T02:00:00Z');
  assert.equal(getExchangeDayInfo(earlyFriUtc, 'Europe/Berlin').latestTradingDate, '2026-12-18');
  assert.equal(getExchangeDayInfo(earlyFriUtc, 'America/New_York').latestTradingDate, '2026-12-17');

  // Saturday 2026-12-19 and Sunday 2026-12-20 both roll back to Friday 2026-12-18
  const sat = new Date('2026-12-19T14:00:00Z');
  assert.deepEqual(getExchangeDayInfo(sat, 'Europe/Berlin'), {
    isoDate: '2026-12-19',
    isTradingDay: false,
    latestTradingDate: '2026-12-18',
  });
  const sun = new Date('2026-12-20T14:00:00Z');
  assert.deepEqual(getExchangeDayInfo(sun, 'America/New_York'), {
    isoDate: '2026-12-20',
    isTradingDay: false,
    latestTradingDate: '2026-12-18',
  });
});

test('shouldUpdateEod updates when cache missing, today trading day missing, or intraday incomplete', () => {
  const friday = new Date('2026-12-18T18:00:00Z');
  const saturday = new Date('2026-12-19T12:00:00Z');
  const sunday = new Date('2026-12-20T12:00:00Z');

  assert.equal(shouldUpdateEod(null, friday, 'Europe/Berlin'), true);
  assert.equal(shouldUpdateEod({ candles: [], eodThrough: '', fetchedAt: 0 }, friday, 'Europe/Berlin'), true);

  // Thursday cached on Friday -> needs update
  const thursdayOnly = makeCache(['2026-12-16', '2026-12-17'], '2026-12-17');
  assert.equal(shouldUpdateEod(thursdayOnly, friday, 'Europe/Berlin'), true);

  // Intraday Friday bar cached earlier while session was active -> eodThrough is still Thursday -> needs refresh
  const intradayFriday = makeCache(['2026-12-17', '2026-12-18'], '2026-12-17');
  assert.equal(shouldUpdateEod(intradayFriday, friday, 'Europe/Berlin'), true);

  // Finalized Friday EOD cached -> up to date on Friday, Saturday, and Sunday
  const fridayFinal = makeCache(['2026-12-17', '2026-12-18'], '2026-12-18');
  assert.equal(shouldUpdateEod(fridayFinal, friday, 'Europe/Berlin'), false);
  assert.equal(shouldUpdateEod(fridayFinal, saturday, 'Europe/Berlin'), false);
  assert.equal(shouldUpdateEod(fridayFinal, sunday, 'Europe/Berlin'), false);

  // Weekend but Friday is missing -> needs update
  assert.equal(shouldUpdateEod(thursdayOnly, saturday, 'Europe/Berlin'), true);
});

test('parseYahooChartResponse normalizes OHLC, sorts, deduplicates, and resolves FX timezones', () => {
  // 2026-07-14T23:00:00Z is 2026-07-15 00:00 in Europe/London (BST)
  const tsJuly14UtcNight = Math.floor(Date.parse('2026-07-14T23:00:00Z') / 1000);
  const tsJuly15UtcNight = Math.floor(Date.parse('2026-07-15T23:00:00Z') / 1000);
  assert.equal(formatDateInTimeZone(new Date(tsJuly14UtcNight * 1000), 'Europe/London'), '2026-07-15');

  const payload = {
    chart: {
      error: null,
      result: [
        {
          meta: {
            exchangeTimezoneName: 'Europe/London',
          },
          timestamp: [
            tsJuly15UtcNight, // out-of-order 2026-07-16
            tsJuly14UtcNight, // 2026-07-15
            tsJuly14UtcNight + 60, // duplicate 2026-07-15 (newer value wins)
            tsJuly15UtcNight + 86400, // null bar skipped
          ],
          indicators: {
            quote: [
              {
                open: [1.08, 1.07, 1.071, null],
                high: [1.09, 1.075, 1.072, 1.1],
                low: [1.075, 1.065, 1.076, 1.09], // note low > open in raw data, normalized to min
                close: [1.085, 1.072, 1.078, 1.095],
              },
            ],
          },
        },
      ],
    },
  };

  const nowMs = Date.parse('2026-07-17T12:00:00Z');
  const parsed = parseYahooChartResponse(payload, 'UTC', nowMs);

  assert.equal(parsed.candles.length, 2);
  assert.equal(parsed.candles[0].time, '2026-07-15');
  assert.equal(parsed.candles[0].close, 1.078);
  assert.equal(parsed.candles[0].low, 1.071); // min(open=1.071, high=1.072, low=1.076, close=1.078)
  assert.equal(parsed.candles[0].high, 1.078);
  assert.equal(parsed.candles[1].time, '2026-07-16');
  assert.equal(parsed.eodThrough, '2026-07-16');
  assert.equal(parsed.fetchedAt, nowMs);
});

test('parseYahooChartResponse marks eodThrough accurately during active session vs after close', () => {
  const tsThu = Math.floor(Date.parse('2026-12-17T08:00:00Z') / 1000);
  const tsFri = Math.floor(Date.parse('2026-12-18T08:00:00Z') / 1000);
  const sessionStartFri = Math.floor(Date.parse('2026-12-18T08:00:00Z') / 1000);
  const sessionEndFri = Math.floor(Date.parse('2026-12-18T16:30:00Z') / 1000);

  const makePayload = (regularStart: number, regularEnd: number) => ({
    chart: {
      error: null,
      result: [
        {
          meta: {
            exchangeTimezoneName: 'Europe/Berlin',
            currentTradingPeriod: {
              regular: { start: regularStart, end: regularEnd },
            },
          },
          timestamp: [tsThu, tsFri],
          indicators: {
            quote: [
              {
                open: [20000, 20100],
                high: [20150, 20250],
                low: [19950, 20050],
                close: [20100, 20200],
              },
            ],
          },
        },
      ],
    },
  });

  // During Friday active session -> eodThrough stays Thursday
  const duringSession = parseYahooChartResponse(
    makePayload(sessionStartFri, sessionEndFri),
    'Europe/Berlin',
    Date.parse('2026-12-18T12:00:00Z'),
  );
  assert.equal(duringSession.eodThrough, '2026-12-17');

  // After Friday close -> eodThrough advances to Friday
  const afterClose = parseYahooChartResponse(
    makePayload(sessionStartFri, sessionEndFri),
    'Europe/Berlin',
    Date.parse('2026-12-18T17:00:00Z'),
  );
  assert.equal(afterClose.eodThrough, '2026-12-18');

  // Rolled-over regular trading period pointing to Monday 2026-12-21 on Friday evening -> eodThrough is still Friday
  const nextMonStart = Math.floor(Date.parse('2026-12-21T08:00:00Z') / 1000);
  const nextMonEnd = Math.floor(Date.parse('2026-12-21T16:30:00Z') / 1000);
  const rolledOver = parseYahooChartResponse(
    makePayload(nextMonStart, nextMonEnd),
    'Europe/Berlin',
    Date.parse('2026-12-18T18:00:00Z'),
  );
  assert.equal(rolledOver.eodThrough, '2026-12-18');
});

test('parseYahooChartResponse rejects error payloads and empty bar sets', () => {
  assert.throws(
    () =>
      parseYahooChartResponse(
        { chart: { error: { description: 'Not found' }, result: null } },
        'UTC',
        Date.now(),
      ),
    /Not found/,
  );

  assert.throws(
    () =>
      parseYahooChartResponse(
        {
          chart: {
            error: null,
            result: [
              {
                timestamp: [1_700_000_000],
                indicators: { quote: [{ open: [null], high: [null], low: [null], close: [null] }] },
              },
            ],
          },
        },
        'UTC',
        Date.now(),
      ),
    /No valid EOD candles/,
  );
});

test('parseYahooChartResponse records trailingNullDate only for trailing weekday null bars', () => {
  const tsFri = Math.floor(Date.parse('2026-12-18T08:00:00Z') / 1000);
  const tsSat = Math.floor(Date.parse('2026-12-19T08:00:00Z') / 1000);
  const tsMon = Math.floor(Date.parse('2026-12-21T08:00:00Z') / 1000);
  const tsTue = Math.floor(Date.parse('2026-12-22T08:00:00Z') / 1000);

  const makePayload = (
    timestamps: number[],
    closes: Array<number | null>,
  ) => ({
    chart: {
      error: null,
      result: [
        {
          meta: { exchangeTimezoneName: 'Europe/Berlin' },
          timestamp: timestamps,
          indicators: {
            quote: [
              {
                open: closes,
                high: closes,
                low: closes,
                close: closes,
              },
            ],
          },
        },
      ],
    },
  });

  // Trailing Tuesday null bar -> flagged
  const weekdayNull = parseYahooChartResponse(
    makePayload([tsMon, tsTue], [25787, null]),
    'Europe/Berlin',
    Date.parse('2026-12-23T05:00:00Z'),
  );
  assert.equal(weekdayNull.eodThrough, '2026-12-21');
  assert.equal(weekdayNull.trailingNullDate, '2026-12-22');

  // Trailing Saturday null bar -> ignored
  const weekendNull = parseYahooChartResponse(
    makePayload([tsFri, tsSat], [25500, null]),
    'Europe/Berlin',
    Date.parse('2026-12-20T12:00:00Z'),
  );
  assert.equal(weekendNull.trailingNullDate, undefined);

  // Earlier null bar followed by valid later bar -> ignored
  const historicalNull = parseYahooChartResponse(
    makePayload([tsFri, tsMon, tsTue], [25500, null, 25950]),
    'Europe/Berlin',
    Date.parse('2026-12-23T05:00:00Z'),
  );
  assert.equal(historicalNull.trailingNullDate, undefined);
});
