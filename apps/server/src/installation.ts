import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ConfigError } from '@monitoring/shared/env.ts'

export function nativeDataRoot(base = '/var/lib'): string {
  const roots = ['rackonte', 'monitoring'].map((name) => join(base, name))
  const populated = roots.filter((root) => {
    try {
      return statSync(join(root, 'monitoring.sqlite')).isFile()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw new ConfigError(
        'Cannot inspect native installation. Set DATA_DIR and DATABASE_PATH explicitly.',
      )
    }
  })
  if (populated.length > 1)
    throw new ConfigError(
      'Both Rackonte and Monitoring databases exist. Verify the backup and set DATA_DIR and DATABASE_PATH explicitly.',
    )
  return resolve(populated[0] ?? roots[0]!)
}
