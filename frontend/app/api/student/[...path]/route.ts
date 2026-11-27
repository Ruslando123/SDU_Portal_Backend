import type { NextRequest } from 'next/server';

// Same-origin proxy: the browser talks to /api/student/*, this handler forwards to Spring's /api/v1/*.
// Cookies (SESSION), CSRF and Idempotency-Key are passed through unchanged.

export const dynamic = 'force-dynamic';

const BACKEND = (process.env.SDU_BACKEND_ORIGIN || 'http://127.0.0.1:18180').replace(/\/+$/, '');

const FORWARD_REQUEST = new Set([
  'cookie',
  'content-type',
  'accept',
  'accept-language',
  'idempotency-key',
  'x-correlation-id',
]);
const DROP_RESPONSE = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'set-cookie',
]);

async function handle(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const target = `${BACKEND}/api/v1/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;

  const headers = new Headers();
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (FORWARD_REQUEST.has(lower) || /csrf|xsrf/.test(lower)) headers.set(name, value);
  });

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    return Response.json(
      {
        code: 'BACKEND_UNREACHABLE',
        message: `Cannot reach the backend at ${BACKEND}. Is Spring Boot running?`,
        retryable: true,
      },
      { status: 503 },
    );
  }

  const out = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROP_RESPONSE.has(name.toLowerCase())) out.set(name, value);
  });
  // The dev backend is plain http on loopback; a Secure cookie would be dropped by some browsers.
  const insecure = BACKEND.startsWith('http://') && request.nextUrl.protocol !== 'https:';
  for (const cookie of upstream.headers.getSetCookie()) {
    out.append('set-cookie', insecure ? cookie.replace(/;\s*Secure/gi, '') : cookie);
  }
  out.set('cache-control', 'no-store');

  return new Response(upstream.status === 204 ? null : await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: out,
  });
}

export { handle as GET, handle as POST, handle as DELETE, handle as PUT, handle as PATCH };
