import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_SYMBOL_BY_ID,
  ALL_SYMBOL_IDS,
  hasIssuers,
  SYMBOL_BY_ID,
  SYMBOLS,
  TOP_EQUITIES_BY_REGION,
} from '../src/data/symbols.ts';

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

test('TOP_EQUITIES_BY_REGION contains 10 unique equities per region with valid timezones', () => {
  for (const region of ['world', 'europe'] as const) {
    const list = TOP_EQUITIES_BY_REGION[region];
    assert.equal(list.length, 10, `${region} should have 10 equities`);

    const seen = new Set<string>();
    for (const item of list) {
      assert.equal(seen.has(item.symbol), false, `duplicate ${item.symbol} in ${region}`);
      seen.add(item.symbol);
      assert.equal(item.assetClass, 'Equity');
      assert.ok(item.name.length > 0);
      assert.ok(item.yahooSymbol.length > 0);
      assert.equal(isValidTimeZone(item.exchangeTz), true, `invalid tz for ${item.symbol}`);
      assert.equal(item.decimals, 2);
    }
  }
});

test('overlapping top equities reuse issuer-mapped SYMBOLS entries and ALL_SYMBOL_BY_ID resolves all', () => {
  const nvda = TOP_EQUITIES_BY_REGION.world.find((s) => s.symbol === 'NVDA');
  const sap = TOP_EQUITIES_BY_REGION.europe.find((s) => s.symbol === 'SAP');
  const aapl = TOP_EQUITIES_BY_REGION.world.find((s) => s.symbol === 'AAPL');

  assert.strictEqual(nvda, SYMBOL_BY_ID.get('NVDA'));
  assert.strictEqual(sap, SYMBOL_BY_ID.get('SAP'));
  assert.equal(hasIssuers(nvda!), true);
  assert.equal(hasIssuers(sap!), true);
  assert.equal(hasIssuers(aapl!), false);

  for (const s of SYMBOLS) {
    assert.strictEqual(ALL_SYMBOL_BY_ID.get(s.symbol), s);
  }
  for (const region of ['world', 'europe'] as const) {
    for (const s of TOP_EQUITIES_BY_REGION[region]) {
      assert.strictEqual(ALL_SYMBOL_BY_ID.get(s.symbol), s);
    }
  }
  assert.equal(ALL_SYMBOL_IDS.length, ALL_SYMBOL_BY_ID.size);
  assert.equal(ALL_SYMBOL_BY_ID.size, SYMBOLS.length + 18);
});
