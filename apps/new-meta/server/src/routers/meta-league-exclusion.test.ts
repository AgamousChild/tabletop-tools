import { createClient } from '@libsql/client'
import { createRequestHelper, TEST_SECRET, TEST_USER } from '@tabletop-tools/auth/src/test-helpers'
import { createDbFromClient } from '@tabletop-tools/db'
import { applyTestSchema, seedReferenceDims } from '@tabletop-tools/db/src/test-schema'
import { buildCubeForEvents } from '@tabletop-tools/server-core'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createServer } from '../server.js'

/**
 * Leagues must not reach the meta or the event list.
 *
 * Measured over all 403 scraped BCP events: the longest real tournament runs
 * 3.4 days and the shortest league 30.3, with nothing in between. The league
 * rows carry real weight — 2,332 of 92,499 pairings sit in excluded events,
 * and the worst offenders (Liga de Veteranos, 447 games; Leodis Competitive
 * League, 322) are among the highest game counts in the database.
 *
 * The fixture mirrors that: the league holds the BETTER placement and MORE
 * games than the GT, so any query that forgets `is_excluded = 0` surfaces it
 * first and every assertion below fails.
 */
const client = createClient({ url: ':memory:' })
const db = createDbFromClient(client)
const makeRequest = createRequestHelper(() => createServer(db, [TEST_USER.email], TEST_SECRET))

const EVENT_DAY = Date.UTC(2026, 6, 15) // 2026-07-15, inside Q3

interface FactionResponse {
  topLists: Array<{ playerName: string; eventName: string }>
  stat: { games: number } | null
}

async function faction(frame: string): Promise<FactionResponse> {
  const input = JSON.stringify({ factionId: 'necrons', frame })
  const res = await makeRequest(`/trpc/meta.faction?input=${encodeURIComponent(input)}`, {
    method: 'GET',
  })
  expect(res.status).toBe(200)
  const json = (await res.json()) as { result: { data: FactionResponse } }
  return json.result.data
}

async function tournaments(): Promise<Array<{ eventName: string }>> {
  const res = await makeRequest(`/trpc/source.tournaments?input=${encodeURIComponent('{}')}`, {
    method: 'GET',
  })
  expect(res.status).toBe(200)
  const json = (await res.json()) as { result: { data: Array<{ eventName: string }> } }
  return json.result.data
}

beforeAll(async () => {
  await applyTestSchema(client)
  await seedReferenceDims(client)

  await client.executeMultiple(`
    INSERT INTO dim_faction VALUES ('necrons','Necrons','xenos');
    INSERT INTO meta_events
      (id, name, date, start_date, end_date, format, player_count, source, source_id,
       imported_at, is_excluded, exclusion_reason)
      VALUES
      ('ev-gt','Real Open 2026',${EVENT_DAY},${EVENT_DAY},${EVENT_DAY + 1.5 * 86400000},
       'GT',2,'bcp','gt',${EVENT_DAY},0,NULL),
      ('ev-league','Six Month League',${EVENT_DAY},${EVENT_DAY},${EVENT_DAY + 181 * 86400000},
       'GT',2,'bcp','league',${EVENT_DAY},1,'long_duration');
    INSERT INTO meta_event_players
      (id, event_id, player_name, faction_id, placement, wins, losses, draws, list_text)
      VALUES
      ('gt1','ev-gt','GtWinner','necrons',4,3,0,0,'gt text'),
      ('gt2','ev-gt','GtRunnerUp','necrons',5,0,3,0,NULL),
      ('lg1','ev-league','LeagueWinner','necrons',1,9,0,0,'league text'),
      ('lg2','ev-league','LeagueRunnerUp','necrons',2,0,9,0,NULL);
  `)

  // The league gets three times the games, so it dominates any unfiltered
  // aggregate as well as any unfiltered ORDER BY placement.
  const pairings: string[] = []
  for (let i = 1; i <= 3; i++) pairings.push(`('pg${i}','ev-gt',${i},'gt1','gt2',90,50,'gt1')`)
  for (let i = 1; i <= 9; i++) pairings.push(`('pl${i}','ev-league',${i},'lg1','lg2',90,50,'lg1')`)
  await client.executeMultiple(`
    INSERT INTO meta_pairings
      (id, event_id, round, player1_id, player2_id, player1_score, player2_score, result)
      VALUES ${pairings.join(',')};
  `)

  await buildCubeForEvents(db, ['ev-gt', 'ev-league'])
})

afterAll(() => client.close())

describe('league exclusion', () => {
  it('keeps league lists out of a faction top-lists table', async () => {
    const res = await faction('quarter:2026:3')
    const events = res.topLists.map((l) => l.eventName)
    expect(events).toContain('Real Open 2026')
    // LeagueWinner placed 1st; an unfiltered ORDER BY placement leads with it.
    expect(events).not.toContain('Six Month League')
  })

  it('keeps league games out of the cube rollups', async () => {
    // meta_top is what every faction figure is read from. The raw pairings
    // stay in the database for transparency; they just must not aggregate.
    //
    // Asserted as a per-row max rather than a SUM: every pairing is rolled up
    // once per frame per granularity, so a sum counts each game many times
    // over and says nothing.
    //
    // 6, not 3 — the cube writes one fact row per PLAYER, and both players in
    // this fixture are Necrons, so the GT's 3 pairings are 6 Necron games.
    // With the league aggregating in it would be 12 pairings = 24.
    const top = (await db.all(sql`SELECT COALESCE(MAX(games), 0) games FROM meta_top`)) as Array<{
      games: number
    }>
    expect(Number(top[0]!.games)).toBe(6)
  })

  it('mints no frame for an excluded event', async () => {
    // The bigger half of the problem, and not about game counts at all.
    // generateFrames() derives Event/Weekend/Month/Quarter frames from each
    // event's DATE, and a league's date is the far end of a months-long run —
    // so leagues created quarter:2026:4, month:2026-12, weekend:2027-01-02 and
    // an Event frame apiece. Those were selectable, and one became the default,
    // putting a 36-game headline on faction pages in place of Q3's 21,807.
    // Filtering games out of the rollups does not help: an empty frame is
    // still a frame.
    const own = (await db.all(
      sql`SELECT COUNT(*) n FROM meta_for WHERE id = 'event:ev-league'`,
    )) as Array<{ n: number }>
    expect(Number(own[0]!.n)).toBe(0)

    // The GT's own frame is untouched, and so is the quarter they share.
    const gt = (await db.all(
      sql`SELECT COUNT(*) n FROM meta_for WHERE id = 'event:ev-gt'`,
    )) as Array<{ n: number }>
    expect(Number(gt[0]!.n)).toBe(1)

    // The league ends 181 days out — late December. No frame may exist there.
    const future = (await db.all(
      sql`SELECT COUNT(*) n FROM meta_for WHERE date > ${EVENT_DAY + 30 * 86400000}`,
    )) as Array<{ n: number }>
    expect(Number(future[0]!.n)).toBe(0)
  })

  it('writes no fact rows at all for an excluded event', async () => {
    // fact_game_results is derived, not an archive: verifyCube runs grain and
    // duplicate checks over it and admin.stats reports an unfiltered count of
    // it. A row surviving here for an excluded event inflates that count and
    // makes real cube drift indistinguishable from deliberate exclusion.
    // The raw record is meta_pairings, asserted below to be untouched.
    const facts = (await db.all(
      sql`SELECT COUNT(*) n FROM fact_game_results f
          JOIN meta_events e ON e.id = f.event_id WHERE e.is_excluded = 1`,
    )) as Array<{ n: number }>
    expect(Number(facts[0]!.n)).toBe(0)

    const raw = (await db.all(
      sql`SELECT COUNT(*) n FROM meta_pairings WHERE event_id = 'ev-league'`,
    )) as Array<{ n: number }>
    expect(Number(raw[0]!.n)).toBe(9)
  })

  it('keeps leagues out of the public tournament list', async () => {
    const names = (await tournaments()).map((t) => t.eventName)
    expect(names).toContain('Real Open 2026')
    expect(names).not.toContain('Six Month League')
  })
})
