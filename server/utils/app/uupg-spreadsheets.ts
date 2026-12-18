/**
 * The two UUPG spreadsheets the marketing site's UUPGs page links to, built
 * from the database: every active people group still marked unengaged. A group
 * archived or marked engaged by an accepted report drops out at the next build.
 *
 * They are written to fixed keys in the public bucket (s3.doxa.life), so the
 * site's download links never change. Rebuilt two minutes after any change
 * to a group (see requestUupgSpreadsheetRebuild), daily by
 * server/plugins/uupg-spreadsheet-scheduler.ts and on demand from the People
 * Groups admin menu.
 */
import ExcelJS from 'exceljs'
import { useRuntimeConfig } from '#imports'
import { getSql } from '../../database/db'
import { peopleGroupFieldDisplay, peopleGroupFieldLabel } from './people-group-field-labels'
import { uploadPublicFile } from './public-image-storage'

export const UUPG_FULL_LIST_KEY = 'documents/UUPGs.xlsx'
export const UUPG_BY_POPULATION_KEY = 'documents/UUPGs-by-Population.xlsx'

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
// Short, so a rebuild reaches visitors within minutes.
const CACHE_CONTROL = 'public, max-age=300'

const HEADER_FILL = 'FF1D5C78'
const HEADER_FONT = 'FFFFFFFF'

interface UupgRow {
  slug: string
  name: string
  country_code: string | null
  population: number | null
  latitude: number | null
  longitude: number | null
  primary_language: string | null
  primary_religion: string | null
  joshua_project_id: string | null
  metadata: Record<string, any> | null
}

/** Active, unengaged people groups, largest population first. */
export async function getUupgs(): Promise<UupgRow[]> {
  const sql = getSql()
  return await sql`
    SELECT slug, name, country_code, population, latitude, longitude,
           primary_language, primary_religion, joshua_project_id, metadata
    FROM people_groups
    WHERE status != 'archived' AND engagement_status = 'unengaged'
    ORDER BY population DESC NULLS LAST, name
  ` as unknown as UupgRow[]
}

/** A stored value: table column or metadata. */
function raw(row: UupgRow, key: string): unknown {
  return key in row && key !== 'metadata' ? (row as any)[key] : row.metadata?.[key]
}

/** Display text, or a number where the field is numeric so Excel can sort and sum it. */
function cell(row: UupgRow, key: string): string | number | null {
  const value = raw(row, key)
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return value
  if (['population', 'latitude', 'longitude', 'imb_language_speakers', 'imb_total_resources_available', 'evangelical_pct'].includes(key)) {
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return peopleGroupFieldDisplay(key, value)
}

function prayerPageUrl(siteUrl: string, slug: string): string {
  return `${siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(slug)}`
}

function styleHeader(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: HEADER_FONT } }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } }
  row.alignment = { vertical: 'middle' }
}

function dateLine(generatedAt: Date): string {
  const date = generatedAt.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
  return `Built from the DOXA database on ${date}. Groups archived or marked engaged by an accepted report are left out.`
}

/** Fields of the full list, in column order. */
const FULL_LIST_KEYS = [
  'name',
  'imb_display_name',
  'imb_alternate_name',
  'country_code',
  'doxa_wagf_region',
  'doxa_wagf_block',
  'doxa_wagf_member',
  'imb_subregion',
  'population',
  'imb_population_class',
  'imb_location_description',
  'imb_people_description',
  'primary_language',
  'imb_language_family',
  'primary_religion',
  'imb_reg_of_religion_3',
  'imb_affinity_code',
  'imb_reg_of_people_1',
  'imb_reg_of_people_2',
  'imb_evangelical_level',
  'imb_congregation_existing',
  'imb_church_planting',
  'imb_gsec',
  'imb_strategic_priority_index',
  'imb_lostness_priority_index',
  'imb_bible_available',
  'imb_bible_translation_level',
  'imb_bible_year_published',
  'imb_jesus_film_available',
  'imb_radio_broadcast_available',
  'imb_gospel_recordings_available',
  'imb_audio_scripture_available',
  'imb_bible_stories_available',
  'imb_total_resources_available',
  'imb_is_indigenous',
  'imb_peid',
  'imb_pgid',
  'doxa_masteruid',
  'joshua_project_id',
  'latitude',
  'longitude'
]

const WIDE_KEYS = new Set(['imb_location_description', 'imb_people_description', 'imb_alternate_name'])

/** Summary tables of UUPG count and population by one field. */
function addSummaryTable(ws: ExcelJS.Worksheet, startRow: number, title: string, rows: UupgRow[], key: string): number {
  const totals = new Map<string, { count: number, population: number }>()
  for (const row of rows) {
    const label = String(cell(row, key) ?? 'Not set')
    const t = totals.get(label) ?? { count: 0, population: 0 }
    t.count++
    t.population += Number(row.population) || 0
    totals.set(label, t)
  }
  styleHeader(ws.getRow(startRow))
  ws.getRow(startRow).values = [title, 'UUPGs', 'UUPG population']
  let r = startRow + 1
  for (const [label, t] of [...totals].sort((a, b) => b[1].population - a[1].population)) {
    ws.getRow(r++).values = [label, t.count, t.population]
  }
  const total = ws.getRow(r)
  total.values = ['Total', rows.length, rows.reduce((s, row) => s + (Number(row.population) || 0), 0)]
  total.font = { bold: true }
  return r + 2
}

export async function buildUupgFullList(rows: UupgRow[], siteUrl: string, generatedAt = new Date()): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.created = generatedAt

  const ws = wb.addWorksheet('UUPGs', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] })
  // A field no listed group has a value for would only add an empty column.
  const keys = FULL_LIST_KEYS.filter((key) => key === 'name' || rows.some((row) => cell(row, key) !== null))
  const headers = [...keys.map(peopleGroupFieldLabel), 'Prayer page']
  ws.columns = headers.map((header, i) => {
    const key = keys[i]
    return { header, width: key && WIDE_KEYS.has(key) ? 50 : Math.max(12, Math.min(30, header.length + 4)) }
  })
  styleHeader(ws.getRow(1))
  if (keys.includes('population')) ws.getColumn(keys.indexOf('population') + 1).numFmt = '#,##0'

  for (const row of rows) {
    const url = prayerPageUrl(siteUrl, row.slug)
    ws.addRow([...keys.map((key) => cell(row, key)), { text: url, hyperlink: url }])
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } }

  const summary = wb.addWorksheet('Summary')
  summary.columns = [{ width: 45 }, { width: 12 }, { width: 18 }]
  summary.getCell('A1').value = 'DOXA Unengaged, Unreached People Groups'
  summary.getCell('A1').font = { bold: true, size: 14 }
  summary.getCell('A2').value = dateLine(generatedAt)
  let next = addSummaryTable(summary, 4, 'WAGF region', rows, 'doxa_wagf_region')
  next = addSummaryTable(summary, next, 'Religion', rows, 'imb_reg_of_religion_3')
  addSummaryTable(summary, next, 'Affinity bloc', rows, 'imb_affinity_code')
  summary.getColumn(3).numFmt = '#,##0'

  return Buffer.from(await wb.xlsx.writeBuffer())
}

export async function buildUupgsByPopulation(rows: UupgRow[], generatedAt = new Date()): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.created = generatedAt

  const ws = wb.addWorksheet('Population', { views: [{ state: 'frozen', ySplit: 4 }] })
  ws.columns = [{ width: 40 }, { width: 30 }, { width: 30 }, { width: 22 }, { width: 10 }]
  ws.getCell('A1').value = 'DOXA UUPGs by Estimated Population'
  ws.getCell('A1').font = { bold: true, size: 14 }
  ws.getCell('A2').value = dateLine(generatedAt)

  const header = ws.getRow(4)
  header.values = ['People group', 'Country or territory', 'WAGF region', 'Estimated population', 'PEID']
  styleHeader(header)

  for (const row of rows) {
    const peid = Number(row.metadata?.imb_peid)
    ws.addRow([
      row.name,
      cell(row, 'country_code'),
      cell(row, 'doxa_wagf_region'),
      row.population === null ? null : Number(row.population),
      Number.isFinite(peid) && peid > 0 ? peid : null
    ])
  }
  ws.getColumn(4).numFmt = '#,##0'
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: 5 } }

  return Buffer.from(await wb.xlsx.writeBuffer())
}

export interface UupgSpreadsheetResult {
  count: number
  urls: string[]
}

/** Build both spreadsheets from the database and replace the published copies. */
export async function publishUupgSpreadsheets(): Promise<UupgSpreadsheetResult> {
  const rows = await getUupgs()
  const siteUrl = useRuntimeConfig().public.siteUrl || 'http://localhost:3000'
  const generatedAt = new Date()

  const [full, byPopulation] = await Promise.all([
    buildUupgFullList(rows, siteUrl, generatedAt),
    buildUupgsByPopulation(rows, generatedAt)
  ])
  const urls = await Promise.all([
    uploadPublicFile(UUPG_FULL_LIST_KEY, full, XLSX_TYPE, CACHE_CONTROL),
    uploadPublicFile(UUPG_BY_POPULATION_KEY, byPopulation, XLSX_TYPE, CACHE_CONTROL)
  ])
  return { count: rows.length, urls }
}

// Changes that land close together (a batch of report approvals, a CSV
// import, the IMB sync) share one rebuild.
const REBUILD_DELAY_MS = 2 * 60 * 1000
let rebuildTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Rebuild the spreadsheets a couple of minutes after a change to which groups
 * they list or what they show. Each server instance debounces on its own; two
 * instances rebuilding the same files is harmless.
 */
export function requestUupgSpreadsheetRebuild(): void {
  if (process.env.VITEST || !process.env.S3_PUBLIC_BUCKET) return
  if (rebuildTimer) clearTimeout(rebuildTimer)
  rebuildTimer = setTimeout(() => {
    rebuildTimer = null
    publishUupgSpreadsheets()
      .then(({ count }) => console.log(`✅ UUPG spreadsheets rebuilt after a change (${count} groups)`))
      .catch((error: any) => console.error('❌ Failed to rebuild UUPG spreadsheets after a change:', error.message))
  }, REBUILD_DELAY_MS)
  rebuildTimer.unref?.()
}
