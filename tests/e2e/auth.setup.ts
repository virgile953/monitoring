import { test as setup } from '@playwright/test'

setup('authenticate administrator', async ({ request }) => {
  const response = await request.post('/api/auth/sign-in/email', {
    data: { email: 'admin@example.com', password: 'correct-horse-battery', rememberMe: true },
  })
  if (!response.ok()) throw new Error(`Login failed: ${response.status()} ${await response.text()}`)
  await request.storageState({ path: 'tests/e2e/.auth/admin.json' })
})
