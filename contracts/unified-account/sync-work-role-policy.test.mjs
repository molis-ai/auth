import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('Work sync copies both Auth inputs byte-for-byte and checks without repairing drift', t => {
  const work = mkdtempSync(join(tmpdir(), 'work-policy-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const directory = join(work, 'horizontal/account/src/upstream')
  mkdirSync(directory, { recursive: true })
  const script = fileURLToPath(new URL('sync-work-role-policy.mjs', import.meta.url))
  const write = () => execFileSync(process.execPath, [script, '--write', work])
  const check = () => spawnSync(process.execPath, [script, '--check', work], { encoding: 'utf8' })

  assert.notEqual(check().status, 0)
  write()
  for (const name of ['role-policies.json', 'role-policy.rs']) {
    const target = join(directory, name)
    const expected = readFileSync(new URL(name, import.meta.url))
    assert.deepEqual(readFileSync(target), expected)
    writeFileSync(target, 'drift')
    const stale = check()
    assert.notEqual(stale.status, 0)
    assert.ok(stale.stderr.includes(`contract differs: ${name}`))
    assert.equal(readFileSync(target, 'utf8'), 'drift')
    write()
    assert.deepEqual(readFileSync(target), expected)
    assert.equal(check().status, 0)
  }
})
