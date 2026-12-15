/**
 * GET /api/admin/people-groups/one-intercessor-pdf
 * Download a PDF of every active people group with exactly one person signed up to pray for them.
 */
import { buildGroupsWithOneIntercessorPdf, getGroupsWithOneIntercessor } from '../../../utils/app/groups-with-one-intercessor-pdf'

export default defineEventHandler(async (event) => {
  await requirePermission(event, 'people_groups.view')

  const groups = await getGroupsWithOneIntercessor()
  const siteUrl = useRuntimeConfig().public.siteUrl || 'http://localhost:3000'
  const pdf = await buildGroupsWithOneIntercessorPdf(groups, siteUrl)

  setResponseHeaders(event, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="groups-with-one-intercessor-${new Date().toISOString().slice(0, 10)}.pdf"`,
    'Cache-Control': 'no-store'
  })

  return Buffer.from(pdf)
})
