// ============================================================
// meta-event-classify — decide whether a scraped event belongs in
// the meta, from fields BCP actually sends.
//
// One definition, called from both ingest (scrape.ts) and the
// backfill, so the stored meta_events.is_excluded flag can never
// disagree with the rule that produced it (Rule 4).
// ============================================================

const MS_PER_DAY = 86_400_000

/**
 * Events running longer than this are leagues, not tournaments.
 *
 * Measured across all 403 scraped BCP events: the longest real
 * tournament is LVO 2025 at 3.4 days and the shortest league is 30.3
 * days, with nothing at all in between. Any threshold from 5 to 30
 * gives identical results — this one sits in the middle of a 27-day
 * empty band rather than on a boundary.
 */
export const LONG_EVENT_DAYS = 7

/**
 * Rescues online events whose name says tournament.
 *
 * Online GTs run for weeks because games are played asynchronously,
 * so duration cannot tell "Wargamers Welcome Global Online GT" (40
 * days, 384 games) from "Art of War TTS League Season 1" (48 days,
 * 259 games). Both run 5 rounds; every structural field is identical.
 * The name is the only signal there is.
 *
 * \b on GT so it does not fire inside another word.
 */
const ONLINE_TOURNAMENT_NAME = /\bGT\b|grand tournament/i

export interface MetaEventClassifyInput {
  name: string
  /** dates.start, epoch ms. Null when the source never gave us one. */
  startDate: number | null
  /** dates.end, epoch ms — the value meta_events.date already holds. */
  endDate: number
  /** BCP's isOnlineEvent. Null when unknown. */
  isOnline: boolean | null
}

export type MetaEventExclusionReason = 'long_duration'

export interface MetaEventClassification {
  excluded: boolean
  reason: MetaEventExclusionReason | null
  /** Null when it could not be computed — never treated as zero. */
  durationDays: number | null
}

/**
 * Classify one event. Never excludes on missing or nonsensical dates:
 * three events failed to fetch during the probe and one of them was a
 * 423-game major, so "unknown duration" must mean "keep".
 */
export function classifyMetaEvent(input: MetaEventClassifyInput): MetaEventClassification {
  const { name, startDate, endDate, isOnline } = input

  if (startDate == null || !Number.isFinite(startDate) || !Number.isFinite(endDate)) {
    return { excluded: false, reason: null, durationDays: null }
  }

  const durationDays = (endDate - startDate) / MS_PER_DAY
  if (durationDays < 0) {
    return { excluded: false, reason: null, durationDays: null }
  }

  if (durationDays <= LONG_EVENT_DAYS) {
    return { excluded: false, reason: null, durationDays }
  }

  if (isOnline === true && ONLINE_TOURNAMENT_NAME.test(name)) {
    return { excluded: false, reason: null, durationDays }
  }

  return { excluded: true, reason: 'long_duration', durationDays }
}
