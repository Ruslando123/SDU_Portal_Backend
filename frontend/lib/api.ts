// Browser-side client. All calls go to the same-origin proxy /api/student/* (see app/api/student).

export class ApiException extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
    public body?: unknown,
  ) {
    super(message);
  }
}

const BASE = '/api/student';
let csrf: { token: string; headerName: string } | null = null;

export async function refreshCsrf() {
  const res = await fetch(`${BASE}/auth/csrf`, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) throw await toException(res);
  const body = await res.json();
  csrf = { token: String(body.token), headerName: String(body.headerName || 'X-CSRF-TOKEN') };
  return csrf;
}

async function toException(res: Response): Promise<ApiException> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const b = (body ?? {}) as Record<string, unknown>;
  return new ApiException(
    res.status,
    typeof b.code === 'string' ? b.code : `HTTP_${res.status}`,
    typeof b.message === 'string' ? b.message : res.statusText || 'Request failed',
    b.retryable === true || res.status === 503,
    body,
  );
}

type Options = { form?: Record<string, string>; json?: unknown; key?: string };
export type Reply<T> = { status: number; body: T; replayed: boolean };

async function send<T>(method: string, path: string, opts: Options = {}, retried = false): Promise<Reply<T>> {
  const unsafe = method !== 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (unsafe) {
    const c = csrf ?? (await refreshCsrf());
    headers[c.headerName] = c.token;
  }
  if (opts.key) headers['Idempotency-Key'] = opts.key;
  let body: BodyInit | undefined;
  if (opts.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  } else if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { method, headers, body, credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiException(0, 'NETWORK', 'Network error: the portal server is not reachable.', true);
  }
  if (res.ok) {
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T, replayed: res.headers.get('Idempotency-Replayed') === 'true' };
  }
  const err = await toException(res);
  // A stale CSRF token is a generic 403 without a business code: refresh once and retry.
  if (unsafe && !retried && res.status === 403 && /^HTTP_/.test(err.code)) {
    await refreshCsrf();
    return send<T>(method, path, opts, true);
  }
  throw err;
}

export type Me = { principalId: string; studentId?: string; role: string };

export async function login(username: string, password: string): Promise<Me> {
  await refreshCsrf();
  try {
    const r = await send<Me>('POST', '/auth/login', { form: { username, password } });
    await refreshCsrf();
    return r.body;
  } catch (e) {
    if (e instanceof ApiException && e.status === 401) throw new ApiException(401, 'BAD_CREDENTIALS', 'Wrong login or password.');
    throw e;
  }
}
export async function logout(): Promise<void> {
  try {
    await send('POST', '/auth/logout');
  } finally {
    await refreshCsrf().catch(() => undefined);
  }
}
export async function me(): Promise<Me | null> {
  try {
    return (await send<Me>('GET', '/me')).body;
  } catch (e) {
    if (e instanceof ApiException && (e.status === 401 || e.status === 403)) return null;
    throw e;
  }
}

export const get = <T = unknown>(path: string) => send<T>('GET', path).then((r) => r.body);
export const postEnroll = (sectionId: string, key: string) => send<unknown>('POST', `/sections/${sectionId}/enrollments`, { key });
export const deleteEnrollment = (enrollmentId: string, key: string) => send<unknown>('DELETE', `/enrollments/${enrollmentId}`, { key });

export function newKey(): string {
  const c: Crypto = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, (n: number) => n.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---- Mutations with a persisted idempotency key ----------------------------------------------
// One pending mutation per principal is kept in localStorage. If the network drops or the server
// answers 503/REQUEST_IN_PROGRESS, the SAME key is reused so the server can replay the original result.

export type Pending = { kind: 'enroll' | 'withdraw'; targetId: string; key: string; principal: string };
const PENDING = 'sdu.pending-mutation';

export function getPending(principal: string): Pending | null {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING) || 'null') as Pending | null;
    return p && p.principal === principal ? p : null;
  } catch {
    return null;
  }
}
const setPending = (p: Pending) => {
  try {
    localStorage.setItem(PENDING, JSON.stringify(p));
  } catch {
    /* storage unavailable: retries still work within this page */
  }
};
export function clearPending() {
  try {
    localStorage.removeItem(PENDING);
  } catch {
    /* ignore */
  }
}

export type MutationOutcome = { ok: boolean; status: number; code: string; message?: string; replayed: boolean; body: unknown };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function submitPending(p: Pending): Promise<MutationOutcome> {
  let last: ApiException | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt * 900);
    try {
      const r = p.kind === 'enroll' ? await postEnroll(p.targetId, p.key) : await deleteEnrollment(p.targetId, p.key);
      clearPending();
      const b = (r.body ?? {}) as Record<string, unknown>;
      return { ok: true, status: r.status, code: String(b.code ?? 'OK'), replayed: r.replayed, body: r.body };
    } catch (e) {
      if (!(e instanceof ApiException)) throw e;
      const keepKey = e.status === 0 || e.status === 503 || e.code === 'REQUEST_IN_PROGRESS';
      if (!keepKey) {
        clearPending(); // terminal answer: a business denial or a client error
        return { ok: false, status: e.status, code: e.code, message: e.message, replayed: false, body: e.body };
      }
      last = e;
    }
  }
  throw last ?? new ApiException(0, 'NETWORK', 'Request did not complete.', true);
}

export async function startMutation(principal: string, kind: Pending['kind'], targetId: string): Promise<MutationOutcome> {
  const existing = getPending(principal);
  if (existing && (existing.kind !== kind || existing.targetId !== targetId)) {
    throw new ApiException(409, 'PENDING_MUTATION', 'Another request is still unconfirmed. Resolve it first.');
  }
  const p: Pending = existing ?? { kind, targetId, key: newKey(), principal };
  setPending(p);
  return submitPending(p);
}
