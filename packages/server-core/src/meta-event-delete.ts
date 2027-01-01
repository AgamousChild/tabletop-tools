// ============================================================
// meta-event-delete — remove an event AND everything derived from it.
//
// Deleting the rows a person thinks of as "the event" is not enough.
// meta_event_players and meta_pairings cascade off meta_events, but
// fact_game_results, the event's own meta_for frame, and that frame's
// meta_top / meta_matchup rollups do not — nothing references
// meta_events from them.
//
// scripts/delete-failed-bcp-events.ts deleted the first three and left
// the rest, which is where prod's 170 orphan frames came from: frames
// keyed on `event:{id}` for events that no longer existed, carrying
// 2,093 stale meta_top rows, still offered in the frame picker and
// impossible to ever populate.
//
// One function so no caller can forget half of it (Rule 4).
// ============================================================

import type { Db } from '@tabletop-tools/db'
import { sql } from 'drizzle-orm'

export interface DeleteMetaEventResult {
  /** False when no event with that id existed. Not an error. */
  deleted: boolean
}

/**
 * Delete one event and every artifact derived from it.
 *
 * Date-derived frames (weekend/month/quarter/year) are deliberately left
 * alone — they belong to the calendar and are shared with other events. Only
 * the event's OWN `event:{id}` frame is removed. Callers that need those
 * shared frames' figures corrected should rebuild the cube for a remaining
 * event in the same period afterwards.
 */
export async function deleteMetaEvent(db: Db, eventId: string): Promise<DeleteMetaEventResult> {
  const existing = (await db.all(
    sql`SELECT id FROM meta_events WHERE id = ${eventId} LIMIT 1`,
  )) as Array<{ id: string }>
  if (existing.length === 0) return { deleted: false }

  const frameId = `event:${eventId}`

  // Rollups first, then the frame they hang off, then the facts, then the
  // event itself — children before parents, so a failure part-way cannot
  // leave a frame pointing at a deleted event.
  await db.run(sql`DELETE FROM meta_top WHERE meta_for_id = ${frameId}`)
  await db.run(sql`DELETE FROM meta_matchup WHERE meta_for_id = ${frameId}`)
  await db.run(sql`DELETE FROM meta_for WHERE id = ${frameId}`)
  await db.run(sql`DELETE FROM fact_game_results WHERE event_id = ${eventId}`)

  // meta_event_players and meta_pairings are ON DELETE CASCADE off this.
  await db.run(sql`DELETE FROM meta_events WHERE id = ${eventId}`)

  return { deleted: true }
}
