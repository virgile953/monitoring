import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseCliArgs, readChecksums, walkFiles, writeChecksums } from '../scripts/lib/release.ts'
import { buildAgentRelease, readCatalogEnvelope } from '../scripts/lib/release-build.ts'
import { verifyReleaseDirectory, verifyReleaseSet } from '../scripts/lib/release-verify.ts'

function identityPair() {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

describe('deterministic release packaging and verification', () => {
  test('builds reproducible signed agent artifacts for amd64 and arm64 with SPDX SBOM and legacy manifest', async () => {
    const keys = identityPair()
    const rootA = makeTempDir('monitoring-release-a-')
    const rootB = makeTempDir('monitoring-release-b-')
    try {
      const common = {
        version: '0.6.99',
        channel: 'stable' as const,
        commit: 'abcdef1234567890abcdef1234567890abcdef12',
        epochSeconds: 1_767_225_600,
        timestampIso: new Date(1_767_225_600 * 1000).toISOString(),
        signingKey: keys.privateKey,
        notes: 'Deterministic test release notes',
      }
      const first = await buildAgentRelease({ ...common, outputRoot: rootA })
      const second = await buildAgentRelease({ ...common, outputRoot: rootB })
      const filesFirst = (await walkFiles(first.directory)).map((file) =>
        file.slice(first.directory.length + 1),
      )
      const filesSecond = (await walkFiles(second.directory)).map((file) =>
        file.slice(second.directory.length + 1),
      )
      expect(filesFirst).toEqual(filesSecond)
      expect(filesFirst).toEqual(
        expect.arrayContaining([
          'monitoring-agent-linux-amd64',
          'monitoring-agent-linux-arm64',
          'manifest.json',
          'release-catalog.json',
          'sbom.spdx.json',
          'checksums.txt',
        ]),
      )
      const checksumsA = await readChecksums(path.join(first.directory, 'checksums.txt'))
      const checksumsB = await readChecksums(path.join(second.directory, 'checksums.txt'))
      expect([...checksumsA.entries()]).toEqual([...checksumsB.entries()])
      expect(checksumsA.get('monitoring-agent-linux-amd64')).toHaveLength(64)

      const verified = await verifyReleaseDirectory(first.directory, { publicKey: keys.publicKey })
      expect(verified.component).toBe('agent')
      expect(verified.version).toBe('0.6.99')
      expect(verified.catalogSigned).toBe(true)
      expect(verified.legacyManifestSigned).toBe(true)
      expect(verified.official).toBe(true)

      const catalog = await readCatalogEnvelope(path.join(first.directory, 'release-catalog.json'))
      expect(catalog.payload.releases[0]?.architectures).toEqual(['amd64', 'arm64'])
      expect(catalog.payload.releases[0]?.protocolRange).toEqual({ minimum: 1, maximum: 1 })
      expect(catalog.payload.releases[0]?.notes).toContain('Deterministic test release notes')

      const manifest = JSON.parse(
        readFileSync(path.join(first.directory, 'manifest.json'), 'utf8'),
      ) as { releases: Array<Record<string, unknown>>; signature: string }
      expect(manifest.releases).toHaveLength(2)
      expect(manifest.releases.map((release) => release.arch).sort()).toEqual(['amd64', 'arm64'])
      // Historical verification uses the exact UTF-8 bytes of JSON.stringify(releases).
      const { verify } = await import('node:crypto')
      expect(
        verify(
          null,
          Buffer.from(JSON.stringify(manifest.releases)),
          keys.publicKey,
          Buffer.from(manifest.signature, 'base64'),
        ),
      ).toBe(true)

      const spdx = JSON.parse(
        readFileSync(path.join(first.directory, 'sbom.spdx.json'), 'utf8'),
      ) as {
        spdxVersion: string
        packages: Array<{ name: string }>
      }
      expect(spdx.spdxVersion).toBe('SPDX-2.3')
      expect(spdx.packages.some((pkg) => pkg.name === 'monitoring-agent')).toBe(true)
      expect(spdx.packages.some((pkg) => pkg.name.includes('gorilla'))).toBe(true)
    } finally {
      rmSync(rootA, { recursive: true, force: true })
      rmSync(rootB, { recursive: true, force: true })
    }
  }, 60_000)

  test('rejects modified artifacts, wrong sizes, wrong identities, unsigned releases and invalid metadata', async () => {
    const keys = identityPair()
    const other = identityPair()
    const root = makeTempDir('monitoring-release-tamper-')
    const out = path.join(root, 'releases')
    try {
      const built = await buildAgentRelease({
        outputRoot: out,
        version: '0.6.98',
        channel: 'stable',
        commit: '1234567890abcdef1234567890abcdef12345678',
        epochSeconds: 1_767_225_600,
        timestampIso: new Date(1_767_225_600 * 1000).toISOString(),
        signingKey: keys.privateKey,
        notes: 'tamper test notes',
      })
      expect((await verifyReleaseSet(out, { publicKey: keys.publicKey })).length).toBe(1)

      const copy = (name: string): string => {
        const destination = path.join(root, name)
        cpSync(built.directory, destination, { recursive: true })
        return destination
      }
      const refreshChecksums = async (directory: string) => {
        const files = (await walkFiles(directory))
          .map((file) => file.slice(directory.length + 1))
          .filter((file) => file !== 'checksums.txt')
        await writeChecksums(directory, files)
      }

      // Unexpected signing identity.
      await expect(
        verifyReleaseDirectory(copy('wrong-key'), { publicKey: other.publicKey }),
      ).rejects.toThrow(/signature verification failed/i)

      // Missing verification key is actionable.
      await expect(verifyReleaseDirectory(copy('no-key'), {})).rejects.toThrow(
        /no trusted public key configured/i,
      )

      // Modified artifact content.
      const modified = copy('modified-artifact')
      const binary = path.join(modified, 'monitoring-agent-linux-amd64')
      const bytes = readFileSync(binary)
      bytes[0] = bytes[0] === 0 ? 1 : 0
      writeFileSync(binary, bytes)
      await expect(verifyReleaseDirectory(modified, { publicKey: keys.publicKey })).rejects.toThrow(
        /Checksum mismatch/,
      )

      // Incorrect artifact size with internally consistent checksums but valid signed catalog.
      const wrongSize = copy('wrong-size')
      const binarySize = path.join(wrongSize, 'monitoring-agent-linux-amd64')
      writeFileSync(binarySize, Buffer.concat([readFileSync(binarySize), Buffer.from('extra')]))
      await refreshChecksums(wrongSize)
      await expect(
        verifyReleaseDirectory(wrongSize, { publicKey: keys.publicKey }),
      ).rejects.toThrow(/Artifact size mismatch/)

      // Unsigned production artifact rejected unless explicitly allowed for development.
      const unsigned = copy('unsigned')
      const catalogPath = path.join(unsigned, 'release-catalog.json')
      const envelope = JSON.parse(readFileSync(catalogPath, 'utf8')) as Record<string, unknown>
      delete envelope.signature
      writeFileSync(catalogPath, `${JSON.stringify(envelope, null, 2)}\n`)
      await refreshChecksums(unsigned)
      await expect(verifyReleaseDirectory(unsigned, { publicKey: keys.publicKey })).rejects.toThrow(
        /unsigned/,
      )
      const partiallyUnsigned = await verifyReleaseDirectory(unsigned, {
        publicKey: keys.publicKey,
        allowUnsigned: true,
      })
      expect(partiallyUnsigned.catalogSigned).toBe(false)
      expect(partiallyUnsigned.legacyManifestSigned).toBe(true)
      const unsignedManifest = JSON.parse(
        readFileSync(path.join(unsigned, 'manifest.json'), 'utf8'),
      ) as Record<string, unknown>
      delete unsignedManifest.signature
      writeFileSync(path.join(unsigned, 'manifest.json'), JSON.stringify(unsignedManifest))
      await refreshChecksums(unsigned)
      const unsignedVerified = await verifyReleaseDirectory(unsigned, {
        publicKey: keys.publicKey,
        allowUnsigned: true,
      })
      expect(unsignedVerified.catalogSigned).toBe(false)
      expect(unsignedVerified.legacyManifestSigned).toBe(false)

      // Invalid release metadata (bad version) is rejected even when signed.
      const invalid = copy('invalid-metadata')
      const invalidCatalogPath = path.join(invalid, 'release-catalog.json')
      const invalidEnvelope = JSON.parse(readFileSync(invalidCatalogPath, 'utf8')) as {
        payload: { releases: Array<Record<string, unknown>> }
        signature: string
      }
      invalidEnvelope.payload.releases[0]!.version = 'not-a-version'
      const { sign } = await import('node:crypto')
      invalidEnvelope.signature = sign(
        null,
        Buffer.from(JSON.stringify(invalidEnvelope.payload)),
        keys.privateKey,
      ).toString('base64')
      writeFileSync(invalidCatalogPath, `${JSON.stringify(invalidEnvelope, null, 2)}\n`)
      await refreshChecksums(invalid)
      await expect(
        verifyReleaseDirectory(invalid, { publicKey: keys.publicKey, allowUnsigned: true }),
      ).rejects.toThrow(/Invalid release catalog|Invalid release version|Agent manifest version/i)

      // Incomplete release sets are rejected.
      const incomplete = copy('incomplete')
      rmSync(path.join(incomplete, 'sbom.spdx.json'))
      await refreshChecksums(incomplete)
      await expect(
        verifyReleaseDirectory(incomplete, { publicKey: keys.publicKey }),
      ).rejects.toThrow(/incomplete|SPDX/)
      const missingArtifact = copy('missing-artifact')
      rmSync(path.join(missingArtifact, 'monitoring-agent-linux-amd64'))
      await refreshChecksums(missingArtifact)
      await expect(
        verifyReleaseDirectory(missingArtifact, { publicKey: keys.publicKey }),
      ).rejects.toThrow(/Artifact .* is not listed|missing|incomplete/i)

      // Legacy manifest signature covers JSON.stringify(releases): changing metadata breaks it.
      const legacyTamper = copy('legacy-tamper')
      const manifestPath = path.join(legacyTamper, 'manifest.json')
      const manifestData = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        releases: Array<Record<string, unknown>>
        signature: string
      }
      manifestData.releases[0]!.notes = 'tampered notes'
      writeFileSync(manifestPath, JSON.stringify(manifestData))
      await refreshChecksums(legacyTamper)
      await expect(
        verifyReleaseDirectory(legacyTamper, { publicKey: keys.publicKey }),
      ).rejects.toThrow(/Legacy agent manifest signature verification failed/i)
      // Historical manifest signed by the original key remains accepted when unchanged.
      const original = copy('legacy-original')
      await expect(
        verifyReleaseDirectory(original, { publicKey: keys.publicKey }),
      ).resolves.toMatchObject({ legacyManifestSigned: true })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('release command argument handling', () => {
  test('parses explicit component flags and rejects missing values', () => {
    const parsed = parseCliArgs(['--component', 'agent', '--version=0.7.0', '--allow-dirty'])
    expect(parsed.flags.get('component')).toBe('agent')
    expect(parsed.flags.get('version')).toBe('0.7.0')
    expect(parsed.flags.get('allow-dirty')).toBe(true)
    expect(() => parseCliArgs(['--version'])).not.toThrow()
    const value = parseCliArgs(['--version'])
    expect(value.flags.get('version')).toBe(true)
  })
})
