import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib'
import {
  getTestDatabase,
  closeTestDatabase,
  cleanupTestData,
  createTestPeopleGroup,
  createTestSubscriber,
  createTestPeopleGroupSubscription
} from '../../helpers/db'
import { createAdminUser } from '../../helpers/auth'

/** Slugs of the groups listed in the PDF, read from each name's prayer page link. */
async function listedSlugs(pdf: ArrayBuffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdf)
  return doc.getPages().flatMap((page) => {
    const annots = page.node.Annots()
    if (!annots) return []
    return (annots as PDFArray).asArray().map((ref) => {
      const action = doc.context.lookup(ref, PDFDict).lookup(PDFName.of('A'), PDFDict)
      return action.lookup(PDFName.of('URI'), PDFString).decodeText().split('/').pop()!
    })
  })
}

describe('GET /api/admin/people-groups/one-intercessor-pdf', async () => {
  const sql = getTestDatabase()

  afterEach(async () => {
    await cleanupTestData(sql)
  })

  afterAll(async () => {
    await closeTestDatabase()
  })

  it('lists only groups with exactly one person signed up, smallest population first', async () => {
    const { auth } = await createAdminUser(sql)
    const none = await createTestPeopleGroup(sql)
    const one = await createTestPeopleGroup(sql)
    const oneTwoReminders = await createTestPeopleGroup(sql)
    const two = await createTestPeopleGroup(sql)
    const oneLeft = await createTestPeopleGroup(sql)
    const a = await createTestSubscriber(sql, { name: 'Test A' })
    const b = await createTestSubscriber(sql, { name: 'Test B' })

    await createTestPeopleGroupSubscription(sql, one.id, a.id)
    // Two reminders held by the same person still make one intercessor.
    await createTestPeopleGroupSubscription(sql, oneTwoReminders.id, a.id)
    await createTestPeopleGroupSubscription(sql, oneTwoReminders.id, a.id)
    await createTestPeopleGroupSubscription(sql, two.id, a.id)
    await createTestPeopleGroupSubscription(sql, two.id, b.id)
    // An unsubscribed person no longer counts.
    await createTestPeopleGroupSubscription(sql, oneLeft.id, a.id)
    await createTestPeopleGroupSubscription(sql, oneLeft.id, b.id, { status: 'unsubscribed' })

    await sql`UPDATE people_groups SET population = 500 WHERE id = ${one.id}`
    await sql`UPDATE people_groups SET population = 20 WHERE id = ${oneTwoReminders.id}`
    await sql`UPDATE people_groups SET population = 9000 WHERE id = ${oneLeft.id}`

    const pdf = await $fetch<ArrayBuffer>('/api/admin/people-groups/one-intercessor-pdf', {
      ...auth,
      responseType: 'arrayBuffer'
    })
    const slugs = await listedSlugs(pdf)

    const ours = [one.slug, oneTwoReminders.slug, oneLeft.slug]
    expect(slugs.filter(s => ours.includes(s))).toEqual([oneTwoReminders.slug, one.slug, oneLeft.slug])
    expect(slugs).not.toContain(none.slug)
    expect(slugs).not.toContain(two.slug)
  })
})
