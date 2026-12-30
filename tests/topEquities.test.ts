import assert from 'node:assert/strict';
import test from 'node:test';
import {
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

test('all top equities are included in SYMBOLS and share SYMBOL_BY_ID references', () => {
  const symbolSet = new Set(SYMBOLS);
  for (const region of ['world', 'europe'] as const) {
    for (const s of TOP_EQUITIES_BY_REGION[region]) {
      assert.equal(symbolSet.has(s), true, `${s.symbol} missing from SYMBOLS`);
      assert.strictEqual(SYMBOL_BY_ID.get(s.symbol), s);
    }
  }
  assert.equal(SYMBOLS.length, 29);

  assert.equal(hasIssuers(SYMBOL_BY_ID.get('NVDA')!), true);
  assert.equal(hasIssuers(SYMBOL_BY_ID.get('SAP')!), true);
  assert.equal(hasIssuers(SYMBOL_BY_ID.get('AAPL')!), false);
});
