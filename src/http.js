// -----------------------------------------------------------------------------
// The only network code: one HTTPS request to the provider chosen (Asana,
// ClickUp or Linear), with a timeout, the module's User-Agent, `Accept:
// application/json`, the provider's authentication, no redirect followed,
// and an answer read up to a bound.
//
// Every failure says whether a creation may have been done (`sent`):
//   - 'no'    : nothing was taken: 400, 401, 403, 404 (documented by the three
//               providers as errors answered before anything is done), a
//               GraphQL error of Linear naming an authentication, permission
//               or input problem, a redirect, a name or connection refused
//               before the request left;
//   - 'maybe' : the request may have been done (a timeout, a connection cut,
//               a 429, a 5xx, any other 4xx, a 2xx that does not read). Such
//               a creation is never tried again: a second try could be a
//               second task.
// The token travels in the Authorization header only; no message here ever
// contains it, nor what the provider answered in free text.
// -----------------------------------------------------------------------------

import { HTTP_TIMEOUT, MAX_ANSWER_BYTES, PROVIDERS, USER_AGENT } from './constants.js';

export class ApiError extends Error {
  /**
   * `code`: 'refused' (401), 'forbidden' (403), 'invalid' (400, 422),
   * 'not_found' (404), 'rate_limited' (429), 'server' (5xx), 'http' (other
   * status), 'redirect', 'timeout', 'network', 'too_large', 'unreadable',
   * 'graphql' (a Linear error this module does not know).
   */
  constructor(code, { status, sent = 'no', retryAfter } = {}) {
    super(status ? `The provider answered ${status} (${code})` : `Request failed (${code})`);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.sent = sent;
    this.retryAfter = retryAfter;
  }
}

/** The 4xx answered before anything is done, for the three providers. */
const REFUSALS = { 400: 'invalid', 401: 'refused', 403: 'forbidden', 404: 'not_found' };

/** Linear GraphQL error codes (extensions.code) and what they mean here. */
const LINEAR_CODES = {
  AUTHENTICATION_ERROR: 'refused',
  FORBIDDEN: 'forbidden',
  RATELIMITED: 'rate_limited',
  GRAPHQL_VALIDATION_FAILED: 'invalid',
  GRAPHQL_PARSE_FAILED: 'invalid',
  BAD_USER_INPUT: 'invalid',
  INVALID_INPUT: 'invalid',
  INPUT_ERROR: 'invalid',
  ENTITY_NOT_FOUND: 'not_found',
};

/** Connection failures that happen before the request is written: nothing left. */
const BEFORE_SENDING =
  /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|UND_ERR_CONNECT_TIMEOUT|ERR_TLS_|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|ERR_SSL_)/;

/** Retry-After (seconds or an HTTP date) -> milliseconds, undefined when absent or invalid. */
export function retryAfterMs(value, now) {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  if (/^\d{1,9}$/.test(value.trim())) return Number(value) * 1000;
  if (!/^[A-Za-z]{3}, /.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/**
 * The wait a 429 asks for: Retry-After first; else ClickUp's X-RateLimit-Reset
 * (Unix seconds) or Linear's X-RateLimit-Requests-Reset (Unix ms), compared
 * with the Date of the answer.
 */
export function waitOf(headers, now) {
  const get = (name) => headers?.get?.(name) ?? null;
  const served = Date.parse(get('date') ?? '');
  const at = Number.isFinite(served) ? served : now;
  const retry = retryAfterMs(get('retry-after') ?? undefined, at);
  if (retry !== undefined) return retry;
  for (const [name, unit] of [
    ['x-ratelimit-requests-reset', 1],
    ['x-ratelimit-reset', 1000],
  ]) {
    const raw = get(name);
    if (typeof raw !== 'string' || !/^\d{9,14}$/.test(raw.trim())) continue;
    let reset = Number(raw) * unit;
    // A reset in seconds read as ms (or the reverse) would be absurd: tell by size.
    if (reset > at + 365 * 86_400_000) reset = Number(raw);
    if (reset < at - 365 * 86_400_000) reset = Number(raw) * 1000;
    return Math.max(0, reset - at);
  }
  return undefined;
}

/** The body as text, refused past `limit` bytes (read in chunks, never whole). */
export async function readBounded(response, limit) {
  const tooLarge = () => new ApiError('too_large', { status: response.status });
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel?.().catch(() => {});
    throw tooLarge();
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > limit) throw tooLarge();
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function failure(err, sentIfUnknown) {
  if (err instanceof ApiError) return err;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return new ApiError('timeout', { sent: sentIfUnknown });
  }
  const code = String(err?.cause?.code ?? err?.code ?? '');
  return new ApiError('network', { sent: BEFORE_SENDING.test(code) ? 'no' : sentIfUnknown });
}

/** The first Linear error code of a GraphQL answer, mapped; undefined without errors. */
export function linearError(json) {
  const errors = json?.errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;
  const code = errors[0]?.extensions?.code;
  return (typeof code === 'string' && LINEAR_CODES[code]) || 'graphql';
}

/** The Authorization header: Bearer for Asana, the bare token for ClickUp and Linear. */
export const authorization = (config) =>
  config.provider === 'asana' ? `Bearer ${config.token}` : config.token;

/**
 * One request. `write`: a request that creates something (its unknown
 * outcome is 'maybe'). Resolves the parsed JSON of a 2xx (Linear: without
 * GraphQL errors); throws an ApiError otherwise.
 */
export async function request(
  config,
  {
    method = 'GET',
    path,
    body,
    write = false,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    timeout = HTTP_TIMEOUT,
    limit = MAX_ANSWER_BYTES,
    signal: cut,
  },
) {
  const provider = PROVIDERS[config.provider];
  const unknown = write ? 'maybe' : 'no';
  const headers = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
    Authorization: authorization(config),
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const timer = AbortSignal.timeout(Math.max(1, Math.floor(timeout)));
  // `cut`: stop() of the integration, for a reading.
  const signal = cut ? AbortSignal.any([timer, cut]) : timer;
  let response;
  try {
    response = await fetchImpl(`${provider.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      redirect: 'manual',
    });
  } catch (err) {
    throw failure(err, unknown);
  }
  const { status } = response;
  let text = '';
  try {
    if (status >= 200 && status < 500) text = await readBounded(response, limit);
    else await response.body?.cancel?.().catch(() => {});
  } catch (err) {
    // A 2xx that does not read: done or not, nobody knows.
    if (status >= 200 && status < 300) {
      const known = failure(err, unknown);
      throw new ApiError(known.code === 'too_large' ? 'too_large' : known.code, {
        status,
        sent: unknown,
      });
    }
    text = '';
  }
  const json = parse(text);
  // Linear answers its own errors in a GraphQL body, with any status.
  const graph = config.provider === 'linear' ? linearError(json) : undefined;
  const rateLimited = status === 429 || graph === 'rate_limited';
  if (rateLimited) {
    // A 429 is never taken as "not done": the lesson of lot 27.
    throw new ApiError('rate_limited', {
      status,
      sent: unknown,
      retryAfter: waitOf(response.headers, now()),
    });
  }
  if (status >= 200 && status < 300) {
    if (json === undefined) throw new ApiError('unreadable', { status, sent: unknown });
    if (graph) {
      const sent = graph === 'graphql' ? unknown : 'no';
      throw new ApiError(graph, { status, sent });
    }
    return json;
  }
  if (status >= 300 && status < 400) throw new ApiError('redirect', { status });
  if (status >= 500) throw new ApiError('server', { status, sent: unknown });
  if (graph) throw new ApiError(graph, { status, sent: graph === 'graphql' ? unknown : 'no' });
  const refusal = REFUSALS[status];
  if (refusal) throw new ApiError(refusal, { status });
  // Any other 4xx is not documented as "not done": the creation may have been done.
  throw new ApiError('http', { status, sent: unknown });
}
