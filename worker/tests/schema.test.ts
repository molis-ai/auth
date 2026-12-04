import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { verifyDeploymentDatabase } from '../scripts/deployment-readiness.mjs'

const migrationDirectory = new URL('../migrations/', import.meta.url)
const migrations = [
  '0001_auth_baseline.sql',
  '0002_auth_security_sequence_indexes.sql',
  '0003_auth_role_permission_policies.sql',
  '0004_platform_query_indexes.sql',
  '0005_refresh_cleanup_indexes.sql',
]

function database() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON')
  for (const migration of migrations)
    db.exec(readFileSync(new URL(migration, migrationDirectory), 'utf8'))
  return db
}

test('fresh Auth migrations create the expected indexes and drop unused storage', () => {
  assert.deepEqual(readdirSync(migrationDirectory).sort(), migrations)
  const db = database()
  try {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.deepEqual(
      db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'billing_*'").all(),
      [],
    )
    const indexes = {
      ix_login_session_created_sequence: ['created_seq'],
      ix_user_revoked_sequence: ['revoked_before_seq'],
      ix_ownership_transfer_from: ['from_membership_id', 'id'],
      ix_ownership_transfer_to: ['to_membership_id', 'id'],
      ix_tenant_membership_tenant_status_id: ['tenant_id', 'status', 'id'],
      ix_client_application_id: ['application_id', 'id'],
      ix_user_email_user_id_email: ['user_id', 'id', 'canonical_email'],
      ix_management_audit_mgmt_time: ['occurred_at', 'id'],
      ix_management_audit_mgmt_outcome_time: ['outcome', 'occurred_at', 'id'],
      ix_management_audit_mgmt_tenant_outcome_time: ['tenant_id', 'outcome', 'occurred_at', 'id'],
      ix_management_audit_mgmt_target_type_time: ['target_type', 'occurred_at', 'id'],
      ix_management_audit_time: ['occurred_at', 'id'],
      ix_managed_tenant_time: ['managed_at', 'id'],
      ix_user_email_verified_order: ['user_id', 'created_at', 'id'],
      ix_managed_tenant_status_time: ['status', 'managed_at', 'id'],
      ix_management_audit_outcome_time: ['outcome', 'occurred_at', 'id'],
      ix_management_audit_operation_time: ['operation', 'occurred_at', 'id'],
      ix_platform_permission_status_user: ['permission', 'status', 'user_id'],
      ix_management_audit_target_time: ['target_id', 'occurred_at', 'id'],
      ix_user_status_id: ['status', 'id'],
      ix_tenant_membership_tenant_user_version: ['tenant_id', 'user_id', 'version'],
      ix_tenant_invitation_tenant_id: ['tenant_id', 'id'],
    }
    for (const [index, columns] of Object.entries(indexes)) {
      assert.deepEqual(
        db
          .prepare(`PRAGMA index_info(${index})`)
          .all()
          .map((row) => row.name),
        columns,
      )
    }
    assert.deepEqual(db.prepare('PRAGMA index_info(ix_management_audit_tenant_id)').all(), [])
    for (const [table, column] of [
      ['auth_verification_challenge', 'next_send_at'],
      ['auth_management_result', 'response_status'],
      ['auth_logout_receipt', 'revoked_seq'],
      ['auth_login_activity', 'received_at'],
    ]) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all()
      assert.ok(columns.length > 0)
      assert.ok(columns.every((entry) => entry.name !== column))
    }
  } finally {
    db.close()
  }
})

test('AUTH-C-02 current tenant schema enforces ownership, membership, foreign keys and rollback', () => {
  const db = database()
  try {
    db.exec(
      "INSERT INTO auth_user(id,display_name,status,avatar_data,created_at,updated_at) VALUES ('u','User','ACTIVE',NULL,0,0),('v','Other','ACTIVE',NULL,0,0)",
    )
    db.exec(
      "INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at) VALUES ('s','Team',0,'ACTIVE','u',0,0)",
    )
    const member = (id: string, user: string) =>
      db
        .prepare(
          "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES (?,'s',?,'OWNER','ACTIVE',0)",
        )
        .run(id, user)
    member('owner', 'u')
    assert.throws(() => member('second-owner', 'v'), /UNIQUE constraint/)
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at) VALUES ('missing','s','missing','MEMBER','ACTIVE',0)",
        ),
      /FOREIGN KEY constraint/,
    )
    db.exec("INSERT INTO auth_user_email VALUES ('e','u','test@example.com',NULL,0)")
    assert.throws(() =>
      db.exec("INSERT INTO auth_user_email VALUES ('f','v','test@example.com',NULL,0)"),
    )
    db.exec('BEGIN')
    try {
      db.exec(
        "INSERT INTO auth_user(id,display_name,status,avatar_data,created_at,updated_at) VALUES ('rollback','Temporary','ACTIVE',NULL,0,0)",
      )
      db.exec("INSERT INTO auth_user_email VALUES ('g','rollback','test@example.com',NULL,0)")
      assert.fail('Expected duplicate email')
    } catch {
      db.exec('ROLLBACK')
    }
    assert.equal(db.prepare("SELECT count(*) AS n FROM auth_user WHERE id='rollback'").get()!.n, 0)
  } finally {
    db.close()
  }
})

test('AUTH-C-02 a fresh database has no retired V1 token, member, invitation or service storage', () => {
  const db = database()
  try {
    for (const table of [
      'auth_audit_event',
      'auth_authentication',
      'auth_transaction',
      'auth_code',
      'auth_grant',
      'auth_access_token',
      'auth_refresh_token',
      'auth_membership',
      'auth_invitation',
      'auth_service',
      'auth_service_token',
    ])
      assert.throws(() => db.prepare(`SELECT 1 FROM ${table}`), /no such table/, table)
    const columns = db
      .prepare('PRAGMA table_info(auth_application)')
      .all()
      .map((r) => r.name)
    assert.ok(!columns.includes('actions') && !columns.includes('grants'))
    for (const table of [
      'auth_login_session',
      'auth_login_access_token',
      'auth_login_refresh_token',
      'auth_product_transaction',
      'auth_identity_proof',
      'auth_tenant_membership',
      'auth_one_use',
      'auth_web_session',
    ])
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n, 0, table)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
  }
})

test('security sequence insertion checks user and session foreign keys by index', () => {
  const db = database()
  try {
    const sql =
      "INSERT INTO auth_security_sequence(kind,created_at) SELECT 'REVOCATION',? WHERE EXISTS(SELECT 1 FROM auth_user WHERE id=?)"
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(1, 'fixture')
      .map((row) => row.detail)
      .join('\n')
    assert.doesNotMatch(plan, /SCAN (auth_login_session|auth_user)\b/u)
    assert.match(plan, /ix_login_session_created_sequence/u)
    assert.match(plan, /ix_user_revoked_sequence/u)
  } finally {
    db.close()
  }
})

test('deployment preflight requires every migration record and the deployed schema probes', () => {
  const db = database()
  const vars = {
    AUTH_WEB_CLIENT_ID: 'deploy-web',
    UNIFIED_ACCOUNT_CONFIG: JSON.stringify({
      environmentId: 'deploy-environment',
      authOrigin: 'https://auth.example.test',
      kind: 'TEST',
    }),
  }
  const execute = (sql: string) =>
    JSON.stringify(
      sql
        .split(';')
        .filter((s) => s.trim())
        .map((statement) => ({
          success: true,
          results: db.prepare(statement).all(),
        })),
    )
  try {
    db.exec(`
      CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
      INSERT INTO auth_environment(id,kind,auth_origin,delivery_mode,provider_mode,created_at,updated_at)
        VALUES ('deploy-environment','TEST','https://auth.example.test','LIVE','LIVE',0,0);
      INSERT INTO auth_application(id,name) VALUES ('deploy-app','Auth');
      INSERT INTO auth_client(id,client_id,application_id,client_type,redirects,environment_id,allowed_origins)
        VALUES ('deploy-web','deploy-web','deploy-app','WEB','["https://auth.example.test/account/callback"]',
          'deploy-environment','["https://auth.example.test"]');
    `)
    const files = readdirSync(migrationDirectory).filter((name) => name.endsWith('.sql'))
    const apply = db.prepare('INSERT INTO d1_migrations(name) VALUES (?)')
    for (const file of files) apply.run(file)
    const verify = () => verifyDeploymentDatabase(execute, vars, migrationDirectory)
    for (const file of files) {
      db.prepare('DELETE FROM d1_migrations WHERE name=?').run(file)
      assert.throws(verify, { message: 'Unapplied Auth D1 migrations: ' + file })
      apply.run(file)
    }
    assert.doesNotThrow(verify)
    db.exec("UPDATE auth_client SET status='DISABLED' WHERE client_id='deploy-web'")
    assert.throws(verify, /registration is not ready/)
    db.exec("UPDATE auth_client SET status='ACTIVE' WHERE client_id='deploy-web'")
    assert.doesNotThrow(verify)
    db.exec('SAVEPOINT absent_role_policy')
    db.exec('DROP TABLE auth_role_permission_policy')
    assert.throws(verify, /schema or browser client registration is not ready/)
    db.exec('ROLLBACK TO absent_role_policy')
    db.exec('RELEASE absent_role_policy')
    assert.doesNotThrow(verify)
    db.exec('DROP INDEX ix_logout_receipt_proof_expiry')
    assert.throws(verify, /schema or browser client registration is not ready/)
  } finally {
    db.close()
  }
})

test('role policy point reads and the three-scope listing use the primary key', () => {
  const db = database()
  try {
    for (const [sql, args] of [
      [
        'SELECT scope_id,schema_version,policy_version,grants_json,updated_by,updated_at FROM auth_role_permission_policy WHERE scope_id=?',
        ['team-management'],
      ],
      [
        'SELECT scope_id,schema_version,policy_version,grants_json FROM auth_role_permission_policy WHERE scope_id IN (?,?,?)',
        ['team-management', 'subscription-management', 'molis-work'],
      ],
      [
        'SELECT p.*,u.display_name updated_by_name FROM auth_role_permission_policy p LEFT JOIN auth_user u ON u.id=p.updated_by WHERE p.scope_id IN (?,?,?)',
        ['team-management', 'subscription-management', 'molis-work'],
      ],
    ] as const) {
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args)
      assert.ok(
        plan.some((step) => /SEARCH .*USING PRIMARY KEY/.test(String(step.detail))),
        JSON.stringify(plan),
      )
      assert.ok(
        plan.every((step) => !/SCAN/.test(String(step.detail))),
        JSON.stringify(plan),
      )
    }
  } finally {
    db.close()
  }
})

test('high-volume Auth list and cleanup plans use existing indexes', () => {
  const db = database()
  function query(file: string, anchor: string) {
    const source = readFileSync(new URL('../rust/src/' + file, import.meta.url), 'utf8')
    const start = source.indexOf('"' + anchor)
    assert.notEqual(start, -1, anchor)
    const end = source.indexOf('"', start + 1)
    assert.ok(end > start, anchor)
    return source.slice(start + 1, end)
  }
  try {
    db.exec(`
      CREATE TEMP TABLE fixture_numbers(n INTEGER PRIMARY KEY);
      INSERT INTO fixture_numbers WITH RECURSIVE nums(n) AS
        (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<2000) SELECT n FROM nums;
      INSERT INTO auth_user(id,display_name,status,created_at,updated_at)
        SELECT 'u'||n,'User '||n,'ACTIVE',0,0 FROM fixture_numbers WHERE n<=500;
      INSERT INTO auth_user_email(id,user_id,canonical_email,created_at,verified_at)
        SELECT 'e'||n,'u'||((n-1)%500+1),'user-'||n||'@example.test',n,n FROM fixture_numbers;
      INSERT INTO auth_tenant(id,name,created_at,status,managed_by,managed_at,updated_at)
        SELECT 't'||n,'Team '||n,0,'ACTIVE','u'||n,n,0 FROM fixture_numbers WHERE n<=50;
      INSERT INTO auth_tenant_membership(id,tenant_id,user_id,role,status,joined_at)
        SELECT 'm'||n,'t'||((n-1)%50+1),'u'||n,CASE WHEN n<=50 THEN 'OWNER' ELSE 'MEMBER' END,'ACTIVE',0
        FROM fixture_numbers WHERE n<=500;
      INSERT INTO auth_environment(id,kind,auth_origin,delivery_mode,provider_mode,created_at,updated_at)
        SELECT 'dev'||n,'TEST','https://dev'||n||'.example.test','MOCK','MOCK',0,0 FROM fixture_numbers WHERE n<=50;
      INSERT INTO auth_application(id,name)
        SELECT 'app'||n,'App '||n FROM fixture_numbers WHERE n<=50;
      INSERT INTO auth_client(id,client_id,application_id,client_type,environment_id,allowed_origins,redirects)
        SELECT 'c'||n,'c'||n,'app'||n,'WEB','dev'||n,'[]','[]' FROM fixture_numbers WHERE n<=50;
      INSERT INTO auth_security_sequence(seq,kind,created_at) VALUES (1,'LOGIN',0);
      INSERT INTO auth_login_session(id,user_id,client_id,authenticated_at,last_active_at,absolute_expires_at,user_epoch,created_seq)
        SELECT 's'||n,'u'||n,'c'||((n-1)%50+1),0,0,7776000000,0,1 FROM fixture_numbers WHERE n<=500;
      INSERT INTO auth_login_access_token(token_hash,login_session_id,session_revision,user_epoch,expires_at)
        SELECT 'a'||n,'s'||n,0,0,100 FROM fixture_numbers WHERE n<=500;
      INSERT INTO auth_management_audit(id,actor_user_id,client_id,tenant_id,operation,target_type,target_id,outcome,request_id,occurred_at)
        SELECT 'audit'||n,'u1','c1','t1','fixture','TENANT','t1','SUCCESS','request',n FROM fixture_numbers;
      ANALYZE;
    `)
    const subjects = JSON.stringify(Array.from({ length: 200 }, (_, index) => 'u' + (index + 1)))
    const plans: [string, string, (string | number)[], RegExp, RegExp][] = [
      ...[
        '',
        ' WHERE u.id=?',
        ' WHERE (instr(lower(u.display_name),lower(?))>0 OR instr(lower(u.id),lower(?))>0 OR EXISTS(SELECT 1 FROM auth_user_email e WHERE e.user_id=u.id AND instr(lower(e.canonical_email),lower(?))>0))',
      ].map((where, index): [string, string, string[], RegExp, RegExp] => [
        ['user.list', 'user.get', 'user.list?q'][index],
        query('platform/users.rs', 'SELECT u.id,u.display_name,u.status,') +
          where +
          ' ORDER BY id LIMIT 10',
        index === 0 ? [] : index === 1 ? ['u4'] : ['user', 'user', 'user'],
        /ix_user_email_user_id_email/,
        /USE TEMP B-TREE FOR ORDER BY/,
      ]),
      ...[
        ['default', '', '', 'ix_management_audit_mgmt_time'],
        ['denied', " AND a.outcome='DENIED'", '', 'ix_management_audit_mgmt_outcome_time'],
        [
          'tenant-denied',
          " AND a.tenant_id='t1' AND a.outcome='DENIED'",
          '',
          'ix_management_audit_mgmt_tenant_outcome_time',
        ],
        [
          'account',
          ' AND ' + query('audit/query.rs', "a.target_type = 'USER'"),
          ' INDEXED BY ix_management_audit_mgmt_target_type_time',
          'ix_management_audit_mgmt_target_type_time',
        ],
        ...[
          "'TENANT','MEMBERSHIP','INVITATION','TRANSFER'",
          "'APPLICATION','CLIENT','ROLE_POLICY'",
        ].map((types) => [
          types,
          ' AND a.target_type IN (' + types + ')',
          ' INDEXED BY ix_management_audit_mgmt_target_type_time',
          'ix_management_audit_mgmt_target_type_time',
        ]),
      ].map(([name, predicate, hint, index]): [string, string, string[], RegExp, RegExp] => [
        'audit.' + name,
        query('audit/query.rs', 'SELECT a.*, u.display_name actor_display_name').replace(
          'auth_management_audit a',
          'auth_management_audit a' + hint,
        ) +
          " WHERE a.target_type NOT IN ('ACCOUNT_SECURITY','LOCAL_BOOTSTRAP')" +
          predicate +
          ' ORDER BY occurred_at DESC,a.id DESC LIMIT 10',
        [],
        new RegExp(index),
        name === 'account'
          ? /TEMP B-TREE|SCAN a USING INDEX ix_management_audit_time|SCAN auth_management_audit/
          : /SCAN a USING INDEX ix_management_audit_time|SCAN auth_management_audit/,
      ]),
      [
        'USER_VIEW',
        query('account/management.rs', 'SELECT u.display_name,u.avatar_data') + '?',
        ['u4'],
        /ix_user_email_verified_order/,
        /auth_user_email[^\n]*\nUSE TEMP B-TREE/,
      ],
      [
        'tenant.list',
        query('team/mod.rs', 'SELECT m.tenant_id id').replace('{ACTOR}', '?') +
          ' ORDER BY id LIMIT 20',
        ['u3'],
        /ix_tenant_membership_user/,
        /TEMP B-TREE/,
      ],
      [
        'PLATFORM_TENANTS',
        query('platform/tenants.rs', 'SELECT t.id,t.name,t.status,t.version,\n    t.managed_at') +
          ' WHERE t.id=?',
        ['t2'],
        /uk_tenant_current_owner/,
        /^SCAN m\b/m,
      ],
      [
        'web_login_sessions',
        query('auth/login_sessions.rs', 'SELECT app.name product_name').replace(
          '{LIVE}',
          query('auth/login_sessions.rs', 's.revoked_at IS NULL'),
        ),
        ['a1', 1, 1, 20],
        /ix_login_session_user/,
        /^SCAN (app|e|c)\b/m,
      ],
      [
        'bridge.tenant',
        query('internal/bridge.rs', 'SELECT id,status FROM auth_tenant'),
        ['t1'],
        /SEARCH auth_tenant.*\(id=\?\)/,
        /^SCAN auth_tenant\b/m,
      ],
      [
        'bridge.members',
        query('internal/bridge.rs', 'SELECT user_id AS userId'),
        ['t1', subjects],
        /SEARCH auth_tenant_membership USING.*INDEX/,
        /^SCAN auth_tenant_membership\b/m,
      ],
      ...[
        [
          'auth_login_session',
          'rowid',
          't.absolute_expires_at',
          ' AND NOT EXISTS(SELECT 1 FROM auth_login_access_token a',
          'ix_login_session_expiry',
        ],
        [
          'auth_login_refresh_token',
          'token_hash',
          query('core/cleanup.rs', 'CASE WHEN t.used_at IS NULL'),
          ' AND NOT EXISTS(SELECT 1 FROM auth_logout_receipt r WHERE r.proof_hash',
          'ix_refresh_cleanup_deadline',
        ],
        [
          'auth_security_sequence',
          'seq',
          't.created_at',
          ' AND NOT EXISTS(SELECT 1 FROM auth_login_session s WHERE s.created_seq',
          'ix_security_sequence_created',
        ],
      ].map(([table, key, expiry, retain, index]): [string, string, number[], RegExp, RegExp] => [
        'cleanup.' + table,
        query('core/cleanup.rs', 'DELETE FROM {table}')
          .replaceAll('{table}', table)
          .replaceAll('{key}', key)
          .replace('{source}', '')
          .replaceAll('{expiry}', expiry)
          .replace('{retain}', query('core/cleanup.rs', retain))
          .replace('{ROWS_PER_TABLE}', '500'),
        [7776000000],
        new RegExp(index),
        /^SCAN t\\b|USE TEMP B-TREE FOR ORDER BY/m,
      ]),
      [
        'refresh.lookup',
        query('auth/login_sessions.rs', 'SELECT {SESSION_COLUMNS},t.generation')
          .replace('{SESSION_COLUMNS}', query('auth/login_sessions.rs', 's.*,c.application_id'))
          .replace(
            '{SESSION_JOINS}',
            query('auth/login_sessions.rs', 'JOIN auth_user u ON u.id=s.user_id JOIN auth_client'),
          ),
        ['token'],
        /SEARCH t USING INDEX sqlite_autoindex_auth_login_refresh_token/,
        /^SCAN t\\b/m,
      ],
      [
        'refresh.retry',
        query('auth/login_sessions.rs', 'SELECT r.payload FROM auth_one_use r')
          .replace(
            '{CLIENT_POLICY_JOINS}',
            query('auth/login_sessions.rs', 'JOIN auth_application app ON app.id=c.application_id'),
          )
          .replace('{LIVE}', query('auth/login_sessions.rs', 's.revoked_at IS NULL')),
        ['receipt', 1, 1, 's1', 1, 1, 'c1', 0, 0, 0],
        /SEARCH r USING INDEX sqlite_autoindex_auth_one_use/,
        /^SCAN [rt]\\b/m,
      ],
    ]
    for (const [name, sql, bindings, expected, rejected] of plans) {
      const plan = db
        .prepare('EXPLAIN QUERY PLAN ' + sql)
        .all(...bindings)
        .map((row) => row.detail)
        .join('\n')
      console.log('QUERY_PLAN', name, plan)
      assert.match(plan, expected, name)
      assert.doesNotMatch(plan, rejected, name)
    }
  } finally {
    db.close()
  }
})
