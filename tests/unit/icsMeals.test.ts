import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type DbHandle } from '../../src/main/db/client'
import { createIcsSync } from '../../src/main/sync/icsSync'
import { createMealsService } from '../../src/main/services/mealsService'
import { parseMealTag } from '../../src/main/sync/mealTags'

const vevent = (uid: string, summary: string, start: string, extra = ''): string =>
  `BEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${summary}\r\nDTSTART;TZID=America/Chicago:${start}\r\nDTEND;TZID=America/Chicago:${start}\r\n${extra}END:VEVENT\r\n`
const feed = (...events: string[]): string => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`

describe('parseMealTag', () => {
  it('parses tag case-insensitively and trims', () => {
    expect(parseMealTag('DINNER: Tacos')).toEqual({ slot: 'dinner', text: 'Tacos' })
    expect(parseMealTag('  snack :  fruit ')).toEqual({ slot: 'snack', text: 'fruit' })
  })
  it('ignores untagged or empty titles', () => {
    expect(parseMealTag('Dinner with Paulette')).toBeNull()
    expect(parseMealTag('LUNCH:')).toBeNull()
  })
})

describe('ICS meal tags', () => {
  let handle: DbHandle
  let current = ''

  beforeEach(() => {
    handle = openDatabase(':memory:')
    vi.stubGlobal('fetch', async () => new Response(current, { status: 200 }))
  })
  afterEach(() => vi.unstubAllGlobals())

  function addFeed(ics: ReturnType<typeof createIcsSync>, name: string) {
    return ics.addFeed({ url: `https://example.test/${name}.ics`, name, color: '#0091FF' })
  }

  it('imports tagged events as meals and not as events', async () => {
    const ics = createIcsSync({ db: handle.db, deviceTz: () => 'America/Chicago' })
    const cal = addFeed(ics, 'a')
    current = feed(
      vevent('1', 'DINNER: Tacos', '20261216T180000'),
      vevent('2', 'Dentist', '20261216T090000')
    )
    await ics.pullFeed(cal)
    const meals = createMealsService(handle.db).getRange('2026-12-16', '2026-12-16')
    expect(meals).toEqual([{ date: '2026-12-16', slot: 'dinner', text: 'Tacos' }])
    const titles = handle.sqlite.prepare('select title from events').all()
    expect(titles).toEqual([{ title: 'Dentist' }])
  })

  it('dedupes across feeds, keeps manual meals, and removes meals that leave the feed', async () => {
    const ics = createIcsSync({ db: handle.db, deviceTz: () => 'America/Chicago' })
    const meals = createMealsService(handle.db)
    const a = addFeed(ics, 'a')
    const b = addFeed(ics, 'b')
    meals.set('2026-12-17', 'lunch', 'Soup')
    current = feed(
      vevent('1', 'DINNER: Tacos', '20261216T180000'),
      vevent('3', 'LUNCH: Pizza', '20261217T120000')
    )
    await ics.pullFeed(a)
    await ics.pullFeed(b)
    expect(meals.getRange('2026-12-16', '2026-12-17')).toEqual([
      { date: '2026-12-16', slot: 'dinner', text: 'Tacos' },
      { date: '2026-12-17', slot: 'lunch', text: 'Soup' }
    ])
    current = feed()
    await ics.pullFeed(a)
    expect(meals.getRange('2026-12-16', '2026-12-17')).toEqual([
      { date: '2026-12-17', slot: 'lunch', text: 'Soup' }
    ])
  })

  it('keeps recurring tagged events as regular events', async () => {
    const ics = createIcsSync({ db: handle.db, deviceTz: () => 'America/Chicago' })
    const cal = addFeed(ics, 'a')
    current = feed(vevent('1', 'DINNER: Pizza night', '20261211T180000', 'RRULE:FREQ=WEEKLY\r\n'))
    await ics.pullFeed(cal)
    expect(createMealsService(handle.db).getRange('2026-01-01', '2027-12-31')).toEqual([])
    expect(handle.sqlite.prepare('select count(*) c from events').get()).toEqual({ c: 1 })
  })
})
