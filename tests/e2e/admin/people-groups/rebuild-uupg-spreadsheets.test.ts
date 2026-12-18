import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'
import { getTestDatabase, closeTestDatabase, cleanupTestData, createTestPeopleGroup } from '../../../helpers/db'
import { createAdminUser, createNoRoleUser } from '../../../helpers/auth'

const URL = '/api/admin/people-groups/rebuild-uupg-spreadsheets'

describe('POST /api/admin/people-groups/rebuild-uupg-spreadsheets', async () => {
  const sql = getTestDatabase()

  afterEach(async () => {
    await cleanupTestData(sql)
  })

  afterAll(async () => {
    await closeTestDatabase()
  })

  it('returns 401 without a sign-in', async () => {
    const error = await $fetch(URL, { method: 'POST' }).catch((e) => e)
    expect(error.statusCode).toBe(401)
  })

  it('returns 403 for users without people group edit rights', async () => {
    const { auth } = await createNoRoleUser(sql)
    const error = await $fetch(URL, { method: 'POST', ...auth }).catch((e) => e)
    expect(error.statusCode).toBe(403)
  })

  // The test server has no public bucket, so the build runs in full and only
  // the upload can fail. Anything else (a crash while building) fails here.
  it('builds both spreadsheets, failing only at the upload when storage is not set up', async () => {
    const { auth } = await createAdminUser(sql)
    await createTestPeopleGroup(sql)

    const result = await $fetch<{ count: number, urls: string[] }>(URL, { method: 'POST', ...auth }).catch((e) => e)

    if (result instanceof Error) {
      expect((result as any).statusCode).toBe(500)
      expect((result as any).data?.message ?? (result as any).statusMessage).toMatch(/storage is not configured/i)
    } else {
      expect(result.count).toBeGreaterThan(0)
      expect(result.urls).toHaveLength(2)
    }
  })
})
