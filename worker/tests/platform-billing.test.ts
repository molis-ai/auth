import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { compatibilityDate } from '../scripts/environment.mjs'
import { initializeLocalRuntime } from '../scripts/local-runtime.mjs'
import { captureAuthLogs, secret } from './fixtures.ts'

// Billing is a fixture. Login, D1 permissions and the private authorization call
// run through the compiled Auth Worker.
const billingFixture = `
import { WorkerEntrypoint } from 'cloudflare:workers'
export class BillingInternal extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url)
    const headers = request.headers
    const shared = this.env.MOLIS_INTERNAL_SECRET
    if (url.origin !== 'https://billing.internal' ||
        headers.get('X-Molis-Internal-Secret') !== shared ||
        ['Cookie', 'Origin', 'X-CSRF-Token', 'X-Actor-User-Id'].some(name => headers.has(name))) {
      return new Response('Unexpected private request', { status: 500 })
    }
    const requestId = headers.get('X-Request-Id')
    const auth = url.pathname === '/internal/v1/admin/orders/unavailable' ? this.env.AUTH_DOWN : this.env.AUTH
    const admin = url.pathname.startsWith('/internal/v1/admin/')
    const assertion = await auth.fetch('https://auth.internal' +
      (admin ? '/internal/v1/platform/billing/authorize' : '/internal/v1/subjects/verify'), {
      method: 'POST',
      headers: {
        Authorization: headers.get('Authorization'),
        'Content-Type': 'application/json',
        'X-Molis-Internal-Secret': shared,
        'X-Request-Id': requestId,
      },
      body: admin ? '{}' : '{"product":"WORK","owner":{"kind":"USER"}}',
    })
    if (!assertion.ok) return assertion
    const { data } = await assertion.json()
    if (admin && data.permission !== 'PLATFORM_PERMISSION_WRITE')
      return Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 })
    return Response.json({ data: {
      actorUserId: data.userId, path: url.pathname, query: url.search,
      method: request.method, requestId, body: request.body ? await request.json() : null,
      key: headers.get('Idempotency-Key'),
    } }, { headers: { 'Set-Cookie': 'upstream=1', 'X-Molis-Internal-Secret': shared } })
  }
}
export default { fetch: () => new Response('Private fixture', { status: 404 }) }
`

test('platform billing BFF maps the ten routes and verifies current administrator authority', async (t) => {
  const origin = 'https://auth.localhost'
  const shared = secret()
  const logs = captureAuthLogs()
  const modulePath = (path: string) => fileURLToPath(new URL('../rust/' + path, import.meta.url))
  const auth = {
    compatibilityDate,
    modulesRoot: modulePath('.'),
    modules: [
      { type: 'ESModule' as const, path: modulePath('src/runtime/entrypoint.js') },
      { type: 'ESModule' as const, path: modulePath('src/runtime/internal-transport.js') },
      { type: 'ESModule' as const, path: modulePath('build/index.js') },
      { type: 'CompiledWasm' as const, path: modulePath('build/index_bg.wasm') },
    ],
    d1Databases: { DB: 'platform-billing' },
    bindings: {
      MOLIS_ENVIRONMENT: 'test',
      MOLIS_INTERNAL_SECRET: shared,
      AUTH_ORIGIN: origin,
      AUTH_WEB_CLIENT_ID: 'molis-auth-web-local',
      AUTH_WEB_SESSION_KEY: secret(),
      AUTH_TEST_ADMISSION: JSON.stringify({
        emails: ['admin@billing.example', 'member@billing.example'],
        phones: [],
      }),
      UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
        environmentId: 'unified-local',
        kind: 'TEST',
        authOrigin: origin,
        deliveryMode: 'MOCK',
        providerMode: 'MOCK',
      }),
    },
  }
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      handleStructuredLogs: logs.handleStructuredLogs,
      workers: [
        {
          ...auth,
          name: 'auth',
          serviceBindings: {
            WORK_SUBSCRIPTION: async (request) => {
              assert.equal(request.url, 'https://work.internal/internal/subscription/lifecycle')
              assert.equal(request.headers.get('X-Molis-Internal-Secret'), shared)
              assert.equal(request.headers.get('Authorization'), null)
              assert.equal(request.headers.get('Cookie'), null)
              const input = await request.json()
              return Response.json(
                input.noticeId
                  ? { acknowledged: input.noticeId === 'notice' }
                  : { usedBytes: input.ownerKind === 'USER' ? 123 : 456 },
              )
            },
            BILLING: { name: 'billing-fixture', entrypoint: 'BillingInternal' },
          },
        },
        { ...auth, name: 'auth-down', bindings: { ...auth.bindings, UNIFIED_ACCOUNT_CONFIG: '' } },
        {
          name: 'billing-fixture',
          compatibilityDate,
          script: billingFixture,
          modules: true,
          bindings: { MOLIS_INTERNAL_SECRET: shared },
          serviceBindings: {
            AUTH: { name: 'auth', entrypoint: 'AuthInternal' },
            AUTH_DOWN: { name: 'auth-down', entrypoint: 'AuthInternal' },
          },
        },
      ],
    }),
  )
  t.after(() => mf.dispose())
  const db = await mf.getD1Database('DB', 'auth')
  const run = (sql: string, ...params: (string | number)[]) =>
    db
      .prepare(sql)
      .bind(...params)
      .run()
  await initializeLocalRuntime({ env: { DB: db } })
  await run("UPDATE auth_environment SET kind='TEST',auth_origin=?", origin)
  await run('UPDATE auth_client SET allowed_origins=?', JSON.stringify([origin]))
  await run('UPDATE auth_client SET redirects=?', JSON.stringify([origin + '/account/callback']))
  const worker = await mf.getWorker('auth')
  type Browser = { cookie: string; csrf: string }
  async function call(
    browser: Browser,
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await worker.fetch(origin + '/api/account' + path, {
      method,
      headers: {
        Origin: origin,
        'Sec-Fetch-Site': 'same-origin',
        ...(browser.cookie ? { Cookie: browser.cookie } : {}),
        ...(browser.csrf ? { 'X-CSRF-Token': browser.csrf } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const raw = await response.text()
    const reply = JSON.parse(raw)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(response.headers.get('X-Molis-Internal-Secret'), null)
    assert.equal(response.headers.get('X-Request-Id'), reply.requestId)
    assert.equal(raw.includes(shared), false)
    const cookie = response.headers.get('Set-Cookie')
    if (cookie) {
      assert.match(cookie, /; HttpOnly; SameSite=Lax;/)
      assert.doesNotMatch(cookie, /upstream=1/)
      browser.cookie = cookie.split(';')[0]
    }
    browser.csrf = response.headers.get('X-CSRF-Token') ?? browser.csrf
    return { status: response.status, ...reply }
  }
  async function login(label: string) {
    const browser = { cookie: '', csrf: '' }
    assert.equal((await call(browser, '/session')).data.state, 'ANONYMOUS')
    const sent = await call(browser, '/auth/verification-codes', 'POST', {
      purpose: 'LOGIN',
      channel: 'EMAIL',
      address: label + '@billing.example',
    })
    assert.equal(sent.status, 200)
    const code = await db
      .prepare(
        'SELECT m.credential FROM auth_mock_delivery m JOIN auth_verification_challenge c ON c.delivery_id=m.delivery_id WHERE c.id=?',
      )
      .bind(sent.data.verificationId)
      .first('credential')
    const done = await call(browser, '/auth/login/code', 'POST', {
      verificationId: sent.data.verificationId,
      code,
    })
    assert.equal(done.status, 200)
    assert.equal(done.data.account.state, 'AUTHENTICATED')
    return {
      browser,
      user: done.data.account.user.userId,
      login: done.data.account.session.loginSessionId,
    }
  }
  async function denied(result: ReturnType<typeof call>, status: number, code: string) {
    const reply = await result
    assert.equal(reply.status, status)
    assert.equal(reply.error.code, code)
    assert.equal(reply.data, undefined)
  }

  const prefix = '/platform/billing'
  const overview = prefix + '/overview?month=2026-12'
  await denied(call({ cookie: '', csrf: '' }, overview), 401, 'UNAUTHENTICATED')
  const admin = await login('admin')
  const member = await login('member')
  await denied(call(member.browser, overview), 403, 'FORBIDDEN')
  const at = Date.now()
  await run(
    "INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at) VALUES ('team-one','Team',?,'ACTIVE',?,?,?)",
    at,
    member.user,
    at,
    at,
  )
  await run(
    "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES ('team-member','team-one',?,'ADMIN','ACTIVE',?)",
    member.user,
    at,
  )
  const lifecycle = '/work/subscription/lifecycle'
  const teamQuery = '?ownerKind=TENANT&ownerId=team-one'
  const personalQuery = '?ownerKind=USER&ownerId=' + member.user
  assert.deepEqual((await call(member.browser, lifecycle + personalQuery)).data, { usedBytes: 123 })
  await denied(call(admin.browser, lifecycle + personalQuery), 403, 'FORBIDDEN')
  await denied(
    call(member.browser, lifecycle + teamQuery + '&ownerKind=USER'),
    400,
    'INVALID_REQUEST',
  )
  assert.deepEqual((await call(member.browser, lifecycle + teamQuery)).data, { usedBytes: 456 })
  assert.deepEqual(
    (await call(member.browser, lifecycle + '/ack' + teamQuery, 'POST', { noticeId: 'notice' }))
      .data,
    { acknowledged: true },
  )
  await run("UPDATE auth_tenant_membership SET role='MEMBER' WHERE id='team-member'")
  await denied(call(member.browser, lifecycle + teamQuery), 403, 'FORBIDDEN')
  await denied(
    call(member.browser, lifecycle + '/ack' + teamQuery, 'POST', { noticeId: 'notice' }),
    403,
    'FORBIDDEN',
  )
  await run("UPDATE auth_tenant_membership SET role='ADMIN' WHERE id='team-member'")
  await denied(call(member.browser, overview), 403, 'FORBIDDEN')
  await denied(
    call(
      member.browser,
      prefix + '/abuse/risk-1/release',
      'POST',
      {},
      { 'Idempotency-Key': 'team-release-001' },
    ),
    403,
    'FORBIDDEN',
  )
  await run(
    "INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at) VALUES (?,'PLATFORM_PERMISSION_WRITE','ACTIVE',?,?)",
    admin.user,
    admin.user,
    at,
  )

  const largeMinor = '10000000000000001'
  for (const [method, suffix, body] of [
    ['GET', '/overview?month=2026-12', undefined],
    [
      'PUT',
      '/statements/2026-12',
      {
        statements: [
          { provider: 'deepseek', actualCostMinor: 123, currency: 'CNY' },
          { provider: 'openai', actualCostMinor: largeMinor, currency: 'USD' },
        ],
      },
    ],
    ['GET', '/pricing', undefined],
    ['GET', '/orders?month=2026-12&limit=2', undefined],
    ['GET', '/orders/order.one', undefined],
    ['POST', '/orders/order.one/refund', {}],
    ['GET', '/calls?ownerKind=USER&ownerId=user-1&model=molis%2Fdeepseek-flash', undefined],
    ['GET', '/calls/attempt-1', undefined],
    ['GET', '/abuse?status=LIMITED', undefined],
    ['POST', '/abuse/risk-1/release', {}],
  ] as const) {
    const requestId = 'admin-' + method + '-' + suffix.split('?')[0].replaceAll('/', '-')
    const result = await call(admin.browser, prefix + suffix, method, body, {
      'X-Request-Id': requestId,
      'X-Molis-Internal-Secret': 'forged',
      'X-Actor-User-Id': member.user,
      ...(method === 'GET' ? {} : { 'Idempotency-Key': requestId }),
    })
    const [path, query] = suffix.split('?')
    assert.equal(result.status, 200)
    assert.deepEqual(result.data, {
      actorUserId: admin.user,
      path: '/internal/v1/admin' + path,
      query: query ? '?' + query : '',
      method,
      requestId,
      body: body ?? null,
      key: method === 'GET' ? null : requestId,
    })
    if (suffix === '/statements/2026-12') {
      // The decimal amount exceeds Number.MAX_SAFE_INTEGER and must reach Billing
      // and return without numeric coercion or digit loss.
      const forwarded = result.data.body.statements[1].actualCostMinor
      assert.equal(typeof forwarded, 'string')
      assert.equal(forwarded, largeMinor)
      assert.equal(forwarded.length, 17)
      assert.equal(BigInt(forwarded), 10000000000000001n)
    }
    if (method !== 'GET') {
      const event = await logs.waitFor(
        (item) => item.event === 'auth.billing.admin.authorized' && item.request_id === requestId,
      )
      assert.equal(event.actor_user_id, admin.user)
      assert.equal(event.target, path)
      assert.equal(event.method, method)
    }
  }

  const refund = prefix + '/orders/order.one/refund'
  await denied(call(admin.browser, refund, 'POST', {}), 400, 'INVALID_REQUEST')
  const key = { 'Idempotency-Key': 'fixture-order-refund' }
  await denied(
    call(admin.browser, refund, 'POST', {}, { ...key, 'X-CSRF-Token': 'forged' }),
    403,
    'FORBIDDEN',
  )
  await denied(
    call(admin.browser, refund, 'POST', {}, { ...key, Origin: 'https://untrusted.localhost' }),
    403,
    'FORBIDDEN',
  )
  await denied(
    call(admin.browser, overview, 'GET', undefined, { Authorization: 'Bearer ' + secret() }),
    400,
    'INVALID_REQUEST',
  )
  await denied(call(admin.browser, prefix + '/orders/order%2Fone'), 404, 'NOT_FOUND')
  await denied(call(admin.browser, prefix + '/orders//order.one'), 404, 'NOT_FOUND')
  await denied(call(admin.browser, prefix + '/unknown'), 404, 'NOT_FOUND')
  await denied(call(admin.browser, refund), 405, 'METHOD_NOT_ALLOWED')
  await denied(call(admin.browser, prefix + '/overview?month=2026-13'), 400, 'INVALID_REQUEST')
  await denied(call(admin.browser, overview + '&month=2026-11'), 400, 'INVALID_REQUEST')
  await denied(call(admin.browser, prefix + '/pricing?actorUserId=forged'), 400, 'INVALID_REQUEST')
  await denied(call(admin.browser, prefix + '/orders/unavailable'), 503, 'AUTH_UNAVAILABLE')

  await run(
    "UPDATE auth_platform_permission SET status='REVOKED',revoked_at=? WHERE user_id=?",
    at + 1,
    admin.user,
  )
  await denied(call(admin.browser, overview), 403, 'FORBIDDEN')
  await denied(call(admin.browser, refund, 'POST', {}, key), 403, 'FORBIDDEN')
  assert.equal(
    (await call(admin.browser, '/billing/credits/balance')).data.path,
    '/api/v1/credits/balance',
  )
  assert.equal(
    (await call(member.browser, '/billing/credits/balance')).data.actorUserId,
    member.user,
  )
  await run(
    "UPDATE auth_platform_permission SET status='ACTIVE',revoked_at=NULL WHERE user_id=?",
    admin.user,
  )
  await run('UPDATE auth_login_session SET revoked_at=? WHERE id=?', at + 2, admin.login)
  await denied(call(admin.browser, overview), 401, 'SESSION_EXPIRED')
})
