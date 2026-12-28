import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { handleProxyRequest } from '../worker/index.ts';

function makeProxyRequest(body: unknown): Request {
  return new Request('https://example.pages.dev/api/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('proxy rejects invalid JSON, unsupported methods, non-HTTPS URLs, and disallowed hosts', async () => {
  const unusedFetch: typeof fetch = async () => {
    throw new Error('fetch should not be called');
  };

  const badJson = await handleProxyRequest(makeProxyRequest('{not-json'), unusedFetch);
  assert.equal(badJson.status, 400);

  const nonObjectJson = await handleProxyRequest(makeProxyRequest('null'), unusedFetch);
  assert.equal(nonObjectJson.status, 400);

  const badMethod = await handleProxyRequest(
    makeProxyRequest({ url: 'https://query1.finance.yahoo.com/test', method: 'DELETE' }),
    unusedFetch,
  );
  assert.equal(badMethod.status, 400);

  const invalidUrl = await handleProxyRequest(
    makeProxyRequest({ url: 'not-a-url', method: 'GET' }),
    unusedFetch,
  );
  assert.equal(invalidUrl.status, 400);

  const httpUrl = await handleProxyRequest(
    makeProxyRequest({ url: 'http://query1.finance.yahoo.com/test', method: 'GET' }),
    unusedFetch,
  );
  assert.equal(httpUrl.status, 400);

  const disallowedHost = await handleProxyRequest(
    makeProxyRequest({ url: 'https://evil.example.com/data', method: 'GET' }),
    unusedFetch,
  );
  assert.equal(disallowedHost.status, 403);
});

test('proxy forwards allowed GET request and strips non-allowlisted headers', async () => {
  let seenUrl = '';
  let seenInit: RequestInit | undefined;

  const fakeFetch: typeof fetch = async (input, init) => {
    seenUrl = String(input);
    seenInit = init;
    return new Response('{"chart":{}}', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await handleProxyRequest(
    makeProxyRequest({
      url: 'https://query1.finance.yahoo.com/v8/finance/chart/%5EGDAXI?range=5y',
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TestAgent/1.0',
        'X-Forbidden': 'should-be-dropped',
        Authorization: 'Bearer secret',
      },
    }),
    fakeFetch,
  );

  assert.equal(res.status, 200);
  assert.equal(seenUrl, 'https://query1.finance.yahoo.com/v8/finance/chart/%5EGDAXI?range=5y');
  assert.equal(seenInit?.method, 'GET');
  assert.equal(seenInit?.redirect, 'follow');

  const sentHeaders = new Headers(seenInit?.headers);
  assert.equal(sentHeaders.get('accept'), 'application/json');
  assert.equal(sentHeaders.get('user-agent'), 'TestAgent/1.0');
  assert.equal(sentHeaders.get('x-forbidden'), null);
  assert.equal(sentHeaders.get('authorization'), null);

  assert.deepEqual(await res.json(), {
    status: 200,
    headers: {},
    data: '{"chart":{}}',
  });
});

test('proxy forwards POST with raw string body and JSON object body', async () => {
  const seenBodies: (BodyInit | null | undefined)[] = [];

  const fakeFetch: typeof fetch = async (_input, init) => {
    seenBodies.push(init?.body);
    return new Response('ok', { status: 201 });
  };

  const hsbcRes = await handleProxyRequest(
    makeProxyRequest({
      url: 'https://www.hsbc-zertifikate.de/web-htde-tip-zertifikate-main/',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://www.hsbc-zertifikate.de',
        Referer: 'https://www.hsbc-zertifikate.de/home/details',
      },
      data: 'v-browserDetails=1&theme=hsbc',
    }),
    fakeFetch,
  );
  assert.equal(hsbcRes.status, 200);

  const vontobelRes = await handleProxyRequest(
    makeProxyRequest({
      url: 'https://markets.vontobel.com/api/v1/products/search?c=de-de',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { productType: 5, page: 0 },
    }),
    fakeFetch,
  );
  assert.equal(vontobelRes.status, 200);

  assert.equal(seenBodies[0], 'v-browserDetails=1&theme=hsbc');
  assert.equal(seenBodies[1], JSON.stringify({ productType: 5, page: 0 }));
});

test('proxy supports disableRedirects and returns set-cookie header', async () => {
  let seenRedirect: RequestRedirect | undefined;

  const fakeFetch: typeof fetch = async (_input, init) => {
    seenRedirect = init?.redirect;
    const headers = new Headers();
    headers.append('set-cookie', 'ubs_disclaimer=1; Path=/; HttpOnly');
    headers.append('set-cookie', 'session=abc; Path=/');
    return new Response('', { status: 302, headers });
  };

  const res = await handleProxyRequest(
    makeProxyRequest({
      url: 'https://keyinvest-de.ubs.com/disclaimer/disclaimer-page/accept',
      method: 'GET',
      disableRedirects: true,
    }),
    fakeFetch,
  );

  assert.equal(res.status, 200);
  assert.equal(seenRedirect, 'manual');
  assert.deepEqual(await res.json(), {
    status: 302,
    headers: {
      'set-cookie': 'ubs_disclaimer=1; Path=/; HttpOnly, session=abc; Path=/',
    },
    data: '',
  });
});

test('proxy returns 502 when upstream fetch throws', async () => {
  const failingFetch: typeof fetch = async () => {
    throw new Error('network down');
  };

  const res = await handleProxyRequest(
    makeProxyRequest({
      url: 'https://www.sg-zertifikate.de/EmcWebApi/api/ProductSearch/Search',
      method: 'GET',
    }),
    failingFetch,
  );

  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'Upstream request failed' });
});

test('worker returns 405 for GET /api/proxy and 404 for unknown API paths', async () => {
  const getRes = await worker.fetch(new Request('https://example.workers.dev/api/proxy'));
  assert.equal(getRes.status, 405);
  assert.deepEqual(await getRes.json(), { error: 'Method not allowed' });

  const notFoundRes = await worker.fetch(new Request('https://example.workers.dev/api/other'));
  assert.equal(notFoundRes.status, 404);
});

