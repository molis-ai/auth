import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { getRustProxy, initializeLocalRuntime } from '../scripts/local-runtime.mjs'
import { captureAuthFailures, secret, challenge, hash } from './fixtures.ts'

test('LIVE signup and password reset mail: shared delivery, failed delivery and late-response fencing', async (suite) => {
  const origin = 'http://127.0.0.1:8787'
  let code = '',
    sent = 0,
    failureStatus = 0,
    failureCode = 'InvalidMailAddress.NotFound'
  const failures = captureAuthFailures()
  let expectedSubject = 'Molis 注册验证码'
  let duringSend: (() => Promise<void>) | undefined
  const p = await getRustProxy(
    {
      AUTH_ORIGIN: origin,
      MOLIS_ENVIRONMENT: 'dev',
      ALIYUN_MAIL_TEST_ALLOWLIST: 'alice@example.test',
      ALIYUN_ACCESS_KEY_ID: 'test-key',
      ALIYUN_ACCESS_KEY_SECRET: secret(),
      ALIYUN_MAIL_REGION: 'cn-hangzhou',
      ALIYUN_MAIL_ACCOUNT_NAME: 'no-reply@notify.example.test',
      UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
        environmentId: 'unified-local',
        kind: 'LOCAL',
        authOrigin: origin,
        deliveryMode: 'LIVE',
        providerMode: 'MOCK',
      }),
    },
    async (request: Request) => {
      assert.equal(request.url, 'https://dm.aliyuncs.com/')
      assert.equal(request.method, 'POST')
      sent++
      const f = new URLSearchParams(await request.text())
      assert.equal(f.get('Action'), 'SingleSendMail')
      assert.equal(f.get('Version'), '2015-11-23')
      assert.equal(f.get('AccountName'), 'no-reply@notify.example.test')
      assert.equal(f.get('ToAddress'), 'alice@example.test')
      assert.equal(f.get('ReplyToAddress'), 'false')
      assert.equal(f.get('Subject'), expectedSubject)
      assert.equal(f.get('FromAlias'), 'Molis')
      assert.match(
        f.get('TextBody')!,
        expectedSubject.includes('注册')
          ? /你正在使用此邮箱注册 Molis 账号。/
          : /你正在重置 Molis 账号密码。/,
      )
      assert.match(f.get('TextBody')!, /请勿向他人透露验证码。/)
      code = f.get('TextBody')!.match(/\d{6}/)![0]
      if (duringSend) await duringSend()
      return failureStatus
        ? Response.json({ Code: failureCode }, { status: failureStatus })
        : Response.json({ RequestId: 'test-request', EnvId: 'test-mail' })
    },
    undefined,
    failures,
  )
  try {
    await initializeLocalRuntime(p)
    let db = p.env.DB
    for (const sql of readFileSync(
      new URL('../unified-account-local-seed.sql', import.meta.url),
      'utf8',
    )
      .replace(/--[^\n]*/g, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(sql).run()
    await db
      .prepare("UPDATE auth_environment SET delivery_mode='LIVE' WHERE id='unified-local'")
      .run()
    async function api(path: string, body: unknown, proof?: string) {
      const r = await p.fetch(
        new Request(origin + '/api/v1' + path, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': secret(),
            ...(proof ? { 'X-Auth-Initiator-Proof': proof } : {}),
          },
          body: JSON.stringify(body),
        }),
      )
      return { status: r.status, ...(await r.json()) }
    }
    async function begin(purpose = 'EMAIL_SIGNUP') {
      await db.prepare('DELETE FROM auth_rate_bucket').run()
      const proof = secret()
      const r = await api('/auth/transactions', {
        clientId: 'molis-work-unified-local',
        purpose,
        method: 'EMAIL_CODE',
        redirectUri: 'http://127.0.0.1:4207/account/callback',
        state: secret(),
        codeChallenge: challenge(secret()),
        codeChallengeMethod: 'S256',
        initiatorChallenge: challenge(proof),
      })
      assert.equal(r.status, 200, JSON.stringify(r))
      return { proof, id: r.data.transactionId, path: '/auth/transactions/' + r.data.transactionId }
    }
    const denied = await begin()
    const blocked = await api(
      denied.path + '/challenges',
      { channel: 'EMAIL', address: 'unlisted@example.test' },
      denied.proof,
    )
    assert.equal(blocked.status, 503)
    assert.equal(sent, 0)

    const t = await begin()
    const d = await api(
      t.path + '/challenges',
      { channel: 'EMAIL', address: 'ALICE@example.test' },
      t.proof,
    )
    assert.equal(d.status, 200, JSON.stringify(d))
    assert.equal((await db.prepare('SELECT count(*) n FROM auth_mock_delivery').first()).n, 0)
    const verifyPath = t.path + '/challenges/' + d.data.challengeId + '/verify'
    const wrong = code === '000000' ? '111111' : '000000'
    assert.equal((await api(verifyPath, { credential: wrong }, t.proof)).status, 401)
    const v = await api(verifyPath, { credential: code }, t.proof)
    assert.equal(v.status, 200, JSON.stringify(v))
    assert.equal((await api(verifyPath, { credential: code }, t.proof)).status, 401)
    const signup = await api(
      t.path + '/email-signup',
      {
        email: 'alice@example.test',
        password: secret(),
        verificationProof: v.data.verificationProof,
      },
      t.proof,
    )
    assert.equal(signup.status, 200, JSON.stringify(signup))
    expectedSubject = 'Molis 密码重置验证码'
    const reset = await begin('PASSWORD_RESET')
    const resetDelivery = await api(
      reset.path + '/challenges',
      { channel: 'EMAIL', address: 'alice@example.test' },
      reset.proof,
    )
    assert.equal(resetDelivery.status, 200, JSON.stringify(resetDelivery))
    const resetVerify = await api(
      reset.path + '/challenges/' + resetDelivery.data.challengeId + '/verify',
      { credential: code },
      reset.proof,
    )
    assert.equal(resetVerify.status, 200, JSON.stringify(resetVerify))
    const resetProof = await api(reset.path + '/complete', {}, reset.proof)
    assert.equal(resetProof.status, 200, JSON.stringify(resetProof))
    assert.equal(resetProof.data.kind, 'RESET_PROOF')
    const changed = await api(
      '/auth/password-reset/complete',
      {
        transactionId: reset.id,
        resetProof: resetProof.data.resetProof,
        newPassword: secret(),
      },
      reset.proof,
    )
    assert.equal(changed.status, 200, JSON.stringify(changed))
    const beforeUnknown = sent
    const unknown = await begin('PASSWORD_RESET')
    const suppressed = await api(
      unknown.path + '/challenges',
      { channel: 'EMAIL', address: 'unknown@example.test' },
      unknown.proof,
    )
    assert.equal(suppressed.status, 200)
    assert.equal(sent, beforeUnknown, 'unknown email must not receive mail')
    expectedSubject = 'Molis 注册验证码'
    const failed = await begin()
    failureStatus = 404
    assert.equal(
      (
        await api(
          failed.path + '/challenges',
          { channel: 'EMAIL', address: 'alice@example.test' },
          failed.proof,
        )
      ).status,
      503,
    )
    const q = await db
      .prepare('SELECT id,delivery_status FROM auth_verification_challenge WHERE transaction_id=?')
      .bind(failed.id)
      .first()
    assert.equal(q.delivery_status, 'PENDING')
    assert.equal(
      (
        await api(
          failed.path + '/challenges/' + q.id + '/verify',
          { credential: code },
          failed.proof,
        )
      ).status,
      401,
    )
    failureStatus = 0
    const late = await begin()
    duringSend = async () => {
      await db
        .prepare('UPDATE auth_verification_challenge SET invalidated_at=? WHERE transaction_id=?')
        .bind(Date.now(), late.id)
        .run()
    }
    assert.notEqual(
      (
        await api(
          late.path + '/challenges',
          { channel: 'EMAIL', address: 'alice@example.test' },
          late.proof,
        )
      ).status,
      200,
    )
    assert.equal(sent, 4)

    duringSend = undefined
    db = await p.updateBindings({ ALIYUN_MAIL_TEST_ALLOWLIST: '' })
    const unrestricted = await begin()
    const openSend = await api(
      unrestricted.path + '/challenges',
      { channel: 'EMAIL', address: 'alice@example.test' },
      unrestricted.proof,
    )
    assert.equal(openSend.status, 200)
    assert.equal(sent, 5)

    expectedSubject = 'Molis 密码重置验证码'
    for (const timeout of [false, true]) {
      failureStatus = 500
      duringSend = timeout ? () => delay(10_500) : undefined
      const known = await begin('PASSWORD_RESET')
      const knownReply = await api(
        known.path + '/challenges',
        {
          channel: 'EMAIL',
          address: 'alice@example.test',
        },
        known.proof,
      )
      const unknown = await begin('PASSWORD_RESET')
      const unknownReply = await api(
        unknown.path + '/challenges',
        {
          channel: 'EMAIL',
          address: 'unknown@example.test',
        },
        unknown.proof,
      )
      assert.equal(knownReply.status, 200, JSON.stringify(knownReply))
      assert.equal(unknownReply.status, knownReply.status)
      assert.deepEqual(Object.keys(unknownReply).sort(), Object.keys(knownReply).sort())
      assert.deepEqual(Object.keys(knownReply.data).sort(), [
        'challengeId',
        'expiresAt',
        'retryAfterSeconds',
      ])
      assert.deepEqual(Object.keys(unknownReply.data).sort(), Object.keys(knownReply.data).sort())
      assert.equal(knownReply.data.retryAfterSeconds, unknownReply.data.retryAfterSeconds)
      assert.equal(sent, timeout ? 7 : 6)
      for (const [flow, reply] of [
        [known, knownReply],
        [unknown, unknownReply],
      ]) {
        const response = await api(
          flow.path + '/challenges/' + reply.data.challengeId + '/verify',
          { credential: code },
          flow.proof,
        )
        assert.equal(response.status, 401)
      }
      const logs = await failures.forRequest(knownReply.requestId, ['mail.password_reset'])
      assert.equal(logs.length, 1)
      assert.equal(logs[0].code, 'UPSTREAM_UNAVAILABLE')
      assert.equal(logs[0].status, 503)
      assert.equal(logs[0].route, '/api/v1/auth/transactions/{transactionId}/challenges')
      if (timeout) assert.ok(logs[0].duration_ms >= 9_000)
      const http = await failures.waitFor(
        (log) => log.event === 'auth.http.request' && log.request_id === knownReply.requestId,
      )
      const upstream = await failures.waitFor(
        (log) => log.event === 'auth.aliyun.request' && log.request_id === knownReply.requestId,
      )
      assert.equal(http.status, 200)
      assert.equal(http.error_code, 'none')
      assert.equal(upstream.schema, 1)
      assert.equal(upstream.service, 'molis-auth')
      assert.equal(upstream.env, 'dev')
      assert.equal(upstream.action, 'SingleSendMail')
      assert.equal(upstream.outcome, 'failed')
      assert.equal(upstream.error_code, timeout ? 'TIMEOUT' : 'UPSTREAM_ERROR')
      for (const value of [
        'alice@example.test',
        known.proof,
        code,
        known.id,
        knownReply.data.challengeId,
      ]) {
        assert.equal(JSON.stringify([...logs, upstream, http]).includes(value), false)
      }
    }
    await suite.test('SingleSendMail throttling is returned as HTTP 429 RATE_LIMITED', async () => {
      duringSend = undefined
      expectedSubject = 'Molis 注册验证码'
      failureStatus = 400
      for (const providerCode of ['BUSINESS_LIMIT_CONTROL', 'FREQUENCY_FAIL']) {
        failureCode = providerCode
        const flow = await begin()
        const result = await api(
          flow.path + '/challenges',
          { channel: 'EMAIL', address: 'alice@example.test' },
          flow.proof,
        )
        assert.equal(result.status, 429, providerCode)
        assert.equal(result.error.code, 'RATE_LIMITED')
      }
    })
  } finally {
    await p.dispose()
  }
})

test('LIVE invitations send after commit once and preserve success when delivery is skipped or fails', async (t) => {
  const origin = 'http://127.0.0.1:8787'
  const accessToken = secret()
  const logs = captureAuthFailures()
  const delivered: string[] = []
  let outboundError: unknown
  let failure: 'server' | 'timeout' | undefined
  const p = await getRustProxy(
    {
      AUTH_ORIGIN: origin,
      MOLIS_ENVIRONMENT: 'dev',
      ALIYUN_MAIL_TEST_ALLOWLIST: 'alice@example.test',
      ALIYUN_ACCESS_KEY_ID: 'test-key',
      ALIYUN_ACCESS_KEY_SECRET: secret(),
      ALIYUN_MAIL_REGION: 'cn-hangzhou',
      ALIYUN_MAIL_ACCOUNT_NAME: 'no-reply@notify.example.test',
      UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
        environmentId: 'unified-local',
        kind: 'LOCAL',
        authOrigin: origin,
        deliveryMode: 'LIVE',
        providerMode: 'MOCK',
      }),
    },
    async (request: Request) => {
      try {
        assert.equal(request.url, 'https://dm.aliyuncs.com/')
        const form = new URLSearchParams(await request.text())
        assert.equal(form.get('Action'), 'SingleSendMail')
        assert.equal(form.get('ToAddress'), 'alice@example.test')
        assert.equal(form.get('Subject'), 'Molis 团队邀请：加入「Fixture team」')
        const message = form.get('TextBody')!
        assert.match(message, /Fixture owner.*Fixture team/)
        assert.ok(message.includes(origin))
        assert.ok(!message.includes(accessToken))
        assert.doesNotMatch(message, /\/invitations|Bearer|accessToken/)
        const row = await p.env.DB.prepare(
          "SELECT id FROM auth_tenant_invitation WHERE tenant_id='fixture-team' ORDER BY created_at DESC LIMIT 1",
        ).first()
        assert.ok(row, 'the recipient must only receive mail after the invitation commits')
        assert.ok(!message.includes(row.id))
        delivered.push(row.id)
        if (failure === 'timeout') await delay(10_500)
        return failure
          ? Response.json({ Code: 'InternalError' }, { status: 500 })
          : Response.json({ RequestId: 'fixture-mail', EnvId: 'fixture-envelope' })
      } catch (error) {
        outboundError = error
        throw error
      }
    },
    undefined,
    logs,
  )
  t.after(() => p.dispose())
  await initializeLocalRuntime(p)
  const db = p.env.DB
  const at = Date.now() - 1_000
  const run = (sql: string, ...args: (string | number)[]) =>
    db
      .prepare(sql)
      .bind(...args)
      .run()
  await run("UPDATE auth_environment SET delivery_mode='LIVE' WHERE id='unified-local'")
  await run(
    `INSERT INTO auth_user(id,display_name,status,created_at,updated_at) VALUES
    ('fixture-owner','Fixture owner','ACTIVE',?,?),
    ('fixture-email','Fixture recipient','ACTIVE',?,?),
    ('fixture-no-email','Fixture without verified email','ACTIVE',?,?)`,
    at,
    at,
    at,
    at,
    at,
    at,
  )
  await run(
    "INSERT INTO auth_user_email VALUES ('fixture-address','fixture-email','alice@example.test',?,?)",
    at,
    at,
  )
  await run(
    "INSERT INTO auth_user_email VALUES ('fixture-unverified','fixture-no-email','bob@example.test',NULL,?)",
    at,
  )
  await run(
    "INSERT INTO auth_security_sequence(seq,kind,created_at) VALUES (1,'TRANSACTION',?)",
    at,
  )
  await run(
    `INSERT INTO auth_login_session(
    id,user_id,client_id,authenticated_at,last_active_at,absolute_expires_at,user_epoch,created_seq
  ) VALUES ('fixture-login','fixture-owner','molis-auth-web-local',?,?,?,0,1)`,
    at,
    at,
    at + 7_776_000_000,
  )
  await run(
    "INSERT INTO auth_login_access_token VALUES (?,'fixture-login',0,0,?)",
    hash(accessToken),
    at + 900_000,
  )
  await run(
    `INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at)
    VALUES ('fixture-team','Fixture team',?,'ACTIVE','fixture-owner',?,?)`,
    at,
    at,
    at,
  )
  await run(
    `INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at)
    VALUES ('fixture-membership','fixture-team','fixture-owner','OWNER','ACTIVE',?)`,
    at,
  )

  const email = { kind: 'EMAIL', value: 'ALICE@example.test' }
  async function invite(target = email, key = secret()) {
    const response = await p.fetch(
      new Request(origin + '/api/v1/tenants/fixture-team/invitations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + accessToken,
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ target }),
      }),
    )
    return {
      status: response.status,
      requestId: response.headers.get('X-Request-Id'),
      body: await response.json(),
    }
  }
  async function expectNotice(reply: Awaited<ReturnType<typeof invite>>, expected: object) {
    assert.equal(reply.status, 200, JSON.stringify(reply.body))
    const event = await logs.waitFor(
      (record) =>
        record.event === 'auth.invitation.notify' && record.request_id === reply.requestId,
    )
    assert.ifError(outboundError)
    const diagnostics = logs.records.filter((record) => record.request_id === reply.requestId)
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(event[key], value, JSON.stringify(diagnostics))
    }
    assert.ok(event.duration_ms >= 0)
  }

  await run(
    "CREATE TRIGGER reject_invitation BEFORE INSERT ON auth_tenant_invitation BEGIN SELECT RAISE(ABORT,'fixture rollback'); END",
  )
  assert.notEqual((await invite()).status, 200)
  assert.deepEqual(delivered, [])
  await run('DROP TRIGGER reject_invitation')
  const key = secret()
  const original = await invite(email, key)
  await expectNotice(original, { channel: 'EMAIL', outcome: 'sent' })
  const replay = await invite(email, key)
  assert.equal(replay.status, 200)
  assert.deepEqual(replay.body.data, original.body.data)
  assert.notEqual(replay.requestId, original.requestId)
  assert.deepEqual(delivered, [original.body.data.invitationId])

  const directed = await invite({ kind: 'USER', value: 'fixture-email' })
  await expectNotice(directed, { channel: 'EMAIL', outcome: 'sent' })
  assert.deepEqual(delivered, [original.body.data.invitationId, directed.body.data.invitationId])
  await expectNotice(await invite({ kind: 'USER', value: 'fixture-no-email' }), {
    channel: 'EMAIL',
    outcome: 'skipped',
    reason: 'no_verified_email',
  })
  await expectNotice(await invite({ kind: 'EMAIL', value: 'unlisted@example.test' }), {
    channel: 'EMAIL',
    outcome: 'skipped',
    reason: 'recipient_not_allowed',
  })
  await expectNotice(await invite({ kind: 'PHONE', value: '+8613800000111' }), {
    channel: 'SMS',
    outcome: 'skipped',
    reason: 'sms_notification_unsupported',
  })
  assert.equal(delivered.length, 2)

  for (const mode of ['server', 'timeout'] as const) {
    failure = mode
    await expectNotice(await invite(), { outcome: 'failed', error_code: 'UPSTREAM_UNAVAILABLE' })
  }
  assert.equal(delivered.length, 4)
  failure = undefined
  for (let count = 4; count < 10; count++) {
    await expectNotice(await invite(), { outcome: 'sent' })
  }
  await expectNotice(await invite(), { outcome: 'skipped', reason: 'rate_limited' })
  assert.equal(delivered.length, 10)
  assert.equal(await db.prepare('SELECT count(*) n FROM auth_mock_notification').first('n'), 0)
  for (const line of logs.lines.filter((line) => line.includes('auth.invitation.notify'))) {
    assert.doesNotMatch(
      line,
      /alice@example\.test|bob@example\.test|unlisted@example\.test|13800000111/,
    )
  }
})
