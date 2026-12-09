import type { MealSlotKind } from '@shared/types'

/** Calendar events titled "DINNER: tacos" (etc.) are imported as meals instead of events. */
const MEAL_TAG = /^\s*(breakfast|lunch|dinner|snack)\s*:\s*(\S[\s\S]*?)\s*$/i

export function parseMealTag(title: string): { slot: MealSlotKind; text: string } | null {
  const m = MEAL_TAG.exec(title)
  if (!m) return null
  return { slot: m[1].toLowerCase() as MealSlotKind, text: m[2] }
}
