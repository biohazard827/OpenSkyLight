import { and, eq, inArray, isNull } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { calendars, events, mealSlots } from '../db/schema'
import { parseIcsFeed, type IcsMappedEvent } from './icsMap'
import { parseMealTag } from './mealTags'
import { syncFeedPeople } from './feedPeople'
import { uuidv7 } from '@shared/uuid'
import { isoUtc } from '@shared/dates'
import type { MealSlotKind } from '@shared/types'

type CalendarRow = typeof calendars.$inferSelect

export function createIcsSync(deps: { db: AppDb; deviceTz: () => string }) {
  const { db } = deps

  function addFeed(input: { url: string; name: string; color: string }): CalendarRow {
    const id = uuidv7()
    db.insert(calendars)
      .values({
        id,
        provider: 'ics',
        icsUrl: input.url,
        name: input.name,
        color: input.color,
        readOnly: true,
        visible: true
      })
      .run()
    const [row] = db.select().from(calendars).where(eq(calendars.id, id)).all()
    return row
  }

  /** Refresh one feed. Returns true if local data changed. */
  async function pullFeed(cal: CalendarRow): Promise<boolean> {
    if (!cal.icsUrl) return false
    const headers: Record<string, string> = {}
    if (cal.icsEtag) headers['If-None-Match'] = cal.icsEtag
    if (cal.icsLastModified) headers['If-Modified-Since'] = cal.icsLastModified

    const res = await fetch(cal.icsUrl, { headers })
    if (res.status === 304) {
      db.update(calendars).set({ lastSyncedAt: isoUtc(DateTime.utc()), syncError: null }).where(eq(calendars.id, cal.id)).run()
      return false
    }
    if (!res.ok) throw new Error(`Feed returned HTTP ${res.status}`)
    const text = await res.text()
    const mapped = parseIcsFeed(text, deps.deviceTz())
    const changed = applyFeed(cal, mapped)

    db.update(calendars)
      .set({
        icsEtag: res.headers.get('etag'),
        icsLastModified: res.headers.get('last-modified'),
        lastSyncedAt: isoUtc(DateTime.utc()),
        syncError: null
      })
      .where(eq(calendars.id, cal.id))
      .run()
    return changed
  }

  function applyFeed(cal: CalendarRow, allMapped: IcsMappedEvent[]): boolean {
    let changed = false
    const now = isoUtc(DateTime.utc())
    // Tagged one-off events ("DINNER: tacos") become meals, not calendar events.
    // Recurring or overridden ones stay regular events.
    const mapped: IcsMappedEvent[] = []
    const mealEvents: { date: string; slot: MealSlotKind; text: string }[] = []
    for (const m of allMapped) {
      const tag = m.rrule || m.recurrenceId || m.status === 'cancelled' ? null : parseMealTag(m.title)
      const date = tag ? DateTime.fromISO(m.startAt, { zone: 'utc' }).setZone(m.tz).toISODate() : null
      if (tag && date) mealEvents.push({ date, ...tag })
      else mapped.push(m)
    }
    db.transaction((tx) => {
      if (applyMeals(tx, cal, mealEvents)) changed = true
      const existingRows = tx
        .select()
        .from(events)
        .where(and(eq(events.calendarId, cal.id), isNull(events.deletedAt)))
        .all()
      const byKey = new Map(existingRows.map((r) => [`${r.icalUid}|${r.originalStartAt ?? ''}`, r]))
      const masterIdByUid = new Map(
        existingRows.filter((r) => !r.recurringEventId).map((r) => [r.icalUid!, r.id])
      )
      const seen = new Set<string>()

      const masters = mapped.filter((m) => !m.recurrenceId && m.status !== 'cancelled')
      const exceptions = mapped.filter((m) => m.recurrenceId)

      const upsert = (m: IcsMappedEvent, recurringLocalId: string | null): void => {
        const key = `${m.uid}|${m.recurrenceId ?? ''}`
        seen.add(key)
        const existing = byKey.get(key)
        const fields = {
          title: m.title,
          description: m.description,
          location: m.location,
          startAt: m.startAt,
          endAt: m.endAt,
          tz: m.tz,
          allDay: m.allDay,
          rrule: m.rrule,
          exdates: m.exdates.length > 0 ? JSON.stringify(m.exdates) : null,
          rdates: m.rdates.length > 0 ? JSON.stringify(m.rdates) : null,
          status: m.status,
          recurringEventId: recurringLocalId,
          originalStartAt: m.recurrenceId,
          updatedAt: now
        }
        if (existing) {
          tx.update(events).set(fields).where(eq(events.id, existing.id)).run()
        } else {
          const id = uuidv7()
          tx.insert(events).values({ id, calendarId: cal.id, icalUid: m.uid, createdAt: now, ...fields }).run()
          if (!m.recurrenceId) masterIdByUid.set(m.uid, id)
        }
        changed = true
      }

      for (const m of masters) upsert(m, null)
      for (const m of exceptions) {
        const masterId = masterIdByUid.get(m.uid)
        if (masterId) upsert(m, masterId)
      }

      // tombstone rows that disappeared from the feed
      const stale = existingRows.filter((r) => !seen.has(`${r.icalUid}|${r.originalStartAt ?? ''}`))
      if (stale.length > 0) {
        tx.update(events).set({ deletedAt: now }).where(inArray(events.id, stale.map((r) => r.id))).run()
        changed = true
      }
      const [fresh] = tx.select({ personId: calendars.personId }).from(calendars).where(eq(calendars.id, cal.id)).all()
      syncFeedPeople(tx, cal.id, fresh?.personId ?? null)
    })
    return changed
  }

  /**
   * Sync this feed's tagged meals into meal_slots. Hand-entered meals and meals
   * claimed by another feed are never overwritten; this feed's own meals that
   * left the feed are removed.
   */
  function applyMeals(
    tx: Pick<AppDb, 'select' | 'insert' | 'update' | 'delete'>,
    cal: CalendarRow,
    wanted: { date: string; slot: MealSlotKind; text: string }[]
  ): boolean {
    let changed = false
    const want = new Map<string, { date: string; slot: MealSlotKind; text: string }>()
    for (const w of wanted) {
      const key = `${w.date}|${w.slot}`
      if (!want.has(key)) want.set(key, w)
    }
    const existing = tx.select().from(mealSlots).all()
    const byKey = new Map(existing.map((r) => [`${r.date}|${r.slot}`, r]))

    for (const r of existing) {
      if (r.sourceCalendarId === cal.id && !want.has(`${r.date}|${r.slot}`)) {
        tx.delete(mealSlots).where(eq(mealSlots.id, r.id)).run()
        changed = true
      }
    }
    for (const [key, w] of want) {
      const row = byKey.get(key)
      if (!row) {
        tx.insert(mealSlots)
          .values({ id: uuidv7(), date: w.date, slot: w.slot, freeText: w.text, sourceCalendarId: cal.id })
          .run()
        changed = true
      } else if (row.sourceCalendarId === cal.id && row.freeText !== w.text) {
        tx.update(mealSlots).set({ freeText: w.text }).where(eq(mealSlots.id, row.id)).run()
        changed = true
      }
    }
    return changed
  }

  return { addFeed, pullFeed }
}

export type IcsSync = ReturnType<typeof createIcsSync>
