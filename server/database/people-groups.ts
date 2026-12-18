import type { Sql } from 'postgres'
import { getSql } from './db'
import { buildSet } from './sql-helpers'
import { roleService } from './roles'
import { peopleGroupAccessService } from './people-group-access'
import { tableColumnFields } from '~/utils/people-group-fields'
import { requestUupgSpreadsheetRebuild } from '../utils/app/uupg-spreadsheets'

export interface PeopleGroup {
  id: number
  joshua_project_id: string | null
  name: string
  slug: string | null
  image_url: string | null
  metadata: Record<string, any> | null
  random_order: number | null
  people_praying: number
  daily_prayer_duration: number
  country_code: string | null
  region: string | null
  latitude: number | null
  longitude: number | null
  population: number | null
  evangelical_pct: number | null
  status: string | null
  engagement_status: string | null
  primary_religion: string | null
  primary_language: string | null
  descriptions: Record<string, string> | null
  tags: string[]
  created_at: string
  updated_at: string
}

export interface CreatePeopleGroupData {
  name: string
  slug?: string
  image_url?: string | null
  metadata?: Record<string, any> | null
  descriptions?: Record<string, string> | null
  tags?: string[]
  country_code?: string | null
  region?: string | null
  latitude?: number | null
  longitude?: number | null
  population?: number | null
  status?: string | null
  engagement_status?: string | null
  primary_religion?: string | null
  primary_language?: string | null
  joshua_project_id?: string | null
}

export interface UpdatePeopleGroupData {
  joshua_project_id?: string | null
  name?: string
  slug?: string
  image_url?: string | null
  metadata?: Record<string, any> | null
  mergeMetadata?: boolean
  people_praying?: number
  daily_prayer_duration?: number
  country_code?: string | null
  region?: string | null
  latitude?: number | null
  longitude?: number | null
  population?: number | null
  evangelical_pct?: number | null
  status?: string | null
  engagement_status?: string | null
  primary_religion?: string | null
  primary_language?: string | null
  descriptions?: Record<string, string> | null
  tags?: string[]
}

/** Asks the resource pipeline to rebuild the prayer-card bundles without an archived group; the pipeline clears it. */
export const BUNDLE_REMOVAL_TAG = 'needs:bundle-removal'

/**
 * The tags a status change leaves a group with: archiving requests its removal from
 * the bundles, and reactivating withdraws a request the pipeline has not acted on.
 */
function tagsForStatusChange(current: string[], from: string | null, to: string | null): string[] {
  if (to === 'archived' && from !== 'archived') {
    return current.includes(BUNDLE_REMOVAL_TAG) ? current : [...current, BUNDLE_REMOVAL_TAG]
  }
  if (from === 'archived' && to !== 'archived') {
    return current.filter(t => t !== BUNDLE_REMOVAL_TAG)
  }
  return current
}

function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const v of input) {
    if (typeof v !== 'string') continue
    const t = v.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

/** Update keys that never change what the UUPG spreadsheets show. */
const NON_SPREADSHEET_KEYS = new Set(['people_praying', 'daily_prayer_duration', 'tags', 'image_url', 'descriptions'])

export class PeopleGroupService {
  private sql = getSql()

  async createPeopleGroup(data: CreatePeopleGroupData): Promise<PeopleGroup> {
    const {
      name,
      slug = null,
      image_url = null,
      metadata = null,
      descriptions = null,
      tags,
      country_code = null,
      region = null,
      latitude = null,
      longitude = null,
      population = null,
      status = null,
      engagement_status = null,
      primary_religion = null,
      primary_language = null,
      joshua_project_id = null,
    } = data

    const tagsArr = normalizeTags(tags)

    // random_order is the group's slot in the daily people-group rotation:
    // the next free number. Concurrent creates can collide on the unique
    // index, in which case the insert is retried.
    for (let attempt = 1; ; attempt++) {
      try {
        const [row] = await this.sql`
          INSERT INTO people_groups (
            name, slug, image_url, metadata, descriptions, tags,
            country_code, region, latitude, longitude, population,
            status, engagement_status, primary_religion, primary_language,
            joshua_project_id, random_order
          )
          VALUES (
            ${name},
            ${slug},
            ${image_url},
            ${metadata ? this.sql.json(metadata) : null},
            ${descriptions ? this.sql.json(descriptions) : null},
            ${this.sql.json(tagsArr)},
            ${country_code},
            ${region},
            ${latitude},
            ${longitude},
            ${population},
            ${status},
            ${engagement_status},
            ${primary_religion},
            ${primary_language},
            ${joshua_project_id},
            (SELECT COALESCE(MAX(random_order), 0) + 1 FROM people_groups)
          )
          RETURNING *
        `
        requestUupgSpreadsheetRebuild()
        return row as PeopleGroup
      } catch (error: any) {
        if (error.code === '23505' && error.constraint_name === 'idx_people_groups_random_order' && attempt < 3) continue
        throw error
      }
    }
  }

  async getPeopleGroupById(id: number): Promise<PeopleGroup | null> {
    const [row] = await this.sql`SELECT * FROM people_groups WHERE id = ${id}`
    return (row as PeopleGroup) || null
  }

  /**
   * How many groups take part in the daily rotation.
   */
  async countRotationPeopleGroups(): Promise<number> {
    const [result] = await this.sql`
      SELECT COUNT(*) as count FROM people_groups WHERE random_order IS NOT NULL
    `
    return Number(result?.count)
  }

  /**
   * The group at a zero-based position in the rotation: the groups that have a
   * random_order, in that order. Positions are contiguous whatever the slot
   * numbers are, so a gap left by a deleted group cannot become a day with no
   * people group.
   */
  async getPeopleGroupByRotationPosition(position: number): Promise<PeopleGroup | null> {
    const [row] = await this.sql`
      SELECT * FROM people_groups
      WHERE random_order IS NOT NULL
      ORDER BY random_order
      OFFSET ${position}
      LIMIT 1
    `
    return (row as PeopleGroup) || null
  }

  async getPeopleGroupBySlug(slug: string): Promise<PeopleGroup | null> {
    const [row] = await this.sql`SELECT * FROM people_groups WHERE slug = ${slug}`
    return (row as PeopleGroup) || null
  }

  async getAllPeopleGroups(options?: {
    search?: string
    limit?: number
    offset?: number
    ids?: number[]
    // Also match the IMB alternate names (metadata.imb_alternate_name), so a
    // group renamed by IMB is still findable under its other names.
    searchAlternateNames?: boolean
  }): Promise<PeopleGroup[]> {
    const search = options?.search ? `%${options.search}%` : null
    const limit = options?.limit || null
    const offset = options?.offset || null
    const ids = options?.ids

    const conditions = []
    if (search) {
      conditions.push(
        options?.searchAlternateNames
          ? this.sql`(name ILIKE ${search} OR metadata->>'imb_alternate_name' ILIKE ${search})`
          : this.sql`name ILIKE ${search}`
      )
    }
    if (ids) conditions.push(this.sql`id IN ${this.sql(ids)}`)

    const where = conditions.length > 0
      ? this.sql`WHERE ${conditions.reduce((a, b) => this.sql`${a} AND ${b}`)}`
      : this.sql``

    if (limit) {
      return await this.sql`
        SELECT * FROM people_groups ${where}
        ORDER BY name
        LIMIT ${limit} OFFSET ${offset || 0}
      `
    }
    return await this.sql`SELECT * FROM people_groups ${where} ORDER BY name`
  }

  async updatePeopleGroup(id: number, data: UpdatePeopleGroupData): Promise<PeopleGroup | null> {
    const peopleGroup = await this.getPeopleGroupById(id)
    if (!peopleGroup) return null

    if (data.slug !== undefined) {
      if (!(await this.isSlugUnique(data.slug, id))) {
        throw new Error('Slug already exists')
      }
    }

    const fields: ReturnType<typeof this.sql>[] = []

    // Table column fields from field definitions
    for (const field of tableColumnFields) {
      const value = (data as any)[field.key]
      if (value === undefined) continue
      if (field.key === 'descriptions') {
        const desc = typeof value === 'string' ? JSON.parse(value) : value
        fields.push(this.sql`descriptions = ${this.sql.json(desc)}`)
      } else {
        fields.push(this.sql`${this.sql(field.key)} = ${value}`)
      }
    }

    // Non-field-definition columns (managed by other code paths)
    if (data.slug !== undefined) fields.push(this.sql`slug = ${data.slug}`)
    if (data.metadata !== undefined) {
      if (data.mergeMetadata && data.metadata) {
        fields.push(this.sql`metadata = COALESCE(metadata, '{}'::jsonb) || ${this.sql.json(data.metadata)}`)
      } else {
        fields.push(this.sql`metadata = ${data.metadata ? this.sql.json(data.metadata) : null}`)
      }
    }
    if (data.people_praying !== undefined) fields.push(this.sql`people_praying = ${data.people_praying}`)
    if (data.daily_prayer_duration !== undefined) fields.push(this.sql`daily_prayer_duration = ${data.daily_prayer_duration}`)
    const statusChanges = data.status !== undefined && data.status !== peopleGroup.status
    if (data.tags !== undefined || statusChanges) {
      let tagsArr = normalizeTags(data.tags !== undefined ? data.tags : peopleGroup.tags)
      if (statusChanges) tagsArr = tagsForStatusChange(tagsArr, peopleGroup.status, data.status ?? null)
      fields.push(this.sql`tags = ${this.sql.json(tagsArr)}`)
    }

    if (fields.length === 0) return peopleGroup

    fields.push(this.sql`updated_at = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`)

    try {
      await this.sql`UPDATE people_groups SET ${buildSet(this.sql, fields)} WHERE id = ${id}`
      // Prayer counts and similar bookkeeping don't change the UUPG spreadsheets.
      if (Object.keys(data).some((key) => !NON_SPREADSHEET_KEYS.has(key))) requestUupgSpreadsheetRebuild()
      return this.getPeopleGroupById(id)
    } catch (error: any) {
      if (error.code === '23505') {
        throw new Error('A people group with this slug already exists')
      }
      throw error
    }
  }

  async deletePeopleGroup(id: number): Promise<boolean> {
    const result = await this.sql`DELETE FROM people_groups WHERE id = ${id}`
    if (result.count > 0) requestUupgSpreadsheetRebuild()
    return result.count > 0
  }

  async countPeopleGroups(search?: string, ids?: number[]): Promise<number> {
    const conditions = []
    if (search) conditions.push(this.sql`name ILIKE ${`%${search}%`}`)
    if (ids) conditions.push(this.sql`id IN ${this.sql(ids)}`)

    const where = conditions.length > 0
      ? this.sql`WHERE ${conditions.reduce((a, b) => this.sql`${a} AND ${b}`)}`
      : this.sql``

    const [result] = await this.sql`SELECT COUNT(*) as count FROM people_groups ${where}`
    return Number(result?.count)
  }

  generateSlug(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/[\s_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }

  async isSlugUnique(slug: string, excludeId?: number): Promise<boolean> {
    if (excludeId) {
      const [result] = await this.sql`SELECT id FROM people_groups WHERE slug = ${slug} AND id != ${excludeId}`
      return !result
    }
    const [result] = await this.sql`SELECT id FROM people_groups WHERE slug = ${slug}`
    return !result
  }

  async generateUniqueSlug(name: string, excludeId?: number): Promise<string> {
    let slug = this.generateSlug(name)
    let counter = 1

    while (!(await this.isSlugUnique(slug, excludeId))) {
      slug = `${this.generateSlug(name)}-${counter}`
      counter++
    }

    return slug
  }

  async userCanAccessPeopleGroup(userId: string, peopleGroupId: number): Promise<boolean> {
    const scoped = await roleService.isPermissionScoped(userId, 'people_groups.view')
    if (!scoped) return true
    return await peopleGroupAccessService.userHasAccess(userId, peopleGroupId)
  }

  async getRemainingUnadoptedCount(): Promise<number> {
    const [[totalRow], [adoptedRow]] = await Promise.all([
      this.sql`SELECT COUNT(*) as count FROM people_groups`,
      this.sql`SELECT COUNT(DISTINCT people_group_id) as count FROM people_group_adoptions WHERE status = 'active'`,
    ])
    return Number(totalRow?.count) - Number(adoptedRow?.count)
  }

  async getPeopleGroupsForUser(userId: string): Promise<PeopleGroup[]> {
    const scoped = await roleService.isPermissionScoped(userId, 'people_groups.view')
    if (!scoped) return this.getAllPeopleGroups()

    const peopleGroupIds = await peopleGroupAccessService.getUserPeopleGroups(userId)
    if (peopleGroupIds.length === 0) return []

    return await this.sql`
      SELECT * FROM people_groups
      WHERE id IN ${this.sql(peopleGroupIds)}
      ORDER BY name
    `
  }
}

export const peopleGroupService = new PeopleGroupService()
