/**
 * Rebuild the analytics cube for every frame that contained a now-excluded
 * event.
 *
 * Setting meta_events.is_excluded does nothing on its own: meta_top and the
 * other rollups are materialised, so the league games stay in the published
 * figures until the frames holding them are recomputed. Passing the excluded
 * events' ids is enough — buildCubeForEvents rebuilds each frame those events
 * belong to from scratch, and frameEventIds() now filters them out.
 *
 * Run from apps/bcp-scraper/server/:
 *   set -a && source ../../../.env && set +a
 *   NODE_OPTIONS=--dns-result-order=ipv4first \
 *     node --import tsx/esm scripts/rebuild-cube-for-excluded.ts
 */
import { createDb } from '@tabletop-tools/db'
import { buildCubeForEvents } from '@tabletop-tools/server-core'
import { sql } from 'drizzle-orm'

async function main(): Promise<void> {
  const db = createDb({ url: process.env.TURSO_DB_URL!, authToken: process.env.TURSO_AUTH_TOKEN })

  const rows = (await db.all(
    sql`SELECT id, name FROM meta_events WHERE is_excluded = 1 ORDER BY date DESC`,
  )) as Array<{ id: string; name: string }>

  console.log(`${rows.length} excluded events; rebuilding the frames they sit in.`)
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
