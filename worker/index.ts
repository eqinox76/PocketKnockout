const ALLOWED_HOSTS = new Set([
  'query1.finance.yahoo.com',
  'www.hsbc-zertifikate.de',
  'www.sg-zertifikate.de',
  'markets.vontobel.com',
  'keyinvest-de.ubs.com',
]);

const ALLOWED_HEADERS = new Set([
  'accept',
  'content-type',
  'origin',
  'referer',
  'user-agent',
  'cookie',
]);

interface ProxyRequestBody {
  url?: unknown;
  method?: unknown;
  headers?: unknown;
  data?: unknown;
  disableRedirects?: unknown;
}

function readSetCookieHeader(headers: Headers): string | null {
  const cookies = (
    headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie?.();
  if (cookies && cookies.length > 0) {
    return cookies.join(', ');
  }
  return headers.get('set-cookie');
}

export async function handleProxyRequest(
  request: Request,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  let payload: ProxyRequestBody;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object') {
      return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    payload = parsed as ProxyRequestBody;
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { url, method, headers: rawHeaders, data, disableRedirects } = payload;

  if (method !== 'GET' && method !== 'POST') {
    return Response.json({ error: 'Unsupported method' }, { status: 400 });
  }

  if (typeof url !== 'string') {
    return Response.json({ error: 'Invalid URL' }, { status: 400 });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return Response.json({ error: 'Invalid URL' }, { status: 400 });
  }

  if (parsedUrl.protocol !== 'https:') {
    return Response.json({ error: 'Only HTTPS URLs are allowed' }, { status: 400 });
  }

  if (!ALLOWED_HOSTS.has(parsedUrl.hostname)) {
    return Response.json({ error: 'Host not allowed' }, { status: 403 });
  }

  const headers = new Headers();
  if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (typeof value === 'string' && ALLOWED_HEADERS.has(key.toLowerCase())) {
        headers.set(key, value);
      }
    }
  }

  let body: string | undefined;
  if (method === 'POST' && data !== undefined) {
    body = typeof data === 'string' ? data : JSON.stringify(data);
  }

  let upstream: Response;
  try {
    upstream = await fetchImpl(parsedUrl.toString(), {
      method,
      headers,
      body,
      redirect: disableRedirects === true ? 'manual' : 'follow',
    });
  } catch {
    return Response.json({ error: 'Upstream request failed' }, { status: 502 });
  }

  const text = await upstream.text();
  const responseHeaders: Record<string, string> = {};
  const setCookie = readSetCookieHeader(upstream.headers);
  if (setCookie) {
    responseHeaders['set-cookie'] = setCookie;
  }

  return Response.json({
    status: upstream.status,
    headers: responseHeaders,
    data: text,
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/proxy') {
      if (request.method !== 'POST') {
        return Response.json({ error: 'Method not allowed' }, { status: 405 });
      }
      return handleProxyRequest(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
