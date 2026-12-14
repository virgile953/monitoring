import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, statSync } from 'node:fs'
import { redactText } from '@monitoring/shared/redact.ts'

const [source, destination] = process.argv.slice(2)
if (!source || !destination) {
  console.error('usage: backup-worker <source.sqlite> <destination.sqlite>')
  process.exit(2)
}

try {
  const db = new Database(source, { readonly: true })
  try {
    const quoted = destination.replace(/'/g, "''")
    db.exec(`VACUUM INTO '${quoted}'`)
  } finally {
    db.close()
  }

  const verify = new Database(destination, { readonly: true })
  let integrity = 'unknown'
  try {
    const result = verify.query('PRAGMA integrity_check').get() as {
      integrity_check: string
    } | null
    integrity = result?.integrity_check ?? 'unknown'
  } finally {
    verify.close()
  }
  if (integrity !== 'ok') throw new Error(`Backup integrity check failed: ${integrity}`)
  chmodSync(destination, 0o600)

  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    createReadStream(destination)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', resolve)
      .on('error', reject)
  })
  console.log(
    JSON.stringify({
      integrity,
      checksum: hash.digest('hex'),
      sizeBytes: statSync(destination).size,
    }),
  )
} catch (error) {
  console.error(redactText(error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
