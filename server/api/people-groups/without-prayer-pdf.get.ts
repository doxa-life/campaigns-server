/**
 * GET /api/people-groups/without-prayer-pdf
 * Public PDF of every active people group with exactly one person signed up to
 * pray for them. Same content as the admin download; opens in the browser
 * instead of downloading. The path predates this content (it used to list groups
 * with no one signed up) and is kept because the marketing site's UUPGs page
 * links to it.
 */
import { buildGroupsWithOneIntercessorPdf, getGroupsWithOneIntercessor } from '../../utils/app/groups-with-one-intercessor-pdf'
import { setCacheHeaders } from '../../utils/app/cors'

const CACHE_MS = 10 * 60 * 1000
let cached: { pdf: Buffer, builtAt: number } | null = null

export default defineEventHandler(async (event) => {
  if (!cached || Date.now() - cached.builtAt > CACHE_MS) {
    const groups = await getGroupsWithOneIntercessor()
    const siteUrl = useRuntimeConfig().public.siteUrl || 'http://localhost:3000'
    const pdf = await buildGroupsWithOneIntercessorPdf(groups, siteUrl)
    cached = { pdf: Buffer.from(pdf), builtAt: Date.now() }
  }

  setCacheHeaders(event, { maxAge: 600, sMaxAge: 600 })
  setResponseHeaders(event, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'inline; filename="people-groups-with-one-intercessor.pdf"'
  })

  return cached.pdf
})
