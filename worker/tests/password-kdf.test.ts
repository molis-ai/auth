import test from 'node:test'
import assert from 'node:assert/strict'
import { pbkdf2Sync } from 'node:crypto'
import { getRustProxy, initializeLocalRuntime } from '../scripts/local-runtime.mjs'
import { captureAuthLogs, captureAuthFailures, secret, challenge } from './fixtures.ts'

test('private Durable Object derives 600k SHA-256 correctly and rejects custom parameters', async () => {
  const logs = captureAuthLogs()
  const proxy = await getRustProxy(
    { AUTH_ORIGIN: 'http://127.0.0.1:8787' },
    undefined,
    undefined,
    logs,
  )
  try {
    const namespace = proxy.env.PASSWORD_KDF!
    const stub = namespace.get(namespace.idFromName('password-kdf-pool-0'))
    const password = 'fixed-test-密码-é'
    const salt = '000102030405060708090a0b0c0d0e0f'
    async function derive(body: unknown) {
      return stub.fetch('https://password-kdf.internal/derive', {
        method: 'POST',
        headers: { 'X-Request-Id': 'kdf-fixture' },
        body: JSON.stringify(body),
      })
    }
    const response = await derive({ password, salt })
    assert.equal(response.status, 200)
    const timing = await logs.waitFor(
      (log) => log.event === 'auth.password_kdf.derive' && log.request_id === 'kdf-fixture',
    )
    assert.equal(timing.status, 200)
    assert.ok(Number.isInteger(timing.duration_ms) && timing.duration_ms >= 0)
    assert.ok(!JSON.stringify(timing).includes(password) && !JSON.stringify(timing).includes(salt))
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      pbkdf2Sync(password, Buffer.from(salt, 'hex'), 600000, 32, 'sha256'),
    )
    const inputs = [
      { password, salt: 'ff'.repeat(16) },
      { password: '汉'.repeat(170) + 'ab', salt },
    ]
    const results = await Promise.all(inputs.map(derive))
    for (const [index, result] of results.entries()) {
      const input = inputs[index]
      assert.equal(result.status, 200)
      assert.deepEqual(
        Buffer.from(await result.arrayBuffer()),
        pbkdf2Sync(input.password, Buffer.from(input.salt, 'hex'), 600000, 32, 'sha256'),
      )
    }
    for (const body of [
      { password, salt, iterations: 1 },
      { password, salt: '00' },
      { password, salt: 'zz'.repeat(16) },
      { password: 'x'.repeat(513), salt },
      { password: '汉'.repeat(171), salt },
      { password: 'x'.repeat(5000), salt },
      { salt },
    ])
      assert.equal((await derive(body)).status, 400)
    assert.equal((await stub.fetch('https://password-kdf.internal/derive')).status, 404)
    assert.equal(
      (await stub.fetch('https://password-kdf.internal/other', { method: 'POST' })).status,
      404,
    )
    await initializeLocalRuntime(proxy)
    const publicAttempt = await proxy.fetch(
      new Request('http://127.0.0.1:8787/derive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, salt }),
      }),
    )
    assert.notEqual(publicAttempt.status, 200)
  } finally {
    await proxy.dispose()
  }
})

test('missing KDF fails closed without creating accounts or authenticating a transaction', async () => {
  const origin = 'http://127.0.0.1:8787'
  const failures = captureAuthFailures()
  const proxy = await getRustProxy(
    {
      AUTH_ORIGIN: origin,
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
      passwordKdf: false,
      handleStructuredLogs: failures.handleStructuredLogs,
    },
  )
  try {
    await initializeLocalRuntime(proxy)
    const before = await proxy.env.DB.prepare('SELECT count(*) n FROM auth_user').first()
    async function post(path: string, body: unknown, transaction?: string) {
      return proxy.fetch(
        new Request(origin + path, {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            ...(transaction ? { 'X-Auth-Initiator-Proof': transaction } : {}),
          },
          body: JSON.stringify(body),
        }),
      )
    }
    const proof = secret()
    const flow = await post('/api/v1/auth/transactions', {
      clientId: 'molis-auth-web-local',
      redirectUri: origin + '/account/callback',
      codeChallenge: secret(),
      codeChallengeMethod: 'S256',
      state: secret(),
      purpose: 'LOGIN',
      method: 'EMAIL_PASSWORD',
      initiatorChallenge: challenge(proof),
    })
    const { data } = await flow.json()
    const oversized = await post(
      '/api/v1/auth/transactions/' + data.transactionId + '/password',
      { email: 'failure@example.test', password: '汉'.repeat(171) },
      proof,
    )
    assert.equal(oversized.status, 400)
    assert.equal((await oversized.json()).error.code, 'INVALID_REQUEST')
    const password = 'unique-test-password-with-entropy'
    const login = await post(
      '/api/v1/auth/transactions/' + data.transactionId + '/password',
      { email: 'failure@example.test', password },
      proof,
    )
    assert.equal(login.status, 503)
    const { error, requestId } = await login.json()
    assert.equal(error.code, 'AUTH_UNAVAILABLE')
    const logs = await failures.forRequest(requestId, ['password.kdf', 'dispatch'])
    assert.deepEqual(
      logs.map((log) => log.phase),
      ['password.kdf', 'dispatch'],
    )
    for (const log of logs) {
      assert.equal(log.schema, 1)
      assert.equal(log.service, 'molis-auth')
      assert.equal(log.env, 'unknown')
      assert.equal(log.code, 'AUTH_UNAVAILABLE')
      assert.equal(log.route, '/api/v1/auth/transactions/{transactionId}/password')
    }
    for (const value of [password, proof, 'failure@example.test', data.transactionId])
      assert.ok(failures.lines.every((line) => !line.includes(value)))
    const transaction = await proxy.env.DB.prepare(
      'SELECT status FROM auth_product_transaction',
    ).first()
    assert.equal(transaction!.status, 'PENDING')
    assert.deepEqual(await proxy.env.DB.prepare('SELECT count(*) n FROM auth_user').first(), before)
  } finally {
    await proxy.dispose()
  }
})
