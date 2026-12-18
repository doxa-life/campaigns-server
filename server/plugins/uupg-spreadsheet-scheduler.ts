import { Cron } from 'croner'
import { publishUupgSpreadsheets } from '../utils/app/uupg-spreadsheets'

/**
 * Rebuilds the UUPG spreadsheets the marketing site's UUPGs page links to,
 * once a day, so accepted reports reach them without anyone re-uploading.
 * Admins can also rebuild on demand from the People Groups menu.
 */
export default defineNitroPlugin((nitroApp) => {
  if (process.env.VITEST) return

  console.log('📊 UUPG spreadsheet scheduler initialized (daily at 5 AM UTC)')

  /** Only one instance builds per day: the one whose INSERT lands. */
  async function claimLock(dayKey: string): Promise<boolean> {
    const lockKey = `uupg-spreadsheet-scheduler:${dayKey}`
    const [row] = await sql`
      INSERT INTO activity_logs (id, timestamp, event_type, metadata)
      VALUES (
        md5(${lockKey})::uuid,
        ${Date.now()},
        'UUPG_SPREADSHEET_LOCK',
        ${{ day: dayKey }}
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `
    return !!row
  }

  const task = new Cron('0 5 * * *', { timezone: 'UTC' }, async () => {
    const dayKey = new Date().toISOString().slice(0, 10)
    if (!await claimLock(dayKey)) return

    try {
      const { count } = await publishUupgSpreadsheets()
      await logEvent({ eventType: 'UUPG_SPREADSHEETS_BUILT', metadata: { day: dayKey, count, trigger: 'schedule' } })
      console.log(`✅ UUPG spreadsheets rebuilt (${count} groups)`)
    } catch (error: any) {
      console.error('❌ Failed to rebuild UUPG spreadsheets:', error.message)
    }
  })

  nitroApp.hooks.hook('close', () => {
    console.log('🛑 Stopping UUPG spreadsheet scheduler...')
    task.stop()
  })
})
