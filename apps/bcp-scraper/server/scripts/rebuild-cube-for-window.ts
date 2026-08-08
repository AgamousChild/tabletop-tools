/**
 * Rebuild the analytics cube for every included event in a date window.
 *
 * Pairings written straight into meta_pairings — by a backfill, a repair, a
 * re-scrape — do not reach the site on their own. meta_top and meta_matchup
 * are materialised, so the numbers only move when the frames holding those
 * events are recomputed.
 *
 * Run from apps/bcp-scraper/server/:
 *   set -a && source ../../../.env && set +a
 *   NODE_OPTIONS=--dns-result-order=ipv4first \
 *     node --import tsx/esm scripts/rebuild-cube-for-window.ts --since 2026-05-01 --until 2026-05-31
 */
import { createDb } from '@tabletop-tools/db'
import { buildCubeForEvents } from '@tabletop-tools/server-core'
import { sql } from 'drizzle-orm'

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main(): Promise<void> {
  const since = argValue('--since')
  const until = argValue('--until')
  if (!since || !until) {
    console.error('usage: rebuild-cube-for-window.ts --since YYYY-MM-DD --until YYYY-MM-DD')
    process.exit(1)
  }

  const start = new Date(`${since}T00:00:00Z`).getTime()
  const end = new Date(`${until}T23:59:59Z`).getTime()

  const db = createDb({ url: process.env.TURSO_DB_URL!, authToken: process.env.TURSO_AUTH_TOKEN })

  // Excluded events are skipped: buildCubeForEvents would take their frames
  // with them, and they have nothing to contribute anyway.
  const rows = (await db.all(sql`
    SELECT id, name FROM meta_events
    WHERE is_excluded = 0 AND date >= ${start} AND date <= ${end}
      AND EXISTS (SELECT 1 FROM meta_pairings p WHERE p.event_id = meta_events.id)
    ORDER BY date
  `)) as Array<{ id: string; name: string }>

  console.log(`${rows.length} events in ${since}..${until} with pairings. Rebuilding.`)
  if (rows.length === 0) return

  await buildCubeForEvents(
    db,
    rows.map((r) => r.id),
    { onProgress: (msg: string) => console.log(`  ${msg}`) },
  )

  console.log('Cube rebuilt.')
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
