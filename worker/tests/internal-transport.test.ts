import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { jwtVerify } from 'jose'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { compatibilityDate } from '../scripts/environment.mjs'
import { initializeLocalRuntime } from '../scripts/local-runtime.mjs'
import { upstreamFetch } from '../rust/src/runtime/internal-transport.js'
import { hash, secret } from './fixtures.ts'

const header = 'X-Molis-Internal-Secret'
const shared = secret()
const subscriptionPolicy = '/internal/v1/role-policies/subscription-management'
const authOrigin = 'http://127.0.0.1:8787'
const accessToken = secret()
const bridgePaths = [
  '/internal/v1/sessions/introspect',
  '/internal/v1/subjects/verify',
  '/internal/v1/platform/audit/authorize',
  '/internal/v1/tenants/members/verify',
  '/internal/v1/sync-read-proof',
  '/internal/v1/platform/billing/authorize',
]

async function expectError(response: Response, status: number, code: string) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.equal(response.headers.get(header), null)
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null)
  const body = await response.text()
  assert.equal(JSON.parse(body).error.code, code)
  assert.equal(body.includes(shared), false)
  assert.equal(body.includes(accessToken), false)
}

test('Auth bridge enforces the private channel and reads current Work billing identity', async (t) => {
  const origin = 'https://auth.test.molis.ai'
  const boundOrigin = 'https://auth.internal'
  const clientId = 'molis-auth-web-local'
  const [introspect, verify, audit, members, issueProof, billing] = bridgePaths
  const root = new URL('../rust/', import.meta.url)
  const workerPath = (path: string) => fileURLToPath(new URL(path, root))
  const signing = generateKeyPairSync('ed25519')
  const authWorker = {
    compatibilityDate,
    modulesRoot: workerPath('.'),
    modules: [
      {
        type: 'ESModule' as const,
        path: workerPath('build/metered-auth-entrypoint.mjs'),
        contents: `
          import { WorkerEntrypoint } from 'cloudflare:workers'
          import { AuthInternalIdentity } from './index.js'
          import { D1Database } from './d1-request-barrier.mjs'
          import { authBridgeTransport } from '../src/runtime/internal-transport.js'
          export { default, PasswordKdf } from '../src/runtime/entrypoint.js'
          export class AuthInternal extends WorkerEntrypoint {
            async fetch(request) {
              const counts = { read: 0, write: 0 }
              let policyStatements = 0
              const DB = this.env.DB && new D1Database(
                this.env.DB,
                (_operation, statements, moment = 'before') => {
                  if (moment !== 'before') return
                  const read = statements.every(sql => sql.trimStart().startsWith('SELECT'))
                  counts[read ? 'read' : 'write']++
                  policyStatements += statements.filter(sql => sql.includes('FROM auth_role_permission_policy')).length
                },
              )
              const response = await authBridgeTransport(
                request, { ...this.env, DB }, AuthInternalIdentity.authorize,
              )
              response.headers.set('X-Fixture-D1-Calls', JSON.stringify(counts))
              response.headers.set('X-Fixture-Policy-Statements', String(policyStatements))
              return response
            }
          }
        `,
      },
      {
        type: 'ESModule' as const,
        path: workerPath('build/d1-request-barrier.mjs'),
        contents: readFileSync(
          new URL('./fixtures/d1-request-barrier.mjs', import.meta.url),
          'utf8',
        ),
      },
      { type: 'ESModule' as const, path: workerPath('src/runtime/entrypoint.js') },
      { type: 'ESModule' as const, path: workerPath('src/runtime/internal-transport.js') },
      { type: 'ESModule' as const, path: workerPath('build/index.js') },
      { type: 'CompiledWasm' as const, path: workerPath('build/index_bg.wasm') },
    ],
  }
  const options = convertV4MiniflareOptions({
    workers: [
      {
        name: 'caller',
        compatibilityDate,
        modules: true,
        script: `export default {
          fetch(request, env) {
            const target = request.headers.get('X-Fixture-Auth')
            const binding = target === 'missing-secret' ? env.AUTH_MISSING
              : target === 'missing-config' ? env.AUTH_UNCONFIGURED : env.AUTH
            return binding.fetch(request)
          }
        }`,
        serviceBindings: {
          AUTH: { name: 'auth', entrypoint: 'AuthInternal' },
          AUTH_MISSING: { name: 'missing-secret', entrypoint: 'AuthInternal' },
          AUTH_UNCONFIGURED: { name: 'missing-config', entrypoint: 'AuthInternal' },
        },
      },
      {
        ...authWorker,
        name: 'auth',
        d1Databases: { DB: 'auth-bridge-test' },
        bindings: {
          MOLIS_ENVIRONMENT: 'test',
          SYNC_READ_SIGNING_JWK: JSON.stringify({
            ...signing.privateKey.export({ format: 'jwk' }),
            kid: 'work',
          }),
          MOLIS_INTERNAL_SECRET: shared,
          AUTH_ORIGIN: origin,
          AUTH_WEB_CLIENT_ID: clientId,
          UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
            environmentId: 'unified-local',
            kind: 'TEST',
            authOrigin: origin,
            deliveryMode: 'MOCK',
            providerMode: 'MOCK',
          }),
        },
      },
      { ...authWorker, name: 'missing-secret', bindings: { MOLIS_ENVIRONMENT: 'prod' } },
      {
        ...authWorker,
        name: 'missing-config',
        d1Databases: { DB: 'auth-bridge-test' },
        bindings: { MOLIS_ENVIRONMENT: 'test', MOLIS_INTERNAL_SECRET: shared, AUTH_ORIGIN: origin },
      },
      {
        ...authWorker,
        name: 'local',
        d1Databases: { DB: 'auth-bridge-test' },
        bindings: {
          MOLIS_ENVIRONMENT: 'dev',
          MOLIS_LOCAL_GENERATION: 'fixture',
          AUTH_ORIGIN: authOrigin,
          AUTH_WEB_CLIENT_ID: clientId,
          MOLIS_INTERNAL_SECRET: shared,
          UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
            environmentId: 'unified-local',
            kind: 'LOCAL',
            authOrigin,
            deliveryMode: 'MOCK',
            providerMode: 'MOCK',
          }),
        },
      },
    ],
  })
  const mf = new Miniflare(options)
  t.after(() => mf.dispose())
  const direct = await mf.getWorker('auth')
  const local = await mf.getWorker('local')
  for (const path of [...bridgePaths, subscriptionPolicy, '/internal/v1', '/internal/v1/other']) {
    for (const method of ['GET', 'POST', 'OPTIONS']) {
      await expectError(
        await direct.fetch(origin + path, {
          method,
          headers: { [header]: shared, Authorization: 'Bearer ' + accessToken },
        }),
        404,
        'NOT_FOUND',
      )
    }
  }
  for (const path of bridgePaths) {
    await expectError(
      await mf.dispatchFetch(boundOrigin + path, {
        headers: { 'X-Fixture-Auth': 'missing-secret' },
      }),
      503,
      'AUTH_UNAVAILABLE',
    )
    await expectError(await mf.dispatchFetch(boundOrigin + path), 404, 'NOT_FOUND')
    await expectError(
      await mf.dispatchFetch(boundOrigin + path, { headers: { [header]: secret() } }),
      404,
      'NOT_FOUND',
    )
    await expectError(
      await mf.dispatchFetch(boundOrigin + path, { headers: { [header]: shared } }),
      405,
      'METHOD_NOT_ALLOWED',
    )
    await expectError(
      await local.fetch(authOrigin + path, { headers: { [header]: shared } }),
      path === issueProof ? 404 : 405,
      path === issueProof ? 'NOT_FOUND' : 'METHOD_NOT_ALLOWED',
    )
    await expectError(
      await local.fetch(origin + path, { headers: { [header]: shared } }),
      404,
      'NOT_FOUND',
    )
  }
  await expectError(await mf.dispatchFetch(boundOrigin + subscriptionPolicy), 404, 'NOT_FOUND')
  const policyGet = (headers = {}, path = subscriptionPolicy) =>
    mf.dispatchFetch(boundOrigin + path, {
      headers: { [header]: shared, ...headers },
    })
  await expectError(
    await policyGet({ Authorization: 'Bearer ' + accessToken }),
    400,
    'INVALID_REQUEST',
  )
  await expectError(await policyGet({ Cookie: 'session=fixture' }), 400, 'INVALID_REQUEST')
  const d1Budget = (response: Response, policyStatements: number, read = 1) => {
    assert.deepEqual(JSON.parse(response.headers.get('X-Fixture-D1-Calls')!), { read, write: 0 })
    assert.equal(response.headers.get('X-Fixture-Policy-Statements'), String(policyStatements))
  }
  const legacyHealth = await direct.fetch(origin + '/api/v1/health')
  assert.equal(legacyHealth.status, 200)

  const db = await mf.getD1Database('DB', 'auth')
  await initializeLocalRuntime({ env: { DB: db } })
  const teamPolicy = '/internal/v1/role-policies/team-management'
  const currentPolicy = await policyGet({}, teamPolicy)
  assert.equal(currentPolicy.status, 200)
  d1Budget(currentPolicy, 1)
  assert.equal(currentPolicy.headers.get('ETag'), '"v0"')
  const current = (await currentPolicy.json()).data
  assert.equal(current.scopeId, 'team-management')
  assert.equal(current.grants['team.owner.transfer'].OWNER, 'ALL')
  const unchanged = await policyGet({ 'If-None-Match': 'W/"v0"' }, teamPolicy)
  assert.equal(unchanged.status, 304)
  d1Budget(unchanged, 0, 0)
  assert.equal(await unchanged.text(), '')
  const at = Date.now() - 60_000
  const run = (sql: string, ...parameters: (string | number)[]) =>
    db
      .prepare(sql)
      .bind(...parameters)
      .run()
  await run(
    "UPDATE auth_environment SET kind='TEST',auth_origin=? WHERE id='unified-local'",
    origin,
  )
  await run('UPDATE auth_client SET allowed_origins=?', JSON.stringify([origin]))
  await run('UPDATE auth_client SET redirects=?', JSON.stringify([origin + '/account/callback']))
  await run(
    "INSERT INTO auth_user(id,display_name,status,avatar_data,created_at,updated_at) VALUES ('user-1','Fixture','ACTIVE',NULL,?,?)",
    at,
    at,
  )

  await run(
    "INSERT INTO auth_security_sequence(seq,kind,created_at) VALUES (1,'TRANSACTION',?)",
    at,
  )
  await run(
    "INSERT INTO auth_login_session(id,user_id,client_id,authenticated_at,last_active_at,absolute_expires_at,user_epoch,created_seq) VALUES ('session-1','user-1',?,?,?,?,0,1)",
    clientId,
    at,
    at,
    at + 7_776_000_000,
  )
  const digest = hash(accessToken)
  await run(
    "INSERT INTO auth_login_access_token VALUES (?,'session-1',0,0,?)",
    digest,
    at + 900_000,
  )
  await run(
    "INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at) VALUES ('team-1','Fixture',?,'ACTIVE','user-1',?,?)",
    at,
    at,
    at,
  )
  await run(
    "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES ('member-1','team-1','user-1','ADMIN','ACTIVE',?)",
    at,
  )

  const call = (
    path: string,
    body: unknown,
    authorization = 'Bearer ' + accessToken,
    overrides: Record<string, string> = {},
  ) =>
    mf.dispatchFetch(boundOrigin + path, {
      method: 'POST',
      headers: {
        [header]: shared,
        ...(authorization ? { Authorization: authorization } : {}),
        'Content-Type': 'application/json',
        ...overrides,
      },
      body: JSON.stringify(body),
    })
  async function expectData(response: Response, data: unknown) {
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.equal(response.headers.get('Set-Cookie'), null)
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null)
    assert.deepEqual(await response.json(), { data })
  }
  const self = { product: 'WORK', owner: { kind: 'USER' } }
  const team = { product: 'WORK', owner: { kind: 'TENANT', id: 'team-1' } }
  const applicationId = await db
    .prepare('SELECT application_id FROM auth_client WHERE client_id=?')
    .bind(clientId)
    .first('application_id')
  const consoleIdentity = {
    userId: 'user-1',
    clientId,
    clientType: 'WEB',
    applicationId,
    isConsole: true,
  }
  await expectData(await call(introspect, {}), consoleIdentity)
  await run(
    "INSERT INTO auth_role_permission_policy(scope_id,policy_version,grants_json,updated_at) VALUES ('molis-work',7,'{}',?)",
    at,
  )
  const cold = await call(verify, self)
  d1Budget(cold, 1)
  await expectData(cold, {
    ...self,
    ...consoleIdentity,
    owner: { kind: 'USER', id: 'user-1' },
    role: 'SELF',
    displayName: 'Fixture',
    rolePolicyVersion: 0,
  })
  for (const [scopeId, version] of [
    ['molis-work', 7],
    ['subscription-management', 0],
  ]) {
    const response = await call(verify, { ...team, scopeId })
    d1Budget(response, 0)
    assert.equal(response.status, 200)
    assert.equal((await response.json()).data.rolePolicyVersion, version)
  }
  await expectError(await call(verify, { ...self, scopeId: 'unknown' }), 400, 'INVALID_REQUEST')

  const ip = '192.0.2.52'
  await run(
    'INSERT INTO auth_rate_bucket(bucket_hash,hits,expires_at) VALUES (?,120,?)',
    hash('auth:sync-read-proof:' + ip),
    Date.now() + 60_000,
  )
  const proof = await call(issueProof, {}, undefined, { 'CF-Connecting-IP': ip })
  assert.equal(proof.status, 200)
  d1Budget(proof, 0)
  const { payload } = await jwtVerify((await proof.json()).data.proof, signing.publicKey, {
    issuer: origin,
    audience: applicationId,
    algorithms: ['EdDSA'],
    typ: 'molis-sync-read+jwt',
  })
  assert.equal(payload.sub, 'user-1')
  assert.equal(payload.token_sha256, digest)
  assert.equal(payload.scope, 'molis-sync:read')
  assert.equal(
    await db
      .prepare('SELECT hits FROM auth_rate_bucket WHERE bucket_hash=?')
      .bind(hash('auth:sync-read-proof:' + ip))
      .first('hits'),
    120,
  )
  await expectError(await call(issueProof, {}, ''), 401, 'INVALID_CREDENTIALS')
  await expectError(await call(issueProof, { userId: 'user-1' }), 400, 'INVALID_REQUEST')
  const subscription = await policyGet()
  d1Budget(subscription, 0, 0)
  assert.equal((await subscription.json()).data.grants['credit.ledger.read'].MEMBER, 'SELF')
  for (const role of ['ADMIN', 'MEMBER', 'OWNER']) {
    await run('UPDATE auth_tenant_membership SET role=?', role)
    const warm = await call(verify, team)
    d1Budget(warm, 0)
    await expectData(warm, {
      ...team,
      ...consoleIdentity,
      role,
      displayName: 'Fixture',
      rolePolicyVersion: 0,
      tenantStatus: 'ACTIVE',
    })
  }
  await expectError(await call(introspect, []), 400, 'INVALID_REQUEST')
  await expectError(await call(verify, { ...team, product: 'CLUB' }), 400, 'INVALID_REQUEST')
  await expectError(await call(verify, { ...team, role: 'OWNER' }), 400, 'INVALID_REQUEST')
  await expectError(
    await call(verify, { ...self, owner: { kind: 'USER', id: 'other-user' } }),
    403,
    'FORBIDDEN',
  )
  await expectError(
    await call(verify, { ...team, owner: { kind: 'TENANT', id: 'other-team' } }),
    404,
    'NOT_FOUND',
  )
  const disabledTeam = { ...team, allowDisabledTenant: true }
  const memberQuery = { tenantId: 'team-1', userIds: ['user-1', 'missing-user'] }
  const ownerMember = { userId: 'user-1', membershipId: 'member-1', role: 'OWNER' }
  await expectData(await call(members, memberQuery, ''), {
    tenantId: 'team-1',
    tenantStatus: 'ACTIVE',
    activeMembers: [ownerMember],
  })
  await run("UPDATE auth_tenant SET status='DISABLED'")
  await expectError(await call(verify, team), 403, 'TENANT_DISABLED')
  await expectError(
    await direct.fetch(origin + '/api/v1/tenants/team-1', {
      headers: { Authorization: 'Bearer ' + accessToken },
    }),
    403,
    'TENANT_DISABLED',
  )
  await expectData(await call(verify, disabledTeam), {
    ...team,
    ...consoleIdentity,
    role: 'OWNER',
    displayName: 'Fixture',
    rolePolicyVersion: 0,
    tenantStatus: 'DISABLED',
  })
  await expectData(
    await call(
      members,
      {
        ...memberQuery,
        userIds: ['user-1', ...Array.from({ length: 199 }, (_, index) => 'missing-' + index)],
      },
      '',
    ),
    { tenantId: 'team-1', tenantStatus: 'DISABLED', activeMembers: [ownerMember] },
  )
  await run("UPDATE auth_tenant_membership SET role='ADMIN'")
  const disabledAdmin = await call(verify, { ...disabledTeam, scopeId: 'molis-work' })
  assert.equal(disabledAdmin.status, 200)
  assert.equal((await disabledAdmin.json()).data.rolePolicyVersion, 7)
  await run("UPDATE auth_tenant_membership SET role='MEMBER'")
  await expectError(await call(verify, disabledTeam), 403, 'FORBIDDEN')
  await run("UPDATE auth_tenant_membership SET role='OWNER'")
  for (const status of ['LEFT', 'REMOVED']) {
    await run('UPDATE auth_tenant_membership SET status=?,ended_at=?', status, at + 1)
    await expectError(await call(verify, team), 404, 'NOT_FOUND')
    await expectError(await call(verify, disabledTeam), 404, 'NOT_FOUND')
    await expectData(await call(members, memberQuery, ''), {
      tenantId: 'team-1',
      tenantStatus: 'DISABLED',
      activeMembers: [],
    })
  }
  await expectError(
    await call(members, { ...memberQuery, tenantId: 'absent-team' }, ''),
    404,
    'NOT_FOUND',
  )
  await expectError(
    await call(members, { ...memberQuery, userIds: [] }, ''),
    400,
    'INVALID_REQUEST',
  )
  await expectError(await call(members, memberQuery, '', { [header]: secret() }), 404, 'NOT_FOUND')
  await run("UPDATE auth_tenant_membership SET status='ACTIVE',ended_at=NULL")
  await expectData(await call(introspect, {}), consoleIdentity)
  await run("UPDATE auth_tenant SET status='ACTIVE'")
  await expectData(await call(verify, team), {
    ...team,
    ...consoleIdentity,
    role: 'OWNER',
    displayName: 'Fixture',
    rolePolicyVersion: 0,
    tenantStatus: 'ACTIVE',
  })

  const legacyAudit = () =>
    direct.fetch(origin + '/api/v1/platform/audit-events', {
      headers: { Authorization: 'Bearer ' + accessToken },
    })
  await expectError(await call(audit, {}), 403, 'FORBIDDEN')
  await expectError(await legacyAudit(), 403, 'FORBIDDEN')
  await expectError(await call(audit, { permission: 'AUDIT_READ' }), 400, 'INVALID_REQUEST')
  await expectError(await call(audit, {}, ''), 401, 'UNAUTHENTICATED')
  await run(
    "INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at) VALUES ('user-1','AUDIT_READ','ACTIVE','user-1',?)",
    at,
  )
  await run(
    "INSERT INTO auth_management_audit(id,actor_user_id,client_id,operation,target_type,target_id,outcome,request_id,occurred_at) VALUES ('old-audit','user-1',?,'fixture.operation','PLAN','old-plan','SUCCESS','old-request',?)",
    clientId,
    at,
  )
  const allowed = await call(audit, {}, undefined, { 'X-Request-Id': 'billing-audit-fixture' })
  assert.equal(allowed.headers.get('X-Request-Id'), 'billing-audit-fixture')
  await expectData(allowed, { userId: 'user-1', permission: 'AUDIT_READ' })
  const legacy = await legacyAudit()
  assert.equal(legacy.status, 200)
  const legacyBody = await legacy.json()
  assert.deepEqual(
    legacyBody.data.items.map((item: { auditEventId: string; operation: string }) => [
      item.auditEventId,
      item.operation,
    ]),
    [['old-audit', 'fixture.operation']],
  )
  await run("UPDATE auth_platform_permission SET status='REVOKED',revoked_at=?", at + 1)
  await expectError(await call(audit, {}), 403, 'FORBIDDEN')
  await expectError(await legacyAudit(), 403, 'FORBIDDEN')
  await run("UPDATE auth_platform_permission SET status='ACTIVE',revoked_at=NULL")

  // An audit-only permission and team management do not grant billing administration.
  await expectError(await call(billing, {}), 403, 'FORBIDDEN')
  await run(
    "INSERT INTO auth_platform_permission(user_id,permission,status,granted_by,granted_at) VALUES ('user-1','PLATFORM_PERMISSION_WRITE','ACTIVE','user-1',?)",
    at,
  )
  const billingAllowed = await call(billing, {}, undefined, {
    'X-Request-Id': 'billing-admin-fixture',
  })
  assert.equal(billingAllowed.headers.get('X-Request-Id'), 'billing-admin-fixture')
  d1Budget(billingAllowed, 0)
  await expectData(billingAllowed, { userId: 'user-1', permission: 'PLATFORM_PERMISSION_WRITE' })
  await expectError(await call(billing, { userId: 'forged' }), 400, 'INVALID_REQUEST')
  await expectError(await call(billing, { sessionScope: 'ANY' }), 400, 'INVALID_REQUEST')
  await expectError(await call(billing + '?userId=forged', {}), 400, 'INVALID_REQUEST')
  await expectError(await call(billing, {}, ''), 401, 'UNAUTHENTICATED')
  await expectError(await call(billing, {}, 'Bearer ' + secret()), 401, 'SESSION_EXPIRED')
  await expectError(
    await call(billing, {}, undefined, { 'X-Fixture-Auth': 'missing-config' }),
    503,
    'AUTH_UNAVAILABLE',
  )
  await run(
    "UPDATE auth_platform_permission SET status='REVOKED',revoked_at=? WHERE permission='PLATFORM_PERMISSION_WRITE'",
    at + 1,
  )
  await expectError(await call(billing, {}), 403, 'FORBIDDEN')
  await run("DELETE FROM auth_platform_permission WHERE permission='PLATFORM_PERMISSION_WRITE'")

  await expectError(await call(introspect, {}, ''), 401, 'UNAUTHENTICATED')
  await expectError(await call(introspect, {}, 'Bearer ' + secret()), 401, 'SESSION_EXPIRED')
  await expectError(
    await call(introspect, {}, undefined, { 'X-Fixture-Auth': 'missing-config' }),
    503,
    'AUTH_UNAVAILABLE',
  )
  const any = { sessionScope: 'ANY' }
  await run("UPDATE auth_client SET status='DISABLED'")
  await expectError(await call(introspect, {}), 403, 'FORBIDDEN')
  await expectError(await call(introspect, any), 403, 'FORBIDDEN')
  await run("UPDATE auth_client SET status='ACTIVE'")
  await run("INSERT INTO auth_application(id,name) VALUES ('product-app','Product')")
  await run(
    "INSERT INTO auth_client(id,client_id,application_id,client_type,status,version,redirects,environment_id,allowed_origins,policy_version) SELECT 'other-client','other-client','product-app',client_type,status,version,redirects,environment_id,'[\"http://127.0.0.1:4173\"]',policy_version FROM auth_client WHERE client_id=?",
    clientId,
  )
  await run("UPDATE auth_login_session SET client_id='other-client'")
  await expectError(await call(introspect, {}), 403, 'FORBIDDEN')
  await expectError(await call(verify, team), 403, 'FORBIDDEN')
  await expectError(await call(audit, {}), 403, 'FORBIDDEN')
  await expectError(await call(audit, any), 400, 'INVALID_REQUEST')
  for (const clientType of ['MACOS', 'CLI', 'WEB']) {
    await run("UPDATE auth_client SET client_type=? WHERE client_id='other-client'", clientType)
    const identity = {
      userId: 'user-1',
      clientId: 'other-client',
      clientType,
      applicationId: 'product-app',
      isConsole: false,
    }
    await expectData(await call(introspect, any), identity)
    await expectData(await call(verify, { ...team, ...any }), {
      ...identity,
      ...team,
      role: 'OWNER',
      displayName: 'Fixture',
      rolePolicyVersion: 0,
      tenantStatus: 'ACTIVE',
    })
  }
  await run("UPDATE auth_application SET status='DISABLED' WHERE id='product-app'")
  await expectError(await call(introspect, any), 403, 'FORBIDDEN')
  await run("UPDATE auth_application SET status='ACTIVE' WHERE id='product-app'")
  await run("UPDATE auth_environment SET kind='LOCAL' WHERE id='unified-local'")
  await expectError(await call(introspect, any), 403, 'FORBIDDEN')
  await run("UPDATE auth_environment SET kind='TEST' WHERE id='unified-local'")
  await run('UPDATE auth_login_session SET client_id=?', clientId)
  await run('UPDATE auth_login_access_token SET expires_at=?', at)
  await expectError(await call(introspect, {}), 401, 'SESSION_EXPIRED')
  await run('UPDATE auth_login_access_token SET expires_at=?', at + 900_000)
  await run('UPDATE auth_login_session SET revoked_at=?', at + 1)
  await expectError(await call(issueProof, {}), 401, 'SESSION_EXPIRED')
  await expectError(await call(verify, team), 401, 'SESSION_EXPIRED')
  await expectError(await call(audit, {}), 401, 'SESSION_EXPIRED')
  await run('UPDATE auth_login_session SET revoked_at=NULL,session_revision=1')
  await expectError(await call(introspect, {}), 401, 'SESSION_EXPIRED')
  await run('UPDATE auth_login_session SET session_revision=0')
  await run('UPDATE auth_user SET session_epoch=1')
  await expectError(await call(verify, self), 401, 'SESSION_EXPIRED')
  await run('UPDATE auth_user SET session_epoch=0')
  await run("UPDATE auth_user SET status='DISABLED'")
  await expectError(await call(introspect, {}), 401, 'SESSION_EXPIRED')
  await run("UPDATE auth_user SET status='ACTIVE'")
  const idleSince = at - 2_592_000_000
  await run(
    'UPDATE auth_login_session SET authenticated_at=?,last_active_at=?,absolute_expires_at=?',
    idleSince,
    idleSince,
    idleSince + 7_776_000_000,
  )
  await expectError(await call(verify, team), 401, 'SESSION_EXPIRED')
  assert.equal(
    (await db.prepare('SELECT last_active_at FROM auth_login_session').first()).last_active_at,
    idleSince,
  )
  await run(
    'UPDATE auth_login_session SET authenticated_at=?,last_active_at=?,absolute_expires_at=?',
    at,
    at,
    at + 7_776_000_000,
  )

  // Use the separate dev entrypoint with a registration that matches its loopback config.
  await run("UPDATE auth_environment SET kind='LOCAL',auth_origin=?", authOrigin)
  await run('UPDATE auth_client SET allowed_origins=?', JSON.stringify([authOrigin]))
  await expectError(await call(verify, team), 403, 'FORBIDDEN')
  await expectData(
    await local.fetch(authOrigin + verify, {
      method: 'POST',
      headers: {
        [header]: shared,
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(team),
    }),
    {
      ...team,
      ...consoleIdentity,
      role: 'OWNER',
      tenantStatus: 'ACTIVE',
      displayName: 'Fixture',
      rolePolicyVersion: 0,
    },
  )
  await expectData(
    await local.fetch(authOrigin + audit, {
      method: 'POST',
      headers: {
        [header]: shared,
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
      },
      body: '{}',
    }),
    { userId: 'user-1', permission: 'AUDIT_READ' },
  )
  assert.equal(
    (await db.prepare('SELECT last_active_at FROM auth_login_session').first()).last_active_at,
    at,
  )
  assert.equal(
    (await db.prepare('SELECT COUNT(*) count FROM auth_login_activity').first()).count,
    0,
  )
})

test('Billing outbound uses test/prod service bindings and only dev may use the loopback', async (t) => {
  const path = '/api/v1/orders'
  const input = { service: 'BILLING', method: 'GET', path, accessToken }
  const network = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: {} }))
  const bound = t.mock.fn(async (request: Request) => {
    assert.equal(request.url, 'https://billing.internal/api/v1/orders?product=WORK')
    assert.equal(request.redirect, 'manual')
    assert.equal(request.headers.get(header), shared)
    assert.equal(request.headers.get('Authorization'), 'Bearer ' + accessToken)
    assert.equal(request.headers.get('Cookie'), null)
    assert.equal(request.headers.get('Origin'), null)
    assert.equal(request.headers.get('X-CSRF-Token'), null)
    assert.equal(request.headers.get('Idempotency-Key'), 'fixture-order')
    assert.equal(request.headers.get('X-Request-Id'), 'fixture-request')
    assert.deepEqual(await request.json(), { planId: 'work-personal-test' })
    return Response.json(
      { data: { orderId: 'fixture-order' } },
      { status: 201, headers: { 'Set-Cookie': 'other=1', 'Access-Control-Allow-Origin': '*' } },
    )
  })
  for (const env of ['test', 'prod']) {
    const vars = {
      MOLIS_ENVIRONMENT: env,
      MOLIS_LOCAL_GENERATION: 'fixture',
      AUTH_ORIGIN: authOrigin,
      MOLIS_INTERNAL_SECRET: shared,
    }
    await expectError(await upstreamFetch(vars, input), 503, 'UPSTREAM_UNAVAILABLE')
    await expectError(
      await upstreamFetch({ ...vars, MOLIS_INTERNAL_SECRET: '', BILLING: { fetch: bound } }, input),
      503,
      'UPSTREAM_UNAVAILABLE',
    )
    const response = await upstreamFetch(
      { ...vars, BILLING: { fetch: bound } },
      {
        service: 'BILLING',
        method: 'POST',
        path,
        query: 'product=WORK',
        body: '{"planId":"work-personal-test"}',
        contentType: 'application/json',
        idempotencyKey: 'fixture-order',
        requestId: 'fixture-request',
        accessToken,
      },
    )
    assert.equal(response.status, 201)
    assert.equal(response.headers.get('Set-Cookie'), null)
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(await response.json(), { data: { orderId: 'fixture-order' } })
  }
  assert.equal(bound.mock.callCount(), 2)
  assert.equal(network.mock.callCount(), 0)
  const dev = { MOLIS_ENVIRONMENT: 'dev', AUTH_ORIGIN: authOrigin, MOLIS_INTERNAL_SECRET: shared }
  await expectError(await upstreamFetch(dev, input), 503, 'UPSTREAM_UNAVAILABLE')
  assert.equal(
    (await upstreamFetch({ ...dev, MOLIS_LOCAL_GENERATION: 'fixture' }, input)).status,
    200,
  )
  const devRequest = network.mock.calls[0].arguments[0] as Request
  assert.equal(devRequest.url, 'http://127.0.0.1:8788/api/v1/orders')
  assert.equal(devRequest.headers.get(header), shared)
  assert.equal(devRequest.headers.get('Authorization'), 'Bearer ' + accessToken)
  assert.equal(devRequest.redirect, 'manual')
  await expectError(
    await upstreamFetch(
      { ...dev, MOLIS_LOCAL_GENERATION: 'fixture' },
      { ...input, accessToken: '' },
    ),
    401,
    'UNAUTHENTICATED',
  )
  assert.equal(network.mock.callCount(), 1)
})

test('Billing outbound refuses unexpected paths, redirects and upstream transport failures', async () => {
  const goodInput = {
    service: 'BILLING',
    method: 'GET',
    path: '/api/v1/credits/balance',
    accessToken,
  }
  const outbound = {
    MOLIS_ENVIRONMENT: 'prod',
    MOLIS_INTERNAL_SECRET: shared,
    BILLING: {
      fetch() {
        return Response.redirect('https://elsewhere.invalid/')
      },
    },
  }
  for (const path of [
    'https://elsewhere.invalid/api/v1/orders',
    '//elsewhere.invalid/api/v1/orders',
    '/api/v1/orders/..',
    '/api/v1/orders/%2Ffoo',
    '/api/v1/orders/%2e%2e',
    '/api/v1/orders//one',
    '/api/v1/orders/one\n',
    '/api/v1/orders/one\\two',
    '/internal/v1/credits/holds',
    '/internal/v1/audit-events',
  ]) {
    await expectError(await upstreamFetch(outbound, { ...goodInput, path }), 400, 'INVALID_REQUEST')
  }
  for (const input of [
    { ...goodInput, service: 'UNKNOWN' },
    { ...goodInput, method: 'OPTIONS' },
    { ...goodInput, body: '{}', contentType: 'application/json' },
  ]) {
    await expectError(await upstreamFetch(outbound, input), 400, 'INVALID_REQUEST')
  }
  await expectError(await upstreamFetch(outbound, goodInput), 503, 'UPSTREAM_UNAVAILABLE')
  outbound.BILLING.fetch = () => new Response('Not JSON')
  await expectError(await upstreamFetch(outbound, goodInput), 503, 'UPSTREAM_UNAVAILABLE')
  outbound.BILLING.fetch = () => {
    throw Error(shared)
  }
  await expectError(await upstreamFetch(outbound, goodInput), 503, 'UPSTREAM_UNAVAILABLE')
})

test('Billing admin transport permits only the ten explicit routes and their parameters', async (t) => {
  const bound = t.mock.fn(async (request: Request) => {
    assert.equal(request.headers.get(header), shared)
    assert.equal(request.headers.get('Authorization'), 'Bearer ' + accessToken)
    return Response.json({ data: { path: new URL(request.url).pathname, method: request.method } })
  })
  const env = {
    MOLIS_ENVIRONMENT: 'prod',
    MOLIS_INTERNAL_SECRET: shared,
    BILLING: { fetch: bound },
  }
  const base = { service: 'BILLING', accessToken, method: 'GET' }
  const prefix = '/internal/v1/admin'
  for (const [method, suffix, query] of [
    ['GET', '/overview', 'month=2026-12'],
    ['PUT', '/statements/2026-12', undefined],
    ['GET', '/pricing', undefined],
    ['GET', '/orders', 'month=2026-12&limit=20&status=PAID&cursor=next%3A1'],
    ['GET', '/orders/order.1', undefined],
    ['POST', '/orders/order.1/refund', undefined],
    ['GET', '/calls', 'ownerKind=USER&ownerId=user-1&model=molis%2Fdeepseek-flash'],
    ['GET', '/calls/attempt-1', undefined],
    ['GET', '/abuse', 'status=LIMITED'],
    ['POST', '/abuse/risk-1/release', undefined],
  ]) {
    const path = prefix + suffix
    const response = await upstreamFetch(env, {
      ...base,
      path,
      method,
      query,
      ...(method === 'GET' ? {} : { idempotencyKey: 'admin-write.1234' }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { data: { path, method } })
  }
  const count = bound.mock.callCount()
  for (const input of [
    { path: prefix + '/overview' },
    { path: prefix + '/overview', query: 'month=2026-13' },
    { path: prefix + '/overview', query: 'month=2026-12&month=2026-11' },
    { path: prefix + '/overview', query: 'month=2026-12&actorUserId=forged' },
    { path: prefix + '/orders', query: 'limit=101' },
    { path: prefix + '/orders', query: 'status=UNKNOWN' },
    { path: prefix + '/pricing', query: 'token=forged' },
    { path: prefix + '/orders/a/refund', method: 'POST' },
    { path: prefix + '/orders/a/refund', method: 'GET' },
    { path: prefix + '/orders/a/refund', method: 'PUT', idempotencyKey: 'retry' },
    { path: prefix + '/orders/a%2Fb' },
    { path: prefix + '/orders/..' },
    { path: prefix + '/orders/a\n' },
    { path: prefix + '/orders//a' },
    { path: prefix + '/orders/a/' },
    { path: prefix + '/unknown' },
    { path: prefix + '/../credits/holds' },
    { path: '/internal/v1/credits/holds', method: 'POST' },
  ]) {
    await expectError(await upstreamFetch(env, { ...base, ...input }), 400, 'INVALID_REQUEST')
  }
  assert.equal(bound.mock.callCount(), count)
})
