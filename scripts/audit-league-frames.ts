/**
 * Which frames exist only because of an excluded event?
 *
 * generateFrames() is fed every event in a rebuild set, so leagues mint frames
 * — Event frames of their own, plus whatever weekend/month/quarter their
 * (often months-out) end date lands in. Filtering games out of the rollups
 * leaves those frames in meta_for: selectable, and empty.
 *
 *   NODE_OPTIONS=--dns-result-order=ipv4first npx tsx scripts/audit-league-frames.ts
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

  console.log('frames by type, and how many hold no included event:')
  for (const r of await q(`
    SELECT dft.name type, COUNT(*) frames,
      SUM(CASE WHEN NOT EXISTS (
        SELECT 1 FROM meta_events e
        WHERE e.is_excluded = 0
          AND e.date >= mf.date AND e.date <= COALESCE(mf.end_date, mf.date)
      ) THEN 1 ELSE 0 END) empty_of_included
    FROM meta_for mf JOIN dim_for_type dft ON dft.id = mf.type_id
    GROUP BY dft.name ORDER BY frames DESC
  `))
    console.log(
      `   ${String(r.type).padEnd(16)} ${String(r.frames).padStart(5)} frames, ` +
        `${String(r.empty_of_included).padStart(5)} with no included event`,
    )

  console.log('\nEvent frames pointing at an excluded event:')
  const evt = await q(`
    SELECT mf.id, e.name FROM meta_for mf
    JOIN dim_for_type dft ON dft.id = mf.type_id AND dft.name = 'Event'
    JOIN meta_events e ON e.id = substr(mf.id, 7)
    WHERE e.is_excluded = 1 ORDER BY e.date DESC
  `)
  console.log(`   ${evt.length} of them`)
  for (const r of evt.slice(0, 10)) console.log(`     ${r.name}`)

  console.log('\nnon-Event frames that are empty of included events:')
  for (const r of await q(`
    SELECT mf.id, dft.name type FROM meta_for mf
    JOIN dim_for_type dft ON dft.id = mf.type_id
    WHERE dft.name <> 'Event'
      AND NOT EXISTS (
        SELECT 1 FROM meta_events e
        WHERE e.is_excluded = 0
          AND e.date >= mf.date AND e.date <= COALESCE(mf.end_date, mf.date))
    ORDER BY mf.date DESC LIMIT 30
  `))
    console.log(`     ${String(r.type).padEnd(12)} ${r.id}`)
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
