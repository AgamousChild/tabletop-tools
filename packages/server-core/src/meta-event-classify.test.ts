import { describe, expect, it } from 'vitest'

import {
  classifyMetaEvent,
  LONG_EVENT_DAYS,
  type MetaEventClassifyInput,
} from './meta-event-classify'

const DAY = 86_400_000
const START = Date.parse('2026-07-01T00:00:00Z')

function ev(over: Partial<MetaEventClassifyInput> = {}): MetaEventClassifyInput {
  return {
    name: 'Some GT',
    startDate: START,
    endDate: START + 1.5 * DAY,
    isOnline: false,
    ...over,
  }
}

// ============================================================
// The separation these tests encode was measured, not guessed:
// a probe of all 403 scraped BCP events found the longest real
// tournament at 3.4 days (LVO 2025) and the shortest league at
// 30.3 days, with ZERO events in between. The 7-day threshold sits
// in a 27-day empty band, so it is not a tuned number.
//
// Every other candidate field was flat and is deliberately not
// used here: format.leagueEvent is `false` on all 400 events that
// fetched (including "TAGS 40K League, Season 2", 178 days),
// gwoEvent splits 7 long / 64 short, and sponsored / doublesEvent /
// boardGameEvent / pairingStyle are constant.
// ============================================================

describe('classifyMetaEvent — duration is the separator', () => {
  it('keeps a normal two-day GT', () => {
    expect(classifyMetaEvent(ev({ endDate: START + 1.5 * DAY }))).toEqual({
      excluded: false,
      reason: null,
      durationDays: 1.5,
    })
  })

  it('keeps a single-day event', () => {
    const r = classifyMetaEvent(ev({ endDate: START + 0.5 * DAY }))
    expect(r.excluded).toBe(false)
    expect(r.durationDays).toBe(0.5)
  })

  it('keeps the longest real event measured (LVO 2025, 3.4 days)', () => {
    expect(
      classifyMetaEvent(ev({ name: 'LVO 2025 Warhammer 40k Champs', endDate: START + 3.4 * DAY }))
        .excluded,
    ).toBe(false)
  })

  it('excludes a six-month league', () => {
    expect(
      classifyMetaEvent(ev({ name: 'Leodis Competitive League', endDate: START + 181.3 * DAY })),
    ).toEqual({ excluded: true, reason: 'long_duration', durationDays: 181.3 })
  })

  it('excludes the shortest league measured (30.3 days)', () => {
    expect(
      classifyMetaEvent(ev({ endDate: START + 30.3 * DAY, name: 'PAGE5 - BATTLES' })).excluded,
    ).toBe(true)
  })

  it('treats the threshold as exclusive — exactly 7 days is kept', () => {
    expect(classifyMetaEvent(ev({ endDate: START + LONG_EVENT_DAYS * DAY })).excluded).toBe(false)
  })

  it('excludes just past the threshold', () => {
    expect(classifyMetaEvent(ev({ endDate: START + (LONG_EVENT_DAYS + 0.1) * DAY })).excluded).toBe(
      true,
    )
  })
})

describe('classifyMetaEvent — online GTs are rescued, online leagues are not', () => {
  // No structural field separates these two: both run 5 rounds over 40-48
  // days with 384 and 259 games respectively. The name is the only signal,
  // which is why the rescue is a name match and why it is scoped to online
  // events rather than applied everywhere.
  it('keeps a long online event named GT', () => {
    const r = classifyMetaEvent(
      ev({ name: 'Wargamers Welcome Global Online GT', endDate: START + 40 * DAY, isOnline: true }),
    )
    expect(r).toEqual({ excluded: false, reason: null, durationDays: 40 })
  })

  it('keeps a long online event named Grand Tournament', () => {
    expect(
      classifyMetaEvent(
        ev({
          name: 'New Year, New Tourney | T5S2 Global Online Grand Tournament',
          endDate: START + 59 * DAY,
          isOnline: true,
        }),
      ).excluded,
    ).toBe(false)
  })

  it('keeps Italian 40k Virtual GT', () => {
    expect(
      classifyMetaEvent(
        ev({ name: 'Italian 40k Virtual GT', endDate: START + 41.4 * DAY, isOnline: true }),
      ).excluded,
    ).toBe(false)
  })

  it('still excludes a long online LEAGUE', () => {
    expect(
      classifyMetaEvent(
        ev({ name: 'Art of War TTS League Season 1', endDate: START + 48.3 * DAY, isOnline: true }),
      ).excluded,
    ).toBe(true)
  })

  it('still excludes the Spanish ligas', () => {
    expect(
      classifyMetaEvent(
        ev({
          name: 'Liga de Veteranos de Wargames Adictos (Primavera 2025)',
          endDate: START + 107.3 * DAY,
          isOnline: true,
        }),
      ).excluded,
    ).toBe(true)
  })

  it('does NOT rescue an offline long event that happens to say GT', () => {
    // "I GT Ciudad Real" — 30.3 days, 55 games, not flagged online.
    // The rescue is scoped to online events per Micah's "keep online GTs".
    expect(
      classifyMetaEvent(
        ev({ name: 'I GT Ciudad Real', endDate: START + 30.3 * DAY, isOnline: false }),
      ).excluded,
    ).toBe(true)
  })

  it('does not match GT inside a larger word', () => {
    expect(
      classifyMetaEvent(
        ev({
          name: 'Grimdark Breakdown 11th Escalation League',
          endDate: START + 54.4 * DAY,
          isOnline: true,
        }),
      ).excluded,
    ).toBe(true)
  })
})

describe('classifyMetaEvent — missing duration never excludes', () => {
  // Three events failed to fetch during the probe, one being "Show Me
  // Showdown Warhammer 40k Championships" with 423 games. A filter that
  // excluded on unknown duration would silently drop real majors, and the
  // fetch failures are not even stable between runs.
  it('keeps an event with no start date', () => {
    expect(classifyMetaEvent(ev({ startDate: null }))).toEqual({
      excluded: false,
      reason: null,
      durationDays: null,
    })
  })

  it('keeps an event whose start is after its end', () => {
    const r = classifyMetaEvent(ev({ startDate: START + 5 * DAY, endDate: START }))
    expect(r.excluded).toBe(false)
    expect(r.durationDays).toBe(null)
  })

  it('treats a null isOnline as not-online', () => {
    expect(
      classifyMetaEvent(ev({ name: 'Some League', endDate: START + 60 * DAY, isOnline: null }))
        .excluded,
    ).toBe(true)
  })
})
