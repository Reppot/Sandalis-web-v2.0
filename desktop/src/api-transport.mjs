import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';

export const API_WARMUP_TIMEOUT_MS = 75_000;
export const API_RETRY_DELAYS_MS = [5_000, 15_000];

export const diagnosticRoute = (pathname) => pathname.replace(/\/[0-9a-f-]{12,}(?=\/|$)/gi, '/:id');

function bodyByteLength(body) {
  if (typeof body === 'string') return Buffer.byteLength(body);
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  return 0;
}

function isTransientApiFailure(failure, diagnosticErrorDetails) {
  const details = diagnosticErrorDetails(failure);
  return /ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE/i
    .test(`${details.errorCode ?? ''} ${details.errorMessage ?? ''}`);
}

function proxyKinds(config) {
  const modes = String(config ?? '').match(/(?:^|[;\s])(DIRECT|PROXY|HTTPS|SOCKS4|SOCKS5|QUIC)(?=$|[;\s])/gi) ?? [];
  return [...new Set(modes.map((mode) => mode.trim().toUpperCase()))];
}

/** Fixed-origin API transport and network diagnostics for the desktop shell. */
export function createApiTransport({
  serverUrl,
  diagnostics,
  diagnosticErrorDetails,
  network,
  dnsLookup = lookup,
  retryDelaysMs = API_RETRY_DELAYS_MS,
  warmupTimeoutMs = API_WARMUP_TIMEOUT_MS,
}) {
  let lastConnectivityProbeAt = 0;
  let connectivityProbePromise = null;

  async function fetchServerApi(ses, endpoint, init = {}, {
    timeoutMs = warmupTimeoutMs, retryTransient = false, retries = 0, requestId = null,
  } = {}) {
    const target = new URL(endpoint);
    if (target.origin !== serverUrl || target.username || target.password) throw new Error('Invalid API origin');
    const method = String(init.method ?? 'GET').toUpperCase();
    const route = diagnosticRoute(target.pathname);
    const requestBytes = bodyByteLength(init.body);

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const currentRequestId = attempt === 0 && requestId ? requestId : randomUUID();
      const headers = new Headers(init.headers);
      headers.set('X-Chronum-Request-ID', currentRequestId);
      const startedAt = Date.now();
      diagnostics?.info('api.request.started', {
        requestId: currentRequestId, method, route, timeoutMs, attempt: attempt + 1,
        requestBytes, nativeAuthorizationAttached: headers.has('Authorization'),
      });

      try {
        const response = await ses.fetch(target.href, {
          ...init,
          method,
          headers,
          credentials: init.credentials ?? 'include',
          redirect: init.redirect ?? 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        diagnostics?.info('api.response', {
          requestId: currentRequestId, method, route, statusCode: response.status,
          durationMs: Date.now() - startedAt, requestBytes, responseType: response.type,
          redirected: response.redirected,
        });

        if (retryTransient && [502, 503, 504].includes(response.status) && attempt < retries) {
          const delayMs = retryDelaysMs[attempt] ?? 15_000;
          diagnostics?.warn('api.request.retry', {
            requestId: currentRequestId, method, route, attempt: attempt + 1,
            nextAttemptInMs: delayMs, statusCode: response.status,
          });
          await response.body?.cancel().catch(() => {});
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
        return response;
      } catch (failure) {
        diagnostics?.warn('api.request.failed', {
          requestId: currentRequestId, method, route, timeoutMs,
          durationMs: Date.now() - startedAt, attempt: attempt + 1,
          ...diagnosticErrorDetails(failure),
        });
        if (!retryTransient || !isTransientApiFailure(failure, diagnosticErrorDetails) || attempt >= retries) throw failure;
        const delayMs = retryDelaysMs[attempt] ?? 15_000;
        diagnostics?.warn('api.request.retry', {
          requestId: currentRequestId, method, route, attempt: attempt + 1,
          nextAttemptInMs: delayMs, reason: 'transient-transport-error',
        });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw new Error('API request retries exhausted');
  }

  function diagnosticUrl(value, base = undefined) {
    try {
      const url = new URL(value, base);
      return { origin: url.origin, route: diagnosticRoute(url.pathname) };
    } catch { return { origin: null, route: null }; }
  }

  function diagnoseApiConnectivity(ses, failedRequestId) {
    const now = Date.now();
    if (connectivityProbePromise) return connectivityProbePromise;
    if (now - lastConnectivityProbeAt < 60_000) {
      diagnostics?.info('network.diagnostic.skipped', { failedRequestId, reason: 'cooldown' });
      return Promise.resolve();
    }
    lastConnectivityProbeAt = now;
    connectivityProbePromise = (async () => {
      const host = new URL(serverUrl).hostname;
      const result = { failedRequestId, internetOnline: network.isOnline(), proxyModes: [], dns: null, apiHealth: null };
      const proxyStartedAt = Date.now();
      try {
        result.proxyModes = proxyKinds(await ses.resolveProxy(serverUrl));
        result.proxyResolutionMs = Date.now() - proxyStartedAt;
      } catch (failure) {
        result.proxyResolution = diagnosticErrorDetails(failure);
      }
      const dnsStartedAt = Date.now();
      try {
        const addresses = await dnsLookup(host, { all: true, verbatim: true });
        result.dns = { ok: true, addressCount: addresses.length, families: [...new Set(addresses.map(({ family }) => family))], durationMs: Date.now() - dnsStartedAt };
      } catch (failure) {
        result.dns = { ok: false, durationMs: Date.now() - dnsStartedAt, ...diagnosticErrorDetails(failure) };
      }
      const healthStartedAt = Date.now();
      try {
        const response = await fetchServerApi(ses, `${serverUrl}/api/v1/health/live`, {
          method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'manual',
        }, { timeoutMs: warmupTimeoutMs });
        result.apiHealth = { ok: response.status >= 200 && response.status < 300, statusCode: response.status, durationMs: Date.now() - healthStartedAt };
        await response.body?.cancel().catch(() => {});
      } catch (failure) {
        result.apiHealth = { ok: false, durationMs: Date.now() - healthStartedAt, ...diagnosticErrorDetails(failure) };
      }
      result.classification = result.apiHealth?.ok === true
        ? 'api-host-reachable-check-failed-route'
        : result.apiHealth?.statusCode >= 500
          ? 'api-service-error'
          : result.dns?.ok === false && result.apiHealth?.ok !== true
            ? 'dns-or-proxy-resolution-failure'
            : !result.internetOnline
              ? 'windows-reports-offline'
              : result.apiHealth?.statusCode
                ? 'api-returned-unexpected-status'
                : 'api-transport-unreachable';
      await diagnostics?.warn('network.diagnostic.completed', result);
    })().catch((failure) => diagnostics?.warn('network.diagnostic.failed', diagnosticErrorDetails(failure)))
      .finally(() => { connectivityProbePromise = null; });
    void diagnostics?.info('network.diagnostic.started', { failedRequestId, apiHealthRoute: '/api/v1/health/live' });
    return connectivityProbePromise;
  }

  async function waitForConnectivityProbe() {
    await connectivityProbePromise?.catch(() => {});
  }

  return { diagnoseApiConnectivity, diagnosticUrl, fetchServerApi, waitForConnectivityProbe };
}
