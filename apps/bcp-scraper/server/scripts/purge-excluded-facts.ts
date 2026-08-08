/**
 * Delete fact_game_results rows belonging to excluded events.
 *
 * buildCubeForEvents now refuses to write them, but rows written before that
 * change are still in prod. meta_top is already correct — it is rebuilt
 * through frameEventIds() — so this does NOT need a frame recompute, only the
 * fact rows removed.
 *
 * Why it matters: admin.stats reports an unfiltered COUNT(*) over this table
 * and verifyCube runs grain/duplicate checks over it. Rows for events excluded
 * everywhere else inflate that count and make genuine cube drift
 * indistinguishable from deliberate exclusion.
 *
 * Run from apps/bcp-scraper/server/:
 *   set -a && source ../../../.env && set +a
 *   NODE_OPTIONS=--dns-result-order=ipv4first \
 *     node --import tsx/esm scripts/purge-excluded-facts.ts
 */
import { createDb } from '@tabletop-tools/db'
import { sql } from 'drizzle-orm'

async function main(): Promise<void> {
  const db = createDb({ url: process.env.TURSO_DB_URL!, authToken: process.env.TURSO_AUTH_TOKEN })

  const before = (await db.all(sql`
    SELECT COUNT(*) n FROM fact_game_results f
    JOIN meta_events e ON e.id = f.event_id WHERE e.is_excluded = 1
  `)) as Array<{ n: number }>
  console.log(`fact rows for excluded events, before: ${before[0]!.n}`)

  await db.run(sql`
    DELETE FROM fact_game_results
    WHERE event_id IN (SELECT id FROM meta_events WHERE is_excluded = 1)
  `)

  const after = (await db.all(sql`
    SELECT COUNT(*) n FROM fact_game_results f
    JOIN meta_events e ON e.id = f.event_id WHERE e.is_excluded = 1
  `)) as Array<{ n: number }>
  const raw = (await db.all(sql`
    SELECT COUNT(*) n FROM meta_pairings p
    JOIN meta_events e ON e.id = p.event_id WHERE e.is_excluded = 1
  `)) as Array<{ n: number }>

  console.log(`fact rows for excluded events, after:  ${after[0]!.n}`)
  console.log(`raw meta_pairings still intact:        ${raw[0]!.n}`)
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
