import path from 'node:path'
import type { Hono } from 'hono'
import type { AppEnv } from '../auth/types.ts'
import type { AppDependencies } from './types.ts'

/** Serve the built dashboard and fall back to index.html for client-side routes. */
export function registerStaticRoutes(app: Hono<AppEnv>, deps: AppDependencies): void {
  const { config } = deps

  app.get('*', async (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/ws/')) {
      return c.json({ error: { code: 'not_found', message: 'Route not found' } }, 404)
    }
    const requested = c.req.path === '/' ? '/index.html' : c.req.path
    const candidate = path.resolve(config.staticDir, `.${requested}`)
    if (!candidate.startsWith(path.resolve(config.staticDir))) {
      return c.text('Not found', 404)
    }
    const file = Bun.file(candidate)
    if (await file.exists()) {
      const headers: Record<string, string> = {}
      if (candidate.includes(`${path.sep}assets${path.sep}`)) {
        headers['cache-control'] = 'public, max-age=31536000, immutable'
      } else {
        headers['cache-control'] = 'no-cache'
      }
      return new Response(file, { headers })
    }
    const index = Bun.file(path.join(config.staticDir, 'index.html'))
    if (await index.exists()) {
      return new Response(index, { headers: { 'cache-control': 'no-cache' } })
    }
    return c.text('Frontend build not found. Run bun run build:web.', 503)
  })
}
