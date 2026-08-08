/**
 * Why do Event frames have no rollup rows?
 *
 *   NODE_OPTIONS=--dns-result-order=ipv4first npx tsx scripts/audit-empty-event-frames.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createClient } from '@libsql/client'

function loadEnv(): void {
  const p = join(process.cwd(), '.env')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf-8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!m) continue
    let v = m[2]!
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1)
    if (!process.env[m[1]!]) process.env[m[1]!] = v
  }
}
loadEnv()

async function main(): Promise<void> {
  const client = createClient({
    url: process.env.TURSO_DB_URL!,
    authToken: process.env.TURSO_AUTH_TOKEN,
  })
  const q = async (s: string) => (await client.execute(s)).rows as Record<string, unknown>[]

  console.log('Event frames with no meta_top row at Faction granularity, grouped by cause:')
  for (const r of await q(`
    WITH empty AS (
      SELECT mf.id frame, substr(mf.id, 7) event_id
      FROM meta_for mf
      JOIN dim_for_type dft ON dft.id = mf.type_id AND dft.name = 'Event'
      WHERE NOT EXISTS (
        SELECT 1 FROM meta_top mt
        WHERE mt.meta_for_id = mf.id
          AND mt.granularity_id = (SELECT id FROM dim_granularity WHERE name = 'Faction'))
    )
    SELECT
      CASE
        WHEN e.id IS NULL THEN 'orphan: no such event row'
        WHEN e.is_excluded = 1 THEN 'excluded event'
        WHEN (SELECT COUNT(*) FROM meta_pairings p WHERE p.event_id = e.id) = 0
          THEN 'real event, zero pairings scraped'
        ELSE 'real event WITH pairings but no rollup'
      END cause,
      COUNT(*) n
    FROM empty LEFT JOIN meta_events e ON e.id = empty.event_id
    GROUP BY cause ORDER BY n DESC
  `))
    console.log(`   ${String(r.n).padStart(4)}  ${r.cause}`)

  console.log('\nany with pairings but no rollup (would be a real bug):')
  const bad = await q(`
    SELECT e.name, e.date, (SELECT COUNT(*) FROM meta_pairings p WHERE p.event_id = e.id) games
    FROM meta_for mf
    JOIN dim_for_type dft ON dft.id = mf.type_id AND dft.name = 'Event'
    JOIN meta_events e ON e.id = substr(mf.id, 7)
    WHERE e.is_excluded = 0
      AND (SELECT COUNT(*) FROM meta_pairings p WHERE p.event_id = e.id) > 0
      AND NOT EXISTS (
        SELECT 1 FROM meta_top mt
        WHERE mt.meta_for_id = mf.id
          AND mt.granularity_id = (SELECT id FROM dim_granularity WHERE name = 'Faction'))
    ORDER BY games DESC LIMIT 15
  `)
  console.log(`   ${bad.length} found`)
  for (const r of bad) console.log(`     ${String(r.games).padStart(5)} games  ${r.name}`)
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
