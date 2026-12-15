#!/usr/bin/env bun
import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { flagString, parseCliArgs, publicKeyFromPrivate, signingKeyIdFor } from './lib/release.ts'

const { flags } = parseCliArgs(process.argv.slice(2))
if (flags.get('help')) {
  console.log(`Usage: bun run release:keygen --out <private-key-path> [--force]
Generates an Ed25519 official release signing identity without printing the private key.
The private key file is created with mode 0600 and must be stored in a secret manager.
Only the public key and key identifier are printed for committing to config/official-release-keys.json.`)
  process.exit(0)
}
const out = resolve(
  flagString(flags, 'out', `${dirname(process.cwd())}/rackonte-release-signing-key.pem`)!,
)
if (existsSync(out) && !flags.get('force')) {
  console.error(
    `release:keygen: refusing to overwrite existing file ${out} (pass --force deliberately)`,
  )
  process.exit(1)
}
mkdirSync(dirname(out), { recursive: true, mode: 0o700 })
const { privateKey } = generateKeyPairSync('ed25519')
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicPem = publicKeyFromPrivate(privatePem)
const keyId = signingKeyIdFor(publicPem)
writeFileSync(out, privatePem, { mode: 0o600 })
chmodSync(out, 0o600)
console.log(`Private signing key written to ${out} (mode 0600). Its contents are never displayed.`)
console.log(
  'Add it as the GitHub secret RELEASE_SIGNING_PRIVATE_KEY in the release environment(s), for example:',
)
console.log(`  gh secret set RELEASE_SIGNING_PRIVATE_KEY --env release-server < ${out}`)
console.log(`  gh secret set RELEASE_SIGNING_PRIVATE_KEY --env release-agent < ${out}`)
console.log('Commit ONLY this public key entry to config/official-release-keys.json:')
console.log(
  JSON.stringify(
    {
      schemaVersion: 1,
      distribution: 'rackonte-official',
      keys: [
        {
          keyId,
          algorithm: 'ed25519',
          status: 'active',
          publicKey: publicPem.trim(),
        },
      ],
    },
    null,
    2,
  ),
)
if (existsSync('config/official-release-keys.json')) {
  console.log(
    'Existing config/official-release-keys.json was not modified automatically; add the entry during review.',
  )
  console.log(
    `Current file: ${readFileSync('config/official-release-keys.json', 'utf8').split('\n').length} lines`,
  )
}
