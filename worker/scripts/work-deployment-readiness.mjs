// Read-only companion to deployment-readiness. The caller supplies the same
// synchronous D1 JSON reader as verifyDeploymentDatabase, bound to one database.
import { fileURLToPath } from 'node:url'
import targets from '../../config/platform-targets.json' with { type: 'json' }
import { verifyDeploymentDatabase } from './deployment-readiness.mjs'

const migrations = fileURLToPath(new URL('../migrations/', import.meta.url))

// Work config/{test,prod}.properties and scripts/account-environments.mjs.
// Source and installed test builds have different callback registrations.
const profiles = {
  test: {
    environmentId: 'unified-staging',
    kind: 'TEST',
    application: 'molis-work-staging-app',
    clients: [
      ['molis-work-test', 4207],
      ['molis-work-test-desktop', 4173],
    ],
  },
  prod: {
    environmentId: 'auth-production',
    kind: 'PRODUCTION',
    application: 'molis-work-production-app',
    clients: [['molis-work-production', 4173]],
  },
}

const structure = [
  'SELECT id,status,session_epoch,revoked_before_seq FROM auth_user LIMIT 0',
  'SELECT token_hash,login_session_id,session_revision,user_epoch,expires_at FROM auth_login_access_token LIMIT 0',
  'SELECT id,user_id,client_id,last_active_at,absolute_expires_at,revoked_at,created_seq FROM auth_login_session LIMIT 0',
  'SELECT id,status,version FROM auth_tenant LIMIT 0',
  "SELECT id,user_id,tenant_id,role,status,version,joined_at,ended_at FROM auth_tenant_membership INDEXED BY uk_tenant_current_member WHERE status='ACTIVE' LIMIT 0",
  "SELECT tenant_id FROM auth_tenant_membership INDEXED BY uk_tenant_current_owner WHERE status='ACTIVE' AND role='OWNER' LIMIT 0",
  'SELECT user_id,permission,status,version FROM auth_platform_permission LIMIT 0',
  'SELECT actor_user_id,client_id,operation,target,idempotency_key_hash,request_hash,response_json,expires_at FROM auth_management_result LIMIT 0',
  'SELECT actor_user_id,client_id,operation,target_type,target_id,tenant_id,request_id,outcome,occurred_at FROM auth_management_audit LIMIT 0',
  'SELECT source_session,source_revision,source_client,redirect_uri,expires_at,consumed_at FROM auth_management_handoff LIMIT 0',
  'SELECT version,policy_version FROM auth_client LIMIT 0',
]

export function workDeploymentSql(name) {
  if (name !== 'test' && name !== 'prod') throw new Error('Expected test or prod')
  const profile = profiles[name]
  const registered = profile.clients.map(([client, port]) => {
    const origin = 'http://127.0.0.1:' + port
    return `SELECT EXISTS (
      SELECT 1 FROM auth_client c JOIN auth_application a ON a.id=c.application_id
      JOIN auth_environment e ON e.id=c.environment_id
      WHERE e.id='${profile.environmentId}' AND e.kind='${profile.kind}'
      AND e.auth_origin='${targets[name].authOrigin}' AND e.status='ACTIVE'
      AND e.delivery_mode='LIVE' AND e.provider_mode='LIVE'
      AND a.id='${profile.application}' AND a.status='ACTIVE'
      AND c.status='ACTIVE' AND c.client_id='${client}' AND c.client_type='MACOS'
      AND json_type(c.allowed_origins)='array' AND json_type(c.redirects)='array'
      AND EXISTS (SELECT 1 FROM json_each(c.allowed_origins) WHERE value='${origin}')
      AND EXISTS (SELECT 1 FROM json_each(c.redirects) WHERE value='${origin}/account/callback')
    ) AS ready`
  })
  return [...registered, ...structure].join(';\n') + ';'
}

export function verifyWorkDeploymentDatabase(execute, vars) {
  const name = vars.MOLIS_ENVIRONMENT
  const sql = workDeploymentSql(name)
  const profile = profiles[name]
  const account = JSON.parse(vars.UNIFIED_ACCOUNT_CONFIG)
  if (
    account.environmentId !== profile.environmentId ||
    account.kind !== profile.kind ||
    account.authOrigin !== targets[name].authOrigin ||
    vars.AUTH_ORIGIN !== account.authOrigin ||
    account.providerMode !== 'LIVE' ||
    account.deliveryMode !== 'LIVE'
  ) {
    throw new Error('Auth and Work environment mismatch')
  }
  verifyDeploymentDatabase(execute, vars, migrations)
  const failure = new Error('Work registration or Auth schema probes failed')
  let rows
  try {
    rows = JSON.parse(execute(sql))
  } catch {
    throw failure
  }
  if (
    !Array.isArray(rows) ||
    rows.length !== profile.clients.length + structure.length ||
    rows.some((row) => row?.success !== true || !Array.isArray(row.results))
  )
    throw failure
  for (const [index, [client]] of profile.clients.entries()) {
    const result = rows[index].results
    if (result.length !== 1 || result[0]?.ready !== 1)
      throw new Error('Unverified Work client: ' + client)
  }
  if (rows.slice(profile.clients.length).some((row) => row.results.length !== 0)) throw failure
}
