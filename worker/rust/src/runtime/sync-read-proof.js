const encoder = new TextEncoder()
const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

let keySet
const keyBytes = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u
const probe = encoder.encode('molis-sync signing key readiness')

function publicFields(jwk) {
  const { kid, kty, crv, x } = jwk
  if (
    kty !== 'OKP' ||
    crv !== 'Ed25519' ||
    typeof x !== 'string' ||
    !keyBytes.test(x) ||
    typeof kid !== 'string' ||
    !kid.trim() ||
    encoder.encode(kid).length > 80 ||
    (jwk.alg !== undefined && jwk.alg !== 'EdDSA') ||
    (jwk.use !== undefined && jwk.use !== 'sig')
  )
    throw new Error('Invalid sync read JWK')
  return { kty, crv, kid, x, alg: 'EdDSA', use: 'sig' }
}

async function loadKeys(configuration, previous) {
  if (keySet && keySet.configuration === configuration && keySet.previous === previous)
    return keySet
  const jwk = JSON.parse(configuration)
  const current = publicFields(jwk)
  if (typeof jwk.d !== 'string' || !keyBytes.test(jwk.d)) throw new Error('Invalid sync read seed')
  const key = await crypto.subtle.importKey('jwk', jwk, 'Ed25519', false, ['sign'])
  const verifier = await crypto.subtle.importKey('jwk', current, 'Ed25519', false, ['verify'])
  const signature = await crypto.subtle.sign('Ed25519', key, probe)
  if (!(await crypto.subtle.verify('Ed25519', verifier, signature, probe)))
    throw new Error('Inconsistent sync read key pair')

  const keys = [current]
  if (previous != null) {
    const old = JSON.parse(previous)
    const publicKey = publicFields(old)
    if ('d' in old) throw new Error('Expected a previous public key')
    await crypto.subtle.importKey('jwk', old, 'Ed25519', false, ['verify'])
    if (current.kid === publicKey.kid && current.x !== publicKey.x)
      throw new Error('Conflicting sync read key IDs')
    if (current.kid !== publicKey.kid) {
      if (current.x === publicKey.x)
        throw new Error('Duplicate sync read public key with different IDs')
      keys.push(publicKey)
    }
  }
  keySet = { configuration, previous, key, kid: current.kid, jwks: JSON.stringify({ keys }) }
  return keySet
}

export async function syncReadJwks(configuration, previous) {
  return (await loadKeys(configuration, previous)).jwks
}

export async function signSyncReadProof(configuration, payload, previous) {
  const { kid, key } = await loadKeys(configuration, previous)
  const header = b64url(
    encoder.encode(JSON.stringify({ alg: 'EdDSA', typ: 'molis-sync-read+jwt', kid })),
  )
  const message = header + '.' + b64url(encoder.encode(payload))
  const signature = await crypto.subtle.sign('Ed25519', key, encoder.encode(message))
  return message + '.' + b64url(new Uint8Array(signature))
}
