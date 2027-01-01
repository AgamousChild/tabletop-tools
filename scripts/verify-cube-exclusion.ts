/**
 * Confirm no excluded event still contributes to the published meta.
 *
 * Setting is_excluded is inert on its own — meta_top and fact_game_results are
 * materialised. This checks the derived artifacts, not the flag.
 *
 *   NODE_OPTIONS=--dns-result-order=ipv4first npx tsx scripts/verify-cube-exclusion.ts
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

  const fact = (
    await q(`SELECT COUNT(*) n FROM fact_game_results f
             JOIN meta_events e ON e.id = f.event_id WHERE e.is_excluded = 1`)
  )[0]!
  // Not a defect. fact_game_results is the raw fact layer and no router reads
  // it — every published figure comes from meta_top, which is rebuilt through
  // frameEventIds() and therefore excludes these. Kept for transparency.
  console.log(`fact_game_results rows for excluded events:  ${fact.n}   (raw layer, unpublished)`)

  const raw = (
    await q(`SELECT COUNT(*) n FROM meta_pairings p
             JOIN meta_events e ON e.id = p.event_id WHERE e.is_excluded = 1`)
  )[0]!
  console.log(`meta_pairings rows still stored for them:            ${raw.n}   (kept on purpose)`)

  // The decisive check. meta_top is rebuilt per frame through frameEventIds(),
  // which filters is_excluded — so a frame's rolled-up game count must equal
  // the fact rows from its INCLUDED events only. If the leagues were still
  // aggregating, `rolled` would match `withLeagues` instead.
  console.log('\nper-frame reconciliation (Faction granularity):')
  for (const r of await q(`
    SELECT mf.id frame,
      (SELECT COALESCE(SUM(mt.games), 0) FROM meta_top mt
        WHERE mt.meta_for_id = mf.id
          AND mt.granularity_id = (SELECT id FROM dim_granularity WHERE name = 'Faction')) rolled,
      (SELECT COUNT(*) FROM fact_game_results f
         JOIN meta_events e ON e.id = f.event_id
        WHERE e.date >= mf.date AND e.date <= COALESCE(mf.end_date, mf.date)
          AND e.is_excluded = 0) included_facts,
      (SELECT COUNT(*) FROM fact_game_results f
         JOIN meta_events e ON e.id = f.event_id
        WHERE e.date >= mf.date AND e.date <= COALESCE(mf.end_date, mf.date)) all_facts
    FROM meta_for mf
    JOIN dim_for_type dft ON dft.id = mf.type_id AND dft.name = 'Quarter'
    ORDER BY mf.date DESC LIMIT 8
  `)) {
    const ok = Number(r.rolled) === Number(r.included_facts) ? 'OK  ' : 'MISMATCH'
    const dropped = Number(r.all_facts) - Number(r.included_facts)
    console.log(
      `   ${ok} ${String(r.frame).padEnd(18)} rolled=${String(r.rolled).padStart(7)}` +
        ` included=${String(r.included_facts).padStart(7)}` +
        ` leagueRowsDropped=${String(dropped).padStart(5)}`,
    )
  }

  console.log('\nheadline games per quarter frame (Faction granularity):')
  for (const r of await q(`
    SELECT mf.id frame, COALESCE(SUM(mt.games), 0) games
    FROM meta_for mf
    JOIN dim_for_type dft ON dft.id = mf.type_id AND dft.name = 'Quarter'
    LEFT JOIN meta_top mt ON mt.meta_for_id = mf.id
      AND mt.granularity_id = (SELECT id FROM dim_granularity WHERE name = 'Faction')
    GROUP BY mf.id ORDER BY mf.date DESC LIMIT 8
  `))
    console.log(`   ${String(r.frame).padEnd(18)} ${String(r.games).padStart(8)}`)
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
