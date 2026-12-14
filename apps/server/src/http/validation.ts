import type { z } from 'zod'
import { ApiError } from './errors.ts'

/**
 * Parse an untrusted request body and translate Zod failures into the
 * machine-readable validation error shape used by every API route.
 */
export function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new ApiError(
      400,
      'validation_error',
      issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid request',
    )
  }
  return result.data
}
