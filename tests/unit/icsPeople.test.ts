import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type DbHandle } from '../../src/main/db/client'
import { createIcsSync } from '../../src/main/sync/icsSync'
import { createEventService } from '../../src/main/services/eventService'
import { createCalendarService } from '../../src/main/services/calendarService'
import { createPeopleService } from '../../src/main/services/peopleService'

const vevent = (uid: string, summary: string, start: string): string =>
  `BEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${summary}\r\nDTSTART;TZID=America/Chicago:${start}\r\nDTEND;TZID=America/Chicago:${start}\r\nEND:VEVENT\r\n`
const feed = (...events: string[]): string => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`

describe('ICS feeds linked to people', () => {
  let handle: DbHandle
  let current = ''

  beforeEach(() => {
    handle = openDatabase(':memory:')
    vi.stubGlobal('fetch', async () => new Response(current, { status: 200 }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows a shared event once with every linked person', async () => {
    const ics = createIcsSync({ db: handle.db, deviceTz: () => 'America/Chicago' })
    const calendars = createCalendarService(handle.db)
    const people = createPeopleService(handle.db)
    const events = createEventService(handle.db)
    const josh = people.create({ name: 'Josh', color: '#0091FF', role: 'parent' })
    const jaime = people.create({ name: 'Jaime', color: '#F76B15', role: 'parent' })
    const a = ics.addFeed({ url: 'https://example.test/a.ics', name: 'Josh Cozi', color: '#0091FF' })
    const b = ics.addFeed({ url: 'https://example.test/b.ics', name: 'Jaime Cozi', color: '#F76B15' })
    calendars.update({ id: a.id, personId: josh.id })
    calendars.update({ id: b.id, personId: jaime.id })

    current = feed(vevent('shared', 'Dog grooming', '20261216T100000'), vevent('mine', 'Dentist', '20261216T140000'))
    await ics.pullFeed(a)
    current = feed(vevent('shared', 'Dog grooming', '20261216T100000'))
    await ics.pullFeed(b)

    const occ = events.getOccurrences({ start: '2026-12-16T00:00:00Z', end: '2026-12-18T00:00:00Z' })
    const grooming = occ.filter((o) => o.title === 'Dog grooming')
    expect(grooming).toHaveLength(1)
    expect([...grooming[0].personIds].sort()).toEqual([jaime.id, josh.id].sort())
    expect(occ.find((o) => o.title === 'Dentist')?.personIds).toEqual([josh.id])
  })

  it('reassigns existing events when the feed person changes', async () => {
    const ics = createIcsSync({ db: handle.db, deviceTz: () => 'America/Chicago' })
    const calendars = createCalendarService(handle.db)
    const people = createPeopleService(handle.db)
    const events = createEventService(handle.db)
    const josh = people.create({ name: 'Josh', color: '#0091FF', role: 'parent' })
    const a = ics.addFeed({ url: 'https://example.test/a.ics', name: 'Josh Cozi', color: '#0091FF' })
    current = feed(vevent('x', 'Dentist', '20261216T140000'))
    await ics.pullFeed(a)
    const range = { start: '2026-12-16T00:00:00Z', end: '2026-12-18T00:00:00Z' }
    expect(events.getOccurrences(range)[0].personIds).toEqual([])
    calendars.update({ id: a.id, personId: josh.id })
    expect(events.getOccurrences(range)[0].personIds).toEqual([josh.id])
    calendars.update({ id: a.id, personId: null })
    expect(events.getOccurrences(range)[0].personIds).toEqual([])
  })
})
