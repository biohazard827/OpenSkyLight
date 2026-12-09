import { eq, inArray } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { eventPeople, events } from '../db/schema'

/** Make every event of an ICS feed belong to the feed's linked person (or nobody). */
export function syncFeedPeople(
  tx: Pick<AppDb, 'select' | 'insert' | 'delete'>,
  calendarId: string,
  personId: string | null
): void {
  const ids = tx.select({ id: events.id }).from(events).where(eq(events.calendarId, calendarId)).all().map((r) => r.id)
  if (ids.length === 0) return
  tx.delete(eventPeople).where(inArray(eventPeople.eventId, ids)).run()
  if (!personId) return
  for (const eventId of ids) tx.insert(eventPeople).values({ eventId, personId }).run()
}
