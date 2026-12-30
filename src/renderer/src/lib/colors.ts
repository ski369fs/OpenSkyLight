import type { CalendarDto, OccurrenceDto, PersonDto } from '@shared/types'

/** Primary display color for an occurrence: Google event/calendar, otherwise first assigned person's color, else its calendar's. */
export function occurrenceColor(
  occ: OccurrenceDto,
  peopleById: Map<string, PersonDto>,
  calendarsById: Map<string, CalendarDto>
): string {
  if (occ.calendarColor) return occ.calendarColor
  for (const pid of occ.personIds) {
    const person = peopleById.get(pid)
    if (person) return person.color
  }
  return calendarsById.get(occ.calendarId)?.color ?? '#8a8378'
}

export function visibleWithFilters(occ: OccurrenceDto, hiddenPeople: string[]): boolean {
  if (occ.personIds.length === 0) return true
  return occ.personIds.some((id) => !hiddenPeople.includes(id))
}
