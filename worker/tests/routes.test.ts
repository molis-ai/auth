import test from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getRustProxy, initializeLocalRuntime } from '../scripts/local-runtime.mjs'

test('AUTH-U-01 AUTH-U-07 AUTH-C-01 current pages retain security headers; retired entries reject without effects', async () => {
  const origin = 'http://127.0.0.1:8787',
    p = await getRustProxy(
      { AUTH_ORIGIN: origin, MOLIS_LOCAL_GENERATION: 'fixture-health' },
      undefined,
      (r) => {
        const path = new URL(r.url).pathname
        const body = path === '/account/index.html' ? '<head></head>' + path : path
        return new Response(r.method === 'HEAD' ? null : body, {
          headers: {
            'Content-Type': 'text/html',
            'CF-Cache-Status': 'HIT',
            ETag: 'fixture-old',
            'Content-Length': String(Buffer.byteLength(body)),
          },
        })
      },
      {
        fixtureEntrypoint: readFileSync(
          new URL('./fixtures/d1-request-barrier.mjs', import.meta.url),
          'utf8',
        ),
      },
    )
  try {
    const health = await p.fetch(new Request(origin + '/api/v1/health'))
    assert.equal(health.status, 200)
    assert.equal(health.headers.get('Cache-Control'), 'no-store')
    assert.equal((await health.json()).data.status, 'UP')
    assert.equal((await p.fetch(new Request(origin + '/api/v1/readiness'))).status, 503)
    await initializeLocalRuntime(p)
    const ready = await p.fetch(
      new Request(origin + '/api/v1/readiness', {
        headers: { 'X-Fixture-Barrier': 'd1-trace' },
      }),
    )
    assert.equal(ready.status, 200)
    const calls = JSON.parse(ready.headers.get('X-Fixture-D1-Calls')!)
    assert.deepEqual(calls, { read: 1, write: 0 })
    console.log('D1_SAMPLE auth.readiness', JSON.stringify(calls))
    await p.env.DB.prepare('DROP INDEX ix_logout_receipt_proof_expiry').run()
    assert.equal((await p.fetch(new Request(origin + '/api/v1/readiness'))).status, 503)
    assert.equal((await p.fetch(new Request(origin + '/api/v1/health'))).status, 200)
    const authSnapshot = () =>
      p.env.DB.prepare(
        `SELECT
        (SELECT count(*) FROM auth_web_session) sessions,
        (SELECT count(*) FROM auth_browser_transaction) transactions,
        (SELECT count(*) FROM auth_management_audit) audit`,
      ).first()
    const beforeUnsupported = await authSnapshot()
    for (const path of ['/api/account/me', '/api/account/tenants', '/account/callback']) {
      const response = await p.fetch(
        new Request(origin + path, {
          method: 'PROPFIND',
          headers: { 'X-Fixture-Barrier': 'd1-trace' },
        }),
      )
      assert.equal(response.status, 405, path)
      assert.equal((await response.json()).error.code, 'METHOD_NOT_ALLOWED')
      assert.deepEqual(response.headers.getSetCookie(), [])
      assert.deepEqual(JSON.parse(response.headers.get('X-Fixture-D1-Calls')!), {
        read: 0,
        write: 0,
      })
    }
    assert.deepEqual(await authSnapshot(), beforeUnsupported)
    const retired = '/api/v' + 2
    for (const path of ['/', '/login', '/console']) {
      const r = await p.fetch(new Request(origin + path))
      assert.equal(r.status, 200)
      assert.equal(
        await r.text(),
        '<head><meta name="molis-tenant-invite-channels" content="EMAIL"></head>/account/index.html',
      )
      assert.equal(r.headers.get('Cache-Control'), 'no-store')
      assert.equal(r.headers.get('CF-Cache-Status'), null)
      assert.equal(r.headers.get('X-Frame-Options'), 'DENY')
      const head = await p.fetch(new Request(origin + path, { method: 'HEAD' }))
      assert.equal(head.status, r.status)
      assert.equal(await head.text(), '')
      for (const header of [
        'Content-Type',
        'ETag',
        'Content-Length',
        'Content-Encoding',
        'Cache-Control',
      ]) {
        assert.equal(head.headers.get(header), r.headers.get(header), path + ' ' + header)
      }
      assert.match(r.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/)
    }
    const before = await p.env.DB.prepare('SELECT count(*) n FROM auth_user').first()
    for (const path of [
      retired + '/health',
      retired + '/auth/transactions',
      retired + '/users/me',
      retired + '/spaces',
      retired + '/platform/applications',
      retired + '/authorization/check',
      retired + '/authorization/allowed-actions',
      retired + '/platform/services',
      '/oauth2/token',
      '/oauth2/callback/apple',
      '/.well-known/openid-configuration',
    ])
      for (const method of ['GET', 'POST', 'PUT', 'OPTIONS']) {
        const r = await p.fetch(
          new Request(origin + path, {
            method,
            headers: {
              Origin: origin,
              'Content-Type': 'application/json',
              Authorization: 'Bearer synthetic-retired-token',
            },
            ...(method === 'POST' || method === 'PUT' ? { body: '{}' } : {}),
          }),
        )
        assert.equal(r.status, 404, method + ' ' + path)
        assert.equal((await r.json()).error.code, 'NOT_FOUND')
      }
    for (const path of ['/complete', '/provider', '/console/callback', '/auth-ui/index.html'])
      assert.equal((await p.fetch(new Request(origin + path))).status, 404)
    assert.deepEqual(await p.env.DB.prepare('SELECT count(*) n FROM auth_user').first(), before)
    for (const name of ['auth_service', 'auth_service_token'])
      assert.equal(
        await p.env.DB.prepare('SELECT name FROM sqlite_schema WHERE name=?').bind(name).first(),
        null,
      )
    for (const deliveryMode of ['MOCK', 'LIVE']) {
      await p.updateBindings({
        UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
          environmentId: 'unified-local',
          kind: 'LOCAL',
          authOrigin: origin,
          deliveryMode,
          providerMode: 'MOCK',
        }),
      })
      const r = await p.fetch(new Request(origin + '/console'))
      const channels = deliveryMode === 'MOCK' ? 'EMAIL PHONE' : 'EMAIL'
      assert.ok(
        (await r.text()).includes(`name="molis-tenant-invite-channels" content="${channels}"`),
      )
    }
  } finally {
    await p.dispose()
  }
})

test('Assets serve hashed files with security headers and native conditional requests', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'auth-route-assets-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const assets = join(directory, 'auth-ui/assets')
  mkdirSync(assets, { recursive: true })
  copyFileSync(new URL('../../web/public/_headers', import.meta.url), join(directory, '_headers'))
  mkdirSync(join(directory, 'account'))
  writeFileSync(join(directory, 'account/index.html'), '<head></head><body>Auth UI</body>')
  writeFileSync(join(assets, 'index-Abcd_123.js'), 'export {}')
  writeFileSync(join(assets, 'index-Abcd_123.css'), 'body {}')
  const origin = 'http://127.0.0.1:8787'
  const proxy = await getRustProxy(
    { AUTH_ORIGIN: origin, MOLIS_ENVIRONMENT: 'dev' },
    undefined,
    undefined,
    { assetsDirectory: directory },
  )
  t.after(() => proxy.dispose())

  for (const method of ['GET', 'HEAD']) {
    for (const [path, get, head, cache, type, entity] of [
      [
        '/auth-ui/assets/index-Abcd_123.js',
        200,
        200,
        'public, max-age=31536000, immutable',
        /javascript/,
        'export {}',
      ],
      [
        '/auth-ui/assets/index-Abcd_123.css',
        200,
        200,
        'public, max-age=31536000, immutable',
        /text\/css/,
        'body {}',
      ],
      ['/auth-ui/assets/missing-Abcd_123.js', 404, 404, 'no-store', null, null],
      ['/', 200, 200, 'no-store', /text\/html/, null],
      ['/console', 200, 200, 'no-store', /text\/html/, null],
      ['/account/index.html', 404, 404, 'no-store', /application\/json/, null],
      ['/login', 200, 200, 'no-store', /text\/html/, null],
      ['/auth-ui/index.html', 404, 404, 'no-store', /application\/json/, null],
      ['/index.html', 404, 404, 'no-store', /application\/json/, null],
      ['/api/v1/health', 200, 501, 'no-store', /application\/json/, null],
    ] as const) {
      const response = await proxy.fetch(new Request(origin + path, { method }))
      const label = `${method} ${path}`
      assert.equal(response.status, method === 'GET' ? get : head, label)
      const edge = path.startsWith('/auth-ui/assets/') && entity !== null
      assert.equal(response.headers.has('X-Request-ID'), !edge, label)
      assert.equal(response.headers.get('Cache-Control'), cache, label)
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff', label)
      assert.equal(response.headers.get('X-Frame-Options'), 'DENY', label)
      assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer', label)
      assert.match(
        response.headers.get('Content-Security-Policy') ?? '',
        /frame-ancestors 'none'/,
        label,
      )
      assert.equal(
        response.headers.get('Strict-Transport-Security'),
        edge ? 'max-age=31536000' : null,
        label,
      )
      if (type) assert.match(response.headers.get('Content-Type') ?? '', type, label)
      const body = await response.text()
      if (method === 'HEAD') assert.equal(body, '', label)
      else if (entity !== null) assert.equal(body, entity, label)
      if (method === 'GET' && ['/', '/login', '/console'].includes(path)) {
        assert.match(body, /<meta name="molis-tenant-invite-channels" content="EMAIL">/, label)
        assert.match(body, /<meta name="molis-environment" content="DEV · 本地数据">/, label)
        assert.equal(response.headers.get('CF-Cache-Status'), null, label)
      }
      t.diagnostic(`${label} ${response.status}; Worker calls: ${edge ? 0 : 1}`)
    }

    const alias = await proxy.fetch(
      new Request('http://localhost:8787/login?from=alias', { method }),
    )
    assert.equal(alias.status, 302)
    assert.equal(alias.headers.get('Location'), origin + '/login?from=alias')
    assert.equal(alias.headers.get('Cache-Control'), 'no-store')
    assert.equal(alias.headers.get('X-Frame-Options'), 'DENY')
    assert.ok(alias.headers.has('X-Request-ID'))
    assert.equal(await alias.text(), '')
    t.diagnostic(`${method} /login on alias ${alias.status}; Worker called`)
  }

  const asset = origin + '/auth-ui/assets/index-Abcd_123.js'
  const first = await proxy.fetch(new Request(asset))
  const etag = first.headers.get('ETag')
  assert.ok(etag)
  const conditional = await proxy.fetch(new Request(asset, { headers: { 'If-None-Match': etag } }))
  assert.equal(conditional.status, 304)
  assert.equal(conditional.headers.has('X-Request-ID'), false)
  assert.equal(await conditional.text(), '')
  t.diagnostic('GET with If-None-Match: 304; Worker calls: 0')
  const range = await proxy.fetch(new Request(asset, { headers: { Range: 'bytes=0-2' } }))
  // Cloudflare Static Assets do not implement byte ranges.
  assert.equal(range.status, 200)
  assert.equal(range.headers.get('Content-Range'), null)
  assert.equal(range.headers.has('X-Request-ID'), false)
  assert.equal(await range.text(), 'export {}')
  t.diagnostic('GET with Range: full 200 response per Static Assets; Worker calls: 0')
  const write = await proxy.fetch(new Request(asset, { method: 'POST', body: '{}' }))
  assert.equal(write.status, 405)
  assert.equal(write.headers.has('X-Request-ID'), false)
  t.diagnostic('POST existing asset: native 405; Worker calls: 0')
})

test('readiness checks the configured sync read key', async (t) => {
  const origin = 'http://127.0.0.1:8787'
  const p = await getRustProxy({
    AUTH_ORIGIN: origin,
    MOLIS_LOCAL_GENERATION: 'readiness',
    SYNC_READ_SIGNING_ENABLED: 'true',
  })
  t.after(() => p.dispose())
  await initializeLocalRuntime(p)
  const readiness = () => p.fetch(new Request(origin + '/api/v1/readiness'))
  const missing = await readiness()
  assert.equal(missing.status, 503)
  assert.equal((await missing.json()).error.code, 'SYNC_SIGNING_UNAVAILABLE')
  assert.equal(
    (await p.fetch(new Request(origin + '/.well-known/molis-sync-jwks.json'))).status,
    503,
  )
  await p.updateBindings({ SYNC_READ_SIGNING_JWK: '{}' })
  assert.equal((await readiness()).status, 503)
  const jwk = {
    ...generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }),
    kid: 'ready',
  }
  await p.updateBindings({ SYNC_READ_SIGNING_JWK: JSON.stringify(jwk) })
  assert.equal((await readiness()).status, 200)
})
