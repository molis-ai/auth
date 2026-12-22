const internalSecretHeader = 'X-Molis-Internal-Secret'
const secretFormat = /^[A-Za-z0-9_-]{43}$/u
const services = new Map([
  ['BILLING', { localOrigin: 'http://127.0.0.1:8788', boundOrigin: 'https://billing.internal' }],
])
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
export const syncProofPath = '/internal/v1/sync-read-proof'
const internalPaths = new Set([
  syncProofPath,
  '/internal/v1/sessions/introspect',
  '/internal/v1/subjects/verify',
  '/internal/v1/tenants/members/verify',
  '/internal/v1/platform/audit/authorize',
  '/internal/v1/platform/billing/authorize',
])
function validPath(path) {
  return (
    typeof path === 'string' &&
    path.startsWith('/api/v1/') &&
    path.length > '/api/v1/'.length &&
    !/[^A-Za-z0-9_./~-]/u.test(path) &&
    !path.includes('//') &&
    !path.split('/').some((segment) => segment === '.' || segment === '..')
  )
}

const policyPaths = new Set([
  '/internal/v1/role-policies/team-management',
  '/internal/v1/role-policies/subscription-management',
  '/internal/v1/role-policies/molis-work',
])

const adminPrefix = '/internal/v1/admin'
const adminId = /^[A-Za-z0-9_.-]{1,128}$/u
const month = /^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/u
const paging = ['limit', 'cursor']
const subject = ['ownerKind', 'ownerId']

function adminQuery(path, method, query, idempotencyKey) {
  if (/[^A-Za-z0-9_./-]/u.test(path) || path.includes('//')) return false
  const parts = path.slice(adminPrefix.length).split('/')
  if (parts[0] !== '' || parts.some((part) => part === '.' || part === '..')) return false
  const [, resource, id, action] = parts
  let keys
  if (parts.length === 2 && method === 'GET') {
    switch (resource) {
      case 'overview':
        keys = ['month']
        break
      case 'pricing':
        keys = []
        break
      case 'orders':
        keys = [...paging, 'month', 'status', 'q', ...subject]
        break
      case 'calls':
        keys = [
          ...paging,
          'month',
          'q',
          ...subject,
          'actorUserId',
          'orderId',
          'provider',
          'model',
          'taskId',
          'promptId',
          'usageSource',
          'attribution',
        ]
        break
      case 'abuse':
        keys = [...paging, 'status', 'q', ...subject, 'actorUserId']
        break
      default:
        return false
    }
  } else if (
    parts.length === 3 &&
    method === 'GET' &&
    ['orders', 'calls'].includes(resource) &&
    adminId.test(id)
  ) {
    keys = []
  } else if (
    parts.length === 3 &&
    method === 'PUT' &&
    resource === 'statements' &&
    month.test(id)
  ) {
    keys = []
  } else if (
    parts.length === 4 &&
    method === 'POST' &&
    adminId.test(id) &&
    ((resource === 'orders' && action === 'refund') ||
      (resource === 'abuse' && action === 'release'))
  ) {
    keys = []
  } else {
    return false
  }
  if (
    method !== 'GET' &&
    (typeof idempotencyKey !== 'string' ||
      !adminId.test(idempotencyKey) ||
      /[^A-Za-z0-9_.-]/u.test(idempotencyKey))
  )
    return false
  if (
    query !== undefined &&
    (typeof query !== 'string' || query.startsWith('?') || /%(?![0-9a-f]{2})/iu.test(query))
  )
    return false
  const seen = new Set()
  for (const [key, value] of new URLSearchParams(query)) {
    if (
      !keys.includes(key) ||
      seen.has(key) ||
      !value ||
      value.length > (key === 'cursor' ? 2048 : 128) ||
      /[\u0000-\u001f\u007f\ufffd]/u.test(value)
    )
      return false
    seen.add(key)
    if (key === 'month' && !month.test(value)) return false
    if (key === 'limit' && (!/^[0-9]+$/u.test(value) || Number(value) < 1 || Number(value) > 100))
      return false
    if (
      ['ownerId', 'actorUserId', 'orderId', 'taskId', 'promptId'].includes(key) &&
      !adminId.test(value)
    )
      return false
    if (key === 'ownerKind' && !['USER', 'TENANT'].includes(value)) return false
    if (
      key === 'status' &&
      !(
        resource === 'orders'
          ? ['PENDING_PAYMENT', 'EXPIRED', 'PAID', 'REFUNDED']
          : ['NORMAL', 'LIMITED']
      ).includes(value)
    )
      return false
    if (
      key === 'usageSource' &&
      !['OFFICIAL', 'PARTIAL_OFFICIAL', 'FALLBACK_ESTIMATE', 'ZERO'].includes(value)
    )
      return false
    if (
      key === 'attribution' &&
      !['USER', 'PLATFORM_FAULT', 'HOLD_OVERRUN', 'ZERO_COST'].includes(value)
    )
      return false
  }
  return resource !== 'overview' || seen.has('month')
}

function serviceError(status, code, allow = 'POST') {
  const requestId = crypto.randomUUID()
  return Response.json(
    { error: { code, message: code.replaceAll('_', ' ').toLowerCase() }, requestId },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-ID': requestId,
        ...(status === 405 ? { Allow: allow } : {}),
      },
    },
  )
}

function sharedSecret(env) {
  const secret = env.MOLIS_INTERNAL_SECRET
  return typeof secret === 'string' && secretFormat.test(secret) ? secret : undefined
}

export function isLocalInternalTransport(env) {
  return (
    env.MOLIS_ENVIRONMENT === 'dev' &&
    Boolean(env.MOLIS_LOCAL_GENERATION) &&
    env.AUTH_ORIGIN === 'http://127.0.0.1:8787'
  )
}

export async function authBridgeTransport(request, env, authorize) {
  const url = new URL(request.url)
  const policy = policyPaths.has(url.pathname)
  if (!policy && !internalPaths.has(url.pathname)) return serviceError(404, 'NOT_FOUND')
  const secret = sharedSecret(env)
  if (!secret) return serviceError(503, 'AUTH_UNAVAILABLE')
  const candidate = request.headers.get(internalSecretHeader) ?? ''
  const utf8 = new TextEncoder()
  if (
    !secretFormat.test(candidate) ||
    !crypto.subtle.timingSafeEqual(utf8.encode(candidate), utf8.encode(secret))
  )
    return serviceError(404, 'NOT_FOUND')
  const method = policy ? 'GET' : 'POST'
  if (request.method !== method) return serviceError(405, 'METHOD_NOT_ALLOWED', method)
  if (policy && (url.search || request.body !== null)) return serviceError(400, 'INVALID_REQUEST')
  if (url.pathname === '/internal/v1/platform/billing/authorize' && url.search)
    return serviceError(400, 'INVALID_REQUEST')
  try {
    return await authorize(request, env)
  } catch {
    return serviceError(503, 'AUTH_UNAVAILABLE')
  }
}

// Only authenticated server code supplies these fields. Construct all outbound headers here.
export async function upstreamFetch(
  env,
  { service, method, path, query, body, contentType, idempotencyKey, requestId, accessToken },
) {
  const target = services.get(service)
  const admin = typeof path === 'string' && path.startsWith(adminPrefix + '/')
  if (
    !target ||
    !(admin ? adminQuery(path, method, query, idempotencyKey) : validPath(path)) ||
    !methods.has(method) ||
    (method === 'GET' && body !== undefined) ||
    (body !== undefined &&
      (typeof body !== 'string' ||
        typeof contentType !== 'string' ||
        contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json')) ||
    (query !== undefined && typeof query !== 'string')
  )
    return serviceError(400, 'INVALID_REQUEST')

  const local = isLocalInternalTransport(env)
  const binding =
    env.MOLIS_ENVIRONMENT === 'test' || env.MOLIS_ENVIRONMENT === 'prod' ? env[service] : undefined
  const secret = sharedSecret(env)
  if (!secret || (!local && typeof binding?.fetch !== 'function'))
    return serviceError(503, 'UPSTREAM_UNAVAILABLE')
  if (typeof accessToken !== 'string' || !secretFormat.test(accessToken))
    return serviceError(401, 'UNAUTHENTICATED')
  try {
    const url = new URL(local ? target.localOrigin : target.boundOrigin)
    url.pathname = path
    if (query !== undefined) url.search = '?' + query
    const headers = new Headers({
      Accept: 'application/json',
      Authorization: 'Bearer ' + accessToken,
      [internalSecretHeader]: secret,
    })
    if (body !== undefined) headers.set('Content-Type', contentType)
    if (idempotencyKey !== undefined) headers.set('Idempotency-Key', idempotencyKey)
    if (requestId !== undefined) headers.set('X-Request-ID', requestId)
    const signal = AbortSignal.timeout(10_000)
    const request = new Request(url, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal,
    })
    // Service bindings can ignore Request.signal. Enforce the deadline on both
    // the initial fetch and the stream consumed by Rust.
    let abort
    const deadline = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    const response = await Promise.race([
      local ? fetch(request) : binding.fetch(request),
      deadline,
    ]).finally(() => signal.removeEventListener('abort', abort))
    const mime = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
    if ((response.status >= 300 && response.status < 400) || mime !== 'application/json') {
      void response.body?.cancel().catch(() => undefined)
      return serviceError(503, 'UPSTREAM_UNAVAILABLE')
    }
    const bodyStream = response.body?.pipeThrough(new TransformStream(), { signal })
    return new Response(bodyStream, {
      status: response.status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return serviceError(503, 'UPSTREAM_UNAVAILABLE')
  }
}
