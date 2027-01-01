import { createClient } from '@libsql/client'
import { createDbFromClient } from '@tabletop-tools/db'
import { applyTestSchema, seedReferenceDims } from '@tabletop-tools/db/src/test-schema'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { buildCubeForEvents } from './meta-cube'
import { deleteMetaEvent } from './meta-event-delete'

/**
 * Deleting an event has to take its derived artifacts with it.
 *
 * scripts/delete-failed-bcp-events.ts removed meta_event_players, meta_pairings
 * and meta_events, and left the Event frame, its rollups and its fact rows
 * behind. That produced 170 orphan frames in prod carrying 2,093 meta_top rows
 * — frames pointing at events that no longer exist, still offered in the
 * picker, and impossible to ever populate.
 */
const EVENT_DAY = Date.UTC(2026, 6, 15)

let client: ReturnType<typeof createClient>
let db: ReturnType<typeof createDbFromClient>

async function count(table: string, where: string): Promise<number> {
  const rows = (await db.all(sql.raw(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`))) as Array<{
    n: number
  }>
  return Number(rows[0]!.n)
}

beforeEach(async () => {
  client = createClient({ url: ':memory:' })
  db = createDbFromClient(client)
  await applyTestSchema(client)
  await seedReferenceDims(client)

  await client.executeMultiple(`
    INSERT INTO dim_faction VALUES ('necrons','Necrons','xenos');
    INSERT INTO meta_events
      (id, name, date, start_date, end_date, format, player_count, source, source_id, imported_at)
      VALUES ('ev-1','Doomed Open',${EVENT_DAY},${EVENT_DAY},${EVENT_DAY + 86400000},
              'GT',2,'bcp','doomed',${EVENT_DAY});
    INSERT INTO meta_event_players
      (id, event_id, player_name, faction_id, placement, wins, losses, draws)
      VALUES ('p1','ev-1','A','necrons',1,1,0,0), ('p2','ev-1','B','necrons',2,0,1,0);
    INSERT INTO meta_pairings
      (id, event_id, round, player1_id, player2_id, player1_score, player2_score, result)
      VALUES ('pr1','ev-1',1,'p1','p2',90,50,'p1');
  `)
  await buildCubeForEvents(db, ['ev-1'])
})

describe('deleteMetaEvent', () => {
  it('leaves nothing behind in any derived table', async () => {
    // Guard: the fixture must actually have produced derived rows, or this
    // test would pass against a no-op.
    expect(await count('meta_for', `id = 'event:ev-1'`)).toBe(1)
    expect(await count('fact_game_results', `event_id = 'ev-1'`)).toBeGreaterThan(0)
    expect(await count('meta_top', `meta_for_id = 'event:ev-1'`)).toBeGreaterThan(0)

    const result = await deleteMetaEvent(db, 'ev-1')
    expect(result.deleted).toBe(true)

    expect(await count('meta_events', `id = 'ev-1'`)).toBe(0)
    expect(await count('meta_event_players', `event_id = 'ev-1'`)).toBe(0)
    expect(await count('meta_pairings', `event_id = 'ev-1'`)).toBe(0)
    expect(await count('fact_game_results', `event_id = 'ev-1'`)).toBe(0)
    expect(await count('meta_for', `id = 'event:ev-1'`)).toBe(0)
    expect(await count('meta_top', `meta_for_id = 'event:ev-1'`)).toBe(0)
    expect(await count('meta_matchup', `meta_for_id = 'event:ev-1'`)).toBe(0)
  })

  it('reports not-deleted for an unknown event rather than throwing', async () => {
    const result = await deleteMetaEvent(db, 'no-such-event')
    expect(result.deleted).toBe(false)
  })

  it('does not touch shared date frames, which other events still need', async () => {
    // The quarter frame belongs to the calendar, not to this event.
    const before = await count('meta_for', `id LIKE 'quarter:%'`)
    await deleteMetaEvent(db, 'ev-1')
    expect(await count('meta_for', `id LIKE 'quarter:%'`)).toBe(before)
  })
})
