// Calls the core API from the browser. The API is on the same origin under /api/v1: the load balancer
// routes that path to the API, and locally next.config.ts rewrites it (ADR 0007, "Web screens"), so the
// session cookie belongs to this site and is sent with every call.
export interface FieldError {
  field: string;
  code: string;
  message: string;
}

export interface Problem {
  status: number;
  code: string;
  detail: string;
  errors: FieldError[];
  retryAfterSeconds: number | null;
}

// `etag` is the version a later PATCH names in If-Match (ADR 0004), where the route sends one.
export type ApiResult<T> = { ok: true; status: number; data: T; etag: string | null } | { ok: false; problem: Problem };

const OFFLINE: Problem = {
  status: 0,
  code: 'network',
  detail: 'We could not reach Mercado Atlas. Check your connection and try again.',
  errors: [],
  retryAfterSeconds: null,
};

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

// `org` names the organisation the caller acts for (X-Organisation-Id), which member routes need;
// `ifMatch` the version a change is made to.
export async function api<T>(method: Method, path: string, body?: unknown, csrf?: string, org?: string, ifMatch?: string): Promise<ApiResult<T>> {
  const result = await send<T>(method, path, body, csrf, org, ifMatch);
  // A browser that is still signed in must send its session's CSRF token with every change (DB spec 10.1),
  // even on the sign-up and sign-in screens. The screens do not hold it, so read it once from /me and retry.
  if (result.ok || method === 'GET' || csrf !== undefined || result.problem.status !== 403) return result;
  const me = await send<{ csrf_token: string | null }>('GET', 'me');
  if (!me.ok || me.data.csrf_token === null) return result;
  return send<T>(method, path, body, me.data.csrf_token, org, ifMatch);
}

async function send<T>(method: Method, path: string, body?: unknown, csrf?: string, org?: string, ifMatch?: string): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrf !== undefined) headers['X-CSRF-Token'] = csrf;
  if (org !== undefined) headers['X-Organisation-Id'] = org;
  if (ifMatch !== undefined) headers['If-Match'] = ifMatch;
  let res: Response;
  try {
    // no-store: answers are live account data, and an ETag (the version for If-Match) can cover less than
    // the whole answer (GET /me's covers the profile, not the memberships), so a revalidated copy could be stale.
    res = await fetch(`/api/v1/${path}`, { method, headers, credentials: 'same-origin', cache: 'no-store', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch {
    return { ok: false, problem: OFFLINE };
  }
  const text = await res.text();
  const json: unknown = text === '' ? null : safeJson(text);
  if (res.ok) return { ok: true, status: res.status, data: json as T, etag: res.headers.get('ETag') };
  const p = (json ?? {}) as Partial<{ code: string; detail: string; title: string; errors: FieldError[] }>;
  const retry = res.headers.get('Retry-After');
  return {
    ok: false,
    problem: {
      status: res.status,
      code: p.code ?? 'internal_error',
      detail: p.detail ?? p.title ?? 'Something went wrong. Try again in a moment.',
      errors: Array.isArray(p.errors) ? p.errors : [],
      retryAfterSeconds: retry === null ? null : Number(retry),
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

// The message for one field, if the API named it.
export function fieldMessage(problem: Problem | null, field: string): string | undefined {
  return problem?.errors.find((e) => e.field === field)?.message;
}

// NFR-USE-03: the cause and the next step. A lockout says when to try again.
export function summary(problem: Problem): string {
  if (problem.code === 'rate_limited' && problem.retryAfterSeconds !== null && problem.retryAfterSeconds > 0) {
    const minutes = Math.ceil(problem.retryAfterSeconds / 60);
    return `${problem.detail} You can try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
  }
  if (problem.code === 'validation_failed' && problem.errors.length > 0) return 'Some answers need fixing. See the messages below.';
  return problem.detail;
}

// Only a path on this site, so a crafted link cannot send someone elsewhere after sign-in.
// Null when no usable page was asked for, so the caller can choose the landing page.
export function safeNext(next: string | undefined | null): string | null {
  return typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : null;
}
