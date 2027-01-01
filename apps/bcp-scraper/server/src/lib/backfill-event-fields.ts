// ============================================================
// backfill-event-fields — re-read the source payload for events
// already in meta_events and fill the columns ingest used to drop.
//
// Needed once because scrape.ts kept only dates.end, so every event
// scraped before 2026-08-06 has no duration and therefore cannot be
// classified. Importable (Rule 4); scripts/backfill-event-fields.ts
// is the CLI wrapper.
// ============================================================

import type { Db } from '@tabletop-tools/db'
import { classifyMetaEvent } from '@tabletop-tools/server-core'
import { sql } from 'drizzle-orm'

import { BcpApiClient } from './bcp-api'

export interface BackfillOptions {
  /** Re-fetch events that already have start_date. Default false. */
  force?: boolean
  /** Stop after this many events. Unbounded when omitted. */
  limit?: number
  onProgress?: (done: number, total: number) => void
}

export interface BackfillResult {
  considered: number
  updated: number
  excluded: number
  /** Events whose payload could not be fetched. They keep is_excluded = 0. */
  failed: Array<{ sourceId: string; name: string; error: string }>
}

interface PendingEvent {
  id: string
  name: string
  source_id: string
}

/**
 * Fetch each BCP event's full payload and write the scalar columns plus the
 * derived exclusion flag.
 *
 * A fetch failure never excludes: three events failed during the probe and one
 * was a 423-game major, and the failures were not even stable between runs.
 * Leaving those rows included is the safe direction — a league that sneaks in
 * is visible in the data, a major silently dropped is not.
 */
export async function backfillEventFields(
  db: Db,
  token: string,
  opts: BackfillOptions = {},
): Promise<BackfillResult> {
  const api = new BcpApiClient(token)

  const rows = (await db.all(sql`
    SELECT id, name, source_id
    FROM meta_events
    WHERE source = 'bcp'
      AND source_id IS NOT NULL
      ${opts.force ? sql`` : sql`AND start_date IS NULL`}
    ORDER BY date DESC
    ${opts.limit ? sql`LIMIT ${opts.limit}` : sql``}
  `)) as PendingEvent[]

  const result: BackfillResult = { considered: rows.length, updated: 0, excluded: 0, failed: [] }

  for (const [i, row] of rows.entries()) {
    try {
      const ev = await api.getEvent(row.source_id)

      const startDate = new Date(ev.startDate).getTime()
      const endDate = new Date(ev.endDate).getTime()
      const classification = classifyMetaEvent({
        name: ev.name,
        startDate: Number.isFinite(startDate) ? startDate : null,
        endDate,
        isOnline: ev.isOnline,
      })

      await db.run(sql`
        UPDATE meta_events SET
          start_date = ${Number.isFinite(startDate) ? startDate : null},
          end_date = ${Number.isFinite(endDate) ? endDate : null},
          is_excluded = ${classification.excluded ? 1 : 0},
          exclusion_reason = ${classification.reason},
          is_online = ${boolCol(ev.isOnline)},
          is_team_event = ${boolCol(ev.isTeamEvent)},
          gwo_event = ${boolCol(ev.gwoEvent)},
          pairing_style = ${ev.pairingStyle},
          current_round = ${ev.currentRound},
          status_started = ${boolCol(ev.statusStarted)},
          status_ended = ${boolCol(ev.statusEnded)},
          players_checked_in = ${ev.playersCheckedIn},
          players_active = ${ev.playersActive},
          players_dropped = ${ev.playersDropped},
          external_url = ${ev.externalUrl},
          scorecard_id = ${ev.scorecardId},
          owner_name = ${ev.ownerName},
          source_created_at = ${ev.sourceCreatedAt},
          source_updated_at = ${ev.sourceUpdatedAt}
        WHERE id = ${row.id}
      `)

      result.updated++
      if (classification.excluded) result.excluded++
    } catch (err) {
      result.failed.push({ sourceId: row.source_id, name: row.name, error: String(err) })
    }
    opts.onProgress?.(i + 1, rows.length)
  }

  return result
}

/** SQLite has no boolean; null must stay null rather than collapsing to 0. */
function boolCol(v: boolean | null | undefined): number | null {
  if (v === null || v === undefined) return null
  return v ? 1 : 0
}
