// Auth owns both artifacts. Billing checks the same dictionary and invariants.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [mode, billing, ...extra] = process.argv.slice(2)
if (!['--check', '--write'].includes(mode) || !billing || extra.length) {
  throw new Error('Usage: node sync-billing-role-policy.mjs --check|--write <billing repository>')
}
const directory = resolve(billing, 'worker/rust/src/policy')
for (const [source, destination] of [
  ['role-policies.json', 'role-policies.json'],
  ['role-policy.rs', 'contract.rs'],
]) {
  const data = readFileSync(new URL(source, import.meta.url))
  const target = resolve(directory, destination)
  if (mode === '--write') writeFileSync(target, data)
  else if (!data.equals(readFileSync(target))) throw new Error(`Billing role-policy contract differs: ${destination}`)
}
