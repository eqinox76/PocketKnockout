import { Capacitor, CapacitorHttp } from '@capacitor/core';

export interface HttpRequestOptions {
  url: string;
  headers?: Record<string, string>;
  data?: unknown;
  disableRedirects?: boolean;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  data: unknown;
}

async function httpRequest(
  method: 'GET' | 'POST',
  options: HttpRequestOptions,
): Promise<HttpResponse> {
  if (Capacitor.isNativePlatform()) {
    const req = {
      url: options.url,
      headers: options.headers,
      disableRedirects: options.disableRedirects,
      connectTimeout: options.timeoutMs,
      readTimeout: options.timeoutMs,
    };
    const response =
      method === 'GET'
        ? await CapacitorHttp.get(req)
        : await CapacitorHttp.post({ ...req, data: options.data });

    return {
      status: response.status,
      headers: response.headers,
      data: response.data,
    };
  }

  const controller = new AbortController();
  const timer =
    options.timeoutMs !== undefined
      ? setTimeout(() => controller.abort(), options.timeoutMs)
      : undefined;

  try {
    const res = await fetch('/api/proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: options.url,
        method,
        headers: options.headers,
        data: options.data,
        disableRedirects: options.disableRedirects,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Proxy HTTP ${res.status}`);
    }

    return (await res.json()) as HttpResponse;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function httpGet(options: HttpRequestOptions): Promise<HttpResponse> {
  return httpRequest('GET', options);
}

export function httpPost(options: HttpRequestOptions): Promise<HttpResponse> {
  return httpRequest('POST', options);
}
