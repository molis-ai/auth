import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { getRustProxy, initializeLocalRuntime } from '../scripts/local-runtime.mjs'
import { hash, secret, challenge } from './fixtures.ts'
import { bootstrapPlatform } from '../scripts/platform-bootstrap.mjs'
import { validateNamed } from '../../contracts/unified-account/validate.ts'

test('AUTH-U-04 central platform applications and clients require explicit current authority', async () => {
  const origin = 'http://127.0.0.1:8787'
  const p = await getRustProxy(
    {
      AUTH_ORIGIN: origin,
      PLATFORM_ADMIN_IDS: 'admin',
      UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
        environmentId: 'unified-local',
        kind: 'LOCAL',
        authOrigin: origin,
        deliveryMode: 'MOCK',
        providerMode: 'MOCK',
      }),
    },
    undefined,
    undefined,
    {
      fixtureEntrypoint: readFileSync(
        new URL('./fixtures/d1-request-barrier.mjs', import.meta.url),
        'utf8',
      ),
    },
  )
  try {
    await initializeLocalRuntime(p)
    const db = p.env.DB
    for (const sql of readFileSync(
      new URL('../unified-account-local-seed.sql', import.meta.url),
      'utf8',
    )
      .replace(/--[^\n]*/g, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(sql).run()
    const n = Date.now(),
      access = secret()
    const statement = (sql: string, ...values: (string | number)[]) =>
      db.prepare(sql).bind(...values)
    await db.batch([
      statement(
        "INSERT INTO auth_user(id,display_name,status,avatar_data,created_at,updated_at) VALUES ('admin','Admin','ACTIVE',NULL,?,?)",
        n,
        n,
      ),

      statement(
        "INSERT INTO auth_security_sequence(seq,kind,created_at) VALUES (1,'TRANSACTION',?)",
        n,
      ),
      statement(
        "INSERT INTO auth_login_session(id,user_id,client_id,authenticated_at,last_active_at,absolute_expires_at,user_epoch,created_seq) VALUES ('admin-session','admin','molis-work-unified-local',?,?,?,0,1)",
        n,
        n,
        n + 7776000000,
      ),
      statement(
        "INSERT INTO auth_login_access_token VALUES (?,'admin-session',0,0,?)",
        hash(access),
        n + 900000,
      ),
    ])
    async function call(
      path: string,
      body?: unknown,
      method = body === undefined ? 'GET' : 'POST',
      key = secret(),
      token: string | null = access,
    ) {
      const response = await p.fetch(
        new Request(origin + '/api/v1/platform' + path, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Fixture-Barrier': 'd1-trace',
            'Idempotency-Key': key,
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      const calls = JSON.parse(response.headers.get('X-Fixture-D1-Calls')!)
      const data = {
        status: response.status,
        ...(await response.json()),
        d1Calls: calls,
        retryAfter: response.headers.get('Retry-After'),
      }
      if (method !== 'GET' && response.ok) {
        console.log('PLATFORM_D1', method, path, JSON.stringify(calls))
        assert.equal(calls.read, 1)
        assert.ok(calls.write <= 1)
        const replay = await p.fetch(
          new Request(origin + '/api/v1/platform' + path, {
            method,
            headers: {
              Authorization: 'Bearer ' + token,
              'Idempotency-Key': key,
              'Content-Type': 'application/json',
              'X-Fixture-Barrier': 'd1-trace',
            },
            body: JSON.stringify(body),
          }),
        )
        assert.deepEqual((await replay.json()).data, data.data)
        assert.deepEqual(JSON.parse(replay.headers.get('X-Fixture-D1-Calls')!), {
          read: 1,
          write: 0,
        })
      }
      return data
    }
    function ok(value: any, schema: string) {
      assert.equal(value.status, 200, JSON.stringify(value))
      assert.ok(validateNamed(schema, value.data), schema + JSON.stringify(value))
      return value.data
    }
    async function grant(permission: string) {
      await statement(
        "INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at) VALUES ('admin',?,'ACTIVE','admin',?)",
        permission,
        n,
      ).run()
    }
    assert.equal((await call('/applications', undefined, 'GET', secret(), null)).status, 401)
    assert.equal((await call('/applications')).status, 403) // V1 admin configuration is not central authority.
    assert.equal((await call('/applications', { name: 'Denied' })).status, 403)
    await grant('APPLICATION_WRITE')
    assert.equal((await call('/applications')).status, 403)
    assert.equal((await call('/applications', { name: 'Forged', platformAdmin: true })).status, 400)
    const key = secret()
    const pair = await Promise.all([
      call('/applications', { name: 'Managed' }, 'POST', key),
      call('/applications', { name: 'Managed' }, 'POST', key),
    ])
    const app = ok(pair[0], 'PlatformApplication')
    assert.deepEqual(ok(pair[1], 'PlatformApplication'), app)
    assert.equal((await call('/applications', { name: 'Different' }, 'POST', key)).status, 409)
    await grant('APPLICATION_READ')
    const page = ok(await call('/applications?limit=1'), 'PlatformApplicationPage')
    assert.ok(page.nextCursor)
    ok(await call('/applications?limit=1&cursor=' + page.nextCursor), 'PlatformApplicationPage')
    assert.equal((await call('/applications?actor=other')).status, 400)
    ok(await call('/applications/' + app.applicationId), 'PlatformApplication')
    assert.equal(
      (
        await call(
          '/applications/' + app.applicationId,
          { name: 'Stale', status: 'ACTIVE', expectedVersion: 99 },
          'PATCH',
        )
      ).status,
      409,
    )
    const updated = ok(
      await call(
        '/applications/' + app.applicationId,
        { name: 'Updated', status: 'ACTIVE', expectedVersion: 0 },
        'PATCH',
      ),
      'PlatformApplication',
    )
    assert.equal(updated.version, 1)
    assert.equal(
      (
        await call(
          '/applications/molis-work-unified-local-app',
          { name: 'Self', status: 'DISABLED', expectedVersion: 0 },
          'PATCH',
        )
      ).status,
      403,
    )
    const clientBody = {
      clientId: 'managed-client',
      clientType: 'WEB',
      environmentId: 'unified-local',
      allowedOrigins: ['http://127.0.0.1:4208'],
      redirectAllowlist: ['http://127.0.0.1:4208/account/callback'],
    }
    assert.equal(
      (await call('/applications/' + app.applicationId + '/clients', clientBody)).status,
      403,
    )
    await grant('CLIENT_WRITE')
    assert.equal(
      (
        await call('/applications/' + app.applicationId + '/clients', {
          ...clientBody,
          redirectAllowlist: ['https://evil.example/callback'],
        })
      ).status,
      400,
    )
    const clientKey = secret()
    const client = ok(
      await call('/applications/' + app.applicationId + '/clients', clientBody, 'POST', clientKey),
      'PlatformLoginClient',
    )
    assert.equal(client.policyVersion, 0)
    assert.equal(
      (
        await db
          .prepare("SELECT environment_id FROM auth_client WHERE client_id='managed-client'")
          .first()
      ).environment_id,
      'unified-local',
    )
    assert.equal((await call('/clients/managed-client')).status, 403)
    await grant('CLIENT_READ')
    ok(await call('/clients/managed-client'), 'PlatformLoginClient')
    assert.equal(
      ok(await call('/applications/' + app.applicationId + '/clients'), 'PlatformLoginClientPage')
        .items.length,
      1,
    )
    const edit = {
      status: 'DISABLED',
      allowedOrigins: clientBody.allowedOrigins,
      redirectAllowlist: clientBody.redirectAllowlist,
      expectedVersion: 0,
      expectedPolicyVersion: 0,
    }
    assert.equal(
      (await call('/clients/managed-client', { ...edit, expectedPolicyVersion: 4 }, 'PATCH'))
        .status,
      409,
    )
    const disabled = ok(await call('/clients/managed-client', edit, 'PATCH'), 'PlatformLoginClient')
    assert.equal(disabled.version, 1)
    assert.equal(disabled.policyVersion, 1)
    await statement(
      "UPDATE auth_platform_permission SET status='REVOKED',revoked_at=?,version=version+1 WHERE user_id='admin' AND permission='CLIENT_WRITE'",
      Date.now(),
    ).run()
    assert.equal(
      (await call('/applications/' + app.applicationId + '/clients', clientBody, 'POST', clientKey))
        .status,
      403,
    )
    // Failed domain writes, audit and receipt must roll back together.
    await db
      .prepare(
        "CREATE TRIGGER fail_client_insert BEFORE INSERT ON auth_client BEGIN SELECT RAISE(ABORT,'injected failure'); END",
      )
      .run()
    await statement(
      "UPDATE auth_platform_permission SET status='ACTIVE',revoked_at=NULL,version=version+1 WHERE user_id='admin' AND permission='CLIENT_WRITE'",
    ).run()
    const before = (await db.prepare('SELECT count(*) n FROM auth_management_audit').first()).n
    assert.ok(
      (
        await call('/applications/' + app.applicationId + '/clients', {
          ...clientBody,
          clientId: 'failed-client',
        })
      ).status >= 400,
    )
    assert.equal(
      (
        await db
          .prepare("SELECT count(*) n FROM auth_client WHERE client_id='failed-client'")
          .first()
      ).n,
      0,
    )
    assert.equal(
      (await db.prepare('SELECT count(*) n FROM auth_management_audit').first()).n,
      before,
    )
    // Bootstrap refuses existing grants and rolls back without adding authority.
    await assert.rejects(() => bootstrapPlatform(db, 'admin'))
    await db.prepare('DELETE FROM auth_platform_permission').run()
    await assert.rejects(() => bootstrapPlatform(db, 'missing-user'))
    assert.equal((await db.prepare('SELECT count(*) n FROM auth_platform_permission').first()).n, 0)
    const initialized = await bootstrapPlatform(db, 'admin')
    const meResponse = await p.fetch(
      new Request(origin + '/api/v1/users/me', { headers: { Authorization: 'Bearer ' + access } }),
    )
    assert.equal(meResponse.status, 200)
    const me = await meResponse.json()
    assert.ok(validateNamed('MeView', me.data), JSON.stringify(me.data))
    assert.equal(me.data.platformCapabilities.length, initialized.capabilities.length)

    assert.ok(initialized.capabilities.includes('APPLICATION_WRITE'))
    assert.ok(initialized.capabilities.includes('CLIENT_WRITE'))
    await assert.rejects(() => bootstrapPlatform(db, 'admin'))

    await statement(
      "INSERT INTO auth_user(id,display_name,status,avatar_data,created_at,updated_at) VALUES ('target','Target','ACTIVE',NULL,?,?)",
      n,
      n,
    ).run()
    ok(await call('/users'), 'PlatformUserPage')
    const countDenied = async () =>
      Number(
        (
          await db
            .prepare("SELECT count(*) n FROM auth_management_audit WHERE outcome='DENIED'")
            .first()
        ).n,
      )
    const conditional = async (resource: string, token: string, etag?: string) =>
      p.fetch(
        new Request(origin + '/api/v1/platform' + resource, {
          headers: { Authorization: 'Bearer ' + token, ...(etag ? { 'If-None-Match': etag } : {}) },
        }),
      )
    for (const resource of [
      '/users/target',
      '/applications/' + app.applicationId,
      '/clients/managed-client',
      '/audit-events?to=' + encodeURIComponent(new Date(n - 1).toISOString()),
    ]) {
      const fresh = await conditional(resource, access)
      assert.equal(fresh.status, 200)
      assert.equal(fresh.headers.get('Cache-Control'), 'private, no-cache')
      const tag = fresh.headers.get('ETag')
      assert.ok(tag)
      assert.equal((await conditional(resource, access, tag)).status, 304)
      assert.equal((await conditional(resource, secret(), tag)).status, 401)
    }
    for (const [capability, endpoint, body, operation] of [
      [
        'USER_STATUS',
        '/users/target/status',
        { status: 'DISABLED', expectedVersion: 0, reason: 'denied status' },
        'user.status',
      ],
      [
        'PLATFORM_PERMISSION_WRITE',
        '/users/target/permissions/CLIENT_READ',
        { enabled: true, expectedVersion: null, reason: 'denied grant' },
        'permission.set',
      ],
    ] as const) {
      await statement(
        "UPDATE auth_platform_permission SET status='REVOKED',revoked_at=? WHERE user_id='admin' AND permission=?",
        n,
        capability,
      ).run()
      const denied = await call(endpoint, body, 'PATCH')
      assert.equal(denied.status, 403)
      assert.deepEqual(denied.d1Calls, { read: 1, write: 1 })
      const events = ok(
        await call('/audit-events?result=DENIED&category=account&operation=' + operation),
        'AuditEventPage',
      ).items
      assert.ok(
        events.some(
          (event: any) =>
            event.requestId === denied.requestId &&
            event.target.kind === 'USER' &&
            event.reason === body.reason,
        ),
      )
      await statement(
        "UPDATE auth_platform_permission SET status='ACTIVE',revoked_at=NULL WHERE user_id='admin' AND permission=?",
        capability,
      ).run()
    }
    const beforeDenied = await countDenied()
    const malformed = await call(
      '/users/target/status',
      { status: 'DISABLED', expectedVersion: 0, reason: '   ' },
      'PATCH',
    )
    assert.equal(malformed.status, 400)
    assert.equal(
      (
        await call(
          '/users/target/status',
          { status: 'DISABLED', expectedVersion: 0, reason: 'test' },
          'PATCH',
          secret(),
          null,
        )
      ).status,
      401,
    )
    assert.equal(await countDenied(), beforeDenied)
    for (const [path, body] of [
      [
        '/users/target/permissions/CLIENT_READ',
        { enabled: false, expectedVersion: null, reason: 'absent' },
      ],
      ['/users/target/status', { status: 'ACTIVE', expectedVersion: 0, reason: 'same' }],
    ] as const) {
      assert.equal((await call(path, body, 'PATCH')).status, 409)
    }
    assert.equal(
      (
        await db
          .prepare("SELECT COUNT(*) n FROM auth_platform_permission WHERE user_id='target'")
          .first()
      ).n,
      0,
    )
    assert.equal(
      (await call('/applications/' + app.applicationId + '/clients', clientBody)).error.code,
      'ALREADY_EXISTS',
    )
    const filtered = ok(
      await call('/applications?q=Updated&status=ACTIVE'),
      'PlatformApplicationPage',
    )
    assert.equal(
      filtered.items.find((a: any) => a.applicationId === app.applicationId).clientCount,
      1,
    )
    assert.ok(
      ok(await call('/environments'), 'PlatformEnvironmentList').some(
        (e: any) => e.environmentId === 'unified-local',
      ),
    )
    assert.ok(
      ok(
        await call('/users?hasPermission=true&capability=USER_READ'),
        'PlatformUserPage',
      ).items.some((u: any) => u.userId === 'admin'),
    )
    const user = ok(await call('/users/target'), 'PlatformUser')
    const granted = ok(
      await call(
        '/users/target/permissions/CLIENT_READ',
        { enabled: true, expectedVersion: null, reason: 'Synthetic grant' },
        'PATCH',
      ),
      'PlatformPermission',
    )
    assert.equal(granted.status, 'ACTIVE')
    assert.equal(
      ok(await call('/users/target/permissions'), 'PlatformPermissionPage').items.length,
      1,
    )
    assert.equal(
      (
        await call(
          '/users/admin/permissions/PLATFORM_PERMISSION_WRITE',
          { enabled: false, expectedVersion: 0, reason: 'Reject last administrator' },
          'PATCH',
        )
      ).status,
      403,
    )
    const expandedReply = await call('/users/target?include=permissions')
    assert.equal(ok(expandedReply, 'PlatformUser').permissions[0].capability, 'CLIENT_READ')
    assert.deepEqual(expandedReply.d1Calls, { read: 1, write: 0 })
    for (const kind of ['platform:write', 'platform:search']) {
      await statement(
        'INSERT OR REPLACE INTO auth_rate_bucket VALUES (?,60,?)',
        kind + ':admin',
        Date.now() + 60000,
      ).run()
      const count = await countDenied()
      const limited =
        kind === 'platform:write'
          ? await call(
              '/users/target/status',
              { status: 'DISABLED', expectedVersion: 0, reason: 'limited' },
              'PATCH',
            )
          : await call('/users?q=target')
      assert.equal(limited.status, 429)
      assert.ok(Number(limited.retryAfter) > 0)
      assert.deepEqual(limited.d1Calls, { read: 1, write: 0 })
      assert.deepEqual((await call('/users')).d1Calls, { read: 1, write: 0 })
      assert.equal(await countDenied(), count)
      await statement('DELETE FROM auth_rate_bucket WHERE bucket_hash=?', kind + ':admin').run()
    }
    const stopped = ok(
      await call(
        '/users/target/status',
        { status: 'DISABLED', expectedVersion: user.version, reason: 'Synthetic disable' },
        'PATCH',
      ),
      'PlatformUser',
    )
    assert.equal(stopped.status, 'DISABLED')
    assert.equal(
      (
        await call(
          '/users/admin/status',
          { status: 'DISABLED', expectedVersion: 0, reason: 'Self lockout' },
          'PATCH',
        )
      ).status,
      403,
    )
    const started = ok(
      await call(
        '/users/target/status',
        { status: 'ACTIVE', expectedVersion: stopped.version, reason: 'Synthetic enable' },
        'PATCH',
      ),
      'PlatformUser',
    )
    assert.equal(started.version, 2)
    // Admin-managed email: deny missing permission, check uniqueness/version, revoke sessions and audit.
    await statement(
      "UPDATE auth_platform_permission SET status='REVOKED',revoked_at=1 WHERE user_id='admin' AND permission='USER_EMAIL_WRITE'",
    ).run()
    const changeEmail = {
      email: 'target-new@example.test',
      expectedVersion: started.version,
      reason: 'Verified owner correction',
    }
    assert.equal((await call('/users/target/email', changeEmail, 'PATCH')).status, 403)
    await statement(
      "UPDATE auth_platform_permission SET status='ACTIVE',revoked_at=NULL WHERE user_id='admin' AND permission='USER_EMAIL_WRITE'",
    ).run()
    await statement(
      "INSERT INTO auth_user_email VALUES ('occupied','admin','occupied@example.test',?,?)",
      n,
      n,
    ).run()
    assert.equal(
      (
        await call(
          '/users/target/email',
          { ...changeEmail, email: 'occupied@example.test' },
          'PATCH',
        )
      ).status,
      409,
    )
    assert.equal(
      (await call('/users/target/email', { ...changeEmail, expectedVersion: 0 }, 'PATCH')).status,
      409,
    )
    await statement(
      "INSERT INTO auth_login_session(id,user_id,client_id,authenticated_at,last_active_at,absolute_expires_at,user_epoch,created_seq) VALUES ('target-live','target','molis-work-unified-local',?,?,?,1,1)",
      n,
      n,
      n + 7776000000,
    ).run()
    const emailUpdated = ok(await call('/users/target/email', changeEmail, 'PATCH'), 'PlatformUser')
    assert.equal(emailUpdated.email, changeEmail.email)
    assert.ok(
      (await db.prepare("SELECT revoked_at FROM auth_login_session WHERE id='target-live'").first())
        .revoked_at,
    )
    assert.equal(
      (
        await db
          .prepare("SELECT canonical_email FROM auth_user_email WHERE user_id='target'")
          .first()
      ).canonical_email,
      changeEmail.email,
    )
    const audit = await db
      .prepare(
        "SELECT target_id,reason FROM auth_management_audit WHERE operation='user.email' AND outcome='SUCCESS'",
      )
      .first()
    assert.equal(audit.target_id, 'target')
    assert.equal(audit.reason, changeEmail.reason)
    const deniedEmail = async (body: unknown, path = '/api/v1/users/me/reauthentications') => {
      const r = await p.fetch(
        new Request(origin + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + access },
          body: JSON.stringify(body),
        }),
      )
      assert.equal(r.status, 403, await r.text())
    }
    const base = {
      clientId: 'molis-work-unified-local',
      method: 'PHONE_OTP',
      redirectUri: 'http://127.0.0.1:4207/account/callback',
      state: secret(),
      codeChallenge: challenge(secret()),
      codeChallengeMethod: 'S256',
      initiatorChallenge: challenge(secret()),
    }
    await deniedEmail({ ...base, operation: 'BIND_METHOD', target: { method: 'EMAIL' } })
    await deniedEmail({ ...base, operation: 'REPLACE_METHOD', target: { bindingId: 'occupied' } })
    await deniedEmail({ ...base, operation: 'UNLINK_METHOD', target: { bindingId: 'occupied' } })
    await deniedEmail(
      { ...base, purpose: 'BIND', method: 'EMAIL_CODE' },
      '/api/v1/auth/transactions',
    )
    // AUTH-C-01: an authenticated operator cannot resurrect retired service administration.
    const beforeRetired = (await db.prepare('SELECT count(*) n FROM auth_management_audit').first())
      .n
    assert.equal((await call('/applications/' + app.applicationId + '/services')).status, 404)
    assert.equal(
      (await call('/applications/' + app.applicationId + '/services', { name: 'Retired' })).status,
      404,
    )
    for (const capability of ['SERVICE_READ', 'SERVICE_WRITE'])
      assert.equal(
        (
          await call(
            '/users/target/permissions/' + capability,
            { enabled: true, expectedVersion: null, reason: 'Retired' },
            'PATCH',
          )
        ).status,
        400,
      )
    assert.equal(
      (await db.prepare('SELECT count(*) n FROM auth_management_audit').first()).n,
      beforeRetired,
    )
    await statement(
      "UPDATE auth_login_session SET revoked_at=? WHERE id='admin-session'",
      Date.now(),
    ).run()
    assert.equal((await call('/applications', { name: 'After revocation' })).status, 401)
  } finally {
    await p.dispose()
  }
})
