#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  flagString,
  parseCliArgs,
  publicKeyFromPrivate,
  ROOT,
  signingKeyIdFor,
} from './lib/release.ts'

const { flags } = parseCliArgs(process.argv.slice(2))
const keyFile = flagString(flags, 'key-file')
const publicOut = flagString(flags, 'public-out')
const privateKey = keyFile
  ? readFileSync(keyFile, 'utf8')
  : Bun.env.RELEASE_SIGNING_PRIVATE_KEY?.trim()
if (!privateKey) {
  console.error('release:key-check: signing private key is missing')
  process.exit(1)
}
let publicKey: string
try {
  publicKey = publicKeyFromPrivate(privateKey)
} catch {
  console.error('release:key-check: signing key is not a valid Ed25519 private key')
  process.exit(1)
}
const keyId = signingKeyIdFor(publicKey)
if (publicOut) writeFileSync(publicOut, publicKey, { mode: 0o600 })
const keysFile = join(ROOT, 'config/official-release-keys.json')
if (!existsSync(keysFile)) {
  console.error('release:key-check: config/official-release-keys.json is missing')
  process.exit(1)
}
const parsed = JSON.parse(readFileSync(keysFile, 'utf8')) as {
  keys?: Array<{ keyId?: string; status?: string }>
}
const trusted = (parsed.keys ?? []).some(
  (entry) => entry.keyId === keyId && (entry.status === undefined || entry.status === 'active'),
)
if (!trusted) {
  console.error(
    `release:key-check: signing key ${keyId} is not an active embedded official public key. Refusing official publication.`,
  )
  process.exit(1)
}
console.log(`release:key-check: key ${keyId} matches an active embedded official public key`)
