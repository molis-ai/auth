import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [mode, work, ...extra] = process.argv.slice(2)
if (!['--check', '--write'].includes(mode) || !work || extra.length) {
  throw new Error('Usage: node sync-work-role-policy.mjs --check|--write <Work repository>')
}

// The Work account package keeps its Auth inputs together. Keeping the two
// names intact also preserves the relative include_str! in the Rust validator.
const directory = resolve(work, 'horizontal/account/src/upstream')
for (const name of ['role-policies.json', 'role-policy.rs']) {
  const source = readFileSync(new URL(name, import.meta.url))
  const target = resolve(directory, name)
  if (mode === '--write') writeFileSync(target, source)
  else if (!readFileSync(target).equals(source)) throw new Error(`Work role-policy contract differs: ${name}`)
}
