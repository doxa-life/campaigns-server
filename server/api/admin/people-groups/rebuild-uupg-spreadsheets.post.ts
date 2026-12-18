/**
 * POST /api/admin/people-groups/rebuild-uupg-spreadsheets
 * Rebuild the two UUPG spreadsheets on s3.doxa.life now, instead of waiting for
 * the daily rebuild. Returns how many groups they list and where they are.
 */
import { publishUupgSpreadsheets } from '../../../utils/app/uupg-spreadsheets'

export default defineEventHandler(async (event) => {
  const user = await requirePermission(event, 'people_groups.edit')

  const { count, urls } = await publishUupgSpreadsheets()
  await logEvent({
    eventType: 'UUPG_SPREADSHEETS_BUILT',
    userId: user.userId,
    metadata: { count, trigger: 'manual' }
  })

  return { count, urls }
})
