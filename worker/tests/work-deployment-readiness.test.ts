import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import {
  verifyWorkDeploymentDatabase,
  workDeploymentSql,
} from '../scripts/work-deployment-readiness.mjs'

function fixture(t: TestContext, name: 'test' | 'prod' = 'test') {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const directory = new URL('../migrations/', import.meta.url)
  db.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)')
  for (const file of readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort()) {
    db.exec(readFileSync(new URL(file, directory), 'utf8'))
    db.prepare('INSERT INTO d1_migrations VALUES (?)').run(file)
  }
  const staging = name === 'test'
  const environmentId = staging ? 'unified-staging' : 'auth-production'
  const kind = staging ? 'TEST' : 'PRODUCTION'
  const authOrigin = staging ? 'https://auth.test.molis.ai' : 'https://auth.molis.ai'
  const application = staging ? 'molis-work-staging-app' : 'molis-work-production-app'
  const vars = {
    MOLIS_ENVIRONMENT: name,
    AUTH_ORIGIN: authOrigin,
    AUTH_WEB_CLIENT_ID: 'console',
    UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
      environmentId,
      kind,
      authOrigin,
      providerMode: 'LIVE',
      deliveryMode: 'LIVE',
    }),
  }
  db.prepare(
    "INSERT INTO auth_environment(id,kind,auth_origin,delivery_mode,provider_mode,created_at,updated_at) VALUES (?,?,?,'LIVE','LIVE',0,0)",
  ).run(environmentId, kind, authOrigin)
  db.prepare("INSERT INTO auth_application(id,name) VALUES (?,'Work'), ('browser','Auth')").run(
    application,
  )
  function client(id: string, origin: string, app = application, type = 'MACOS') {
    db.prepare(
      'INSERT INTO auth_client(id,client_id,application_id,client_type,redirects,environment_id,allowed_origins) VALUES (?,?,?,?,?,?,?)',
    ).run(
      id,
      id,
      app,
      type,
      JSON.stringify([origin + '/account/callback']),
      environmentId,
      JSON.stringify([origin]),
    )
  }
  client('console', authOrigin, 'browser', 'WEB')
  if (staging) client('molis-work-test', 'http://127.0.0.1:4207')
  client(staging ? 'molis-work-test-desktop' : 'molis-work-production', 'http://127.0.0.1:4173')
  function execute(sql: string) {
    db.exec('PRAGMA query_only=ON')
    try {
      return JSON.stringify(
        sql
          .split(';')
          .filter((statement) => statement.trim())
          .map((statement) => ({ success: true, results: db.prepare(statement).all() })),
      )
    } finally {
      db.exec('PRAGMA query_only=OFF')
    }
  }
  return { db, vars, execute, check: () => verifyWorkDeploymentDatabase(execute, vars) }
}

for (const env of ['test', 'prod'] as const)
  test('read-only Auth and Work registration checks for ' + env, (t) => {
    const { db, check } = fixture(t, env)
    check()
    db.exec("DELETE FROM d1_migrations WHERE name LIKE '0005%'")
    assert.throws(check, /Unapplied Auth D1 migrations/)
  })

test('console registration remains a prerequisite', (t) => {
  const { db, check } = fixture(t)
  db.exec("UPDATE auth_client SET status='DISABLED' WHERE client_id='console'")
  assert.throws(check, /browser client/)
})

for (const mutation of [
  "UPDATE auth_client SET client_type='WEB'",
  "UPDATE auth_client SET allowed_origins='[]'",
  'UPDATE auth_client SET redirects=\'["http://127.0.0.1:4207/account/callback"]\'',
  "UPDATE auth_client SET application_id='browser'",
  "UPDATE auth_client SET status='DISABLED'",
  'DELETE FROM auth_client',
])
  test('rejects incorrect installed Work registration: ' + mutation, (t) => {
    const { db, check } = fixture(t)
    db.exec(mutation + " WHERE client_id='molis-work-test-desktop'")
    assert.throws(check, /molis-work-test-desktop/)
  })

test('the source client cannot be omitted from test', (t) => {
  const { db, check } = fixture(t)
  db.exec("DELETE FROM auth_client WHERE client_id='molis-work-test'")
  assert.throws(check, /molis-work-test$/)
})

test('rejects cross-environment reads and truncated responses', (t) => {
  const { vars, execute } = fixture(t)
  assert.throws(() => workDeploymentSql('dev'))
  assert.throws(
    () => verifyWorkDeploymentDatabase(execute, { ...vars, MOLIS_ENVIRONMENT: 'prod' }),
    /environment mismatch/,
  )
  assert.throws(
    () =>
      verifyWorkDeploymentDatabase(
        (sql) => (sql === workDeploymentSql('test') ? '[]' : execute(sql)),
        vars,
      ),
    /schema probes/,
  )
})

for (const ddl of [
  'DROP INDEX uk_tenant_current_owner',
  'ALTER TABLE auth_management_result RENAME COLUMN request_hash TO missing_hash',
])
  test('rejects incomplete structures: ' + ddl, (t) => {
    const { db, check } = fixture(t)
    db.exec(ddl)
    assert.throws(check, /schema probes/)
  })
