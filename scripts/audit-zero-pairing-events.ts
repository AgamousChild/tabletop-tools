/**
 * Characterise the events that have no meta_pairings rows.
 *
 * Their Event frames are empty, so no rollup exists for them and their games
 * are missing from every aggregate. This asks whether that is BCP having no
 * results to give, or our scrape never fetching them.
 *
 *   NODE_OPTIONS=--dns-result-order=ipv4first npx tsx scripts/audit-zero-pairing-events.ts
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

const NO_PAIRINGS = `
  me.is_excluded = 0
  AND NOT EXISTS (SELECT 1 FROM meta_pairings p WHERE p.event_id = me.id)
`

async function main(): Promise<void> {
  const client = createClient({
    url: process.env.TURSO_DB_URL!,
    authToken: process.env.TURSO_AUTH_TOKEN,
  })
  const q = async (s: string) => (await client.execute(s)).rows as Record<string, unknown>[]

  console.log('events with no pairings, by shape:')
  for (const r of await q(`
    SELECT
      CASE
        WHEN me.rounds IS NULL OR me.rounds = 0 THEN 'no round count from source'
        WHEN me.status_ended = 0 THEN 'not finished yet'
        WHEN me.date > strftime('%s','now') * 1000 THEN 'future-dated'
        ELSE 'finished, rounds known, still no pairings'
      END shape,
      COUNT(*) n,
      SUM(me.player_count) players
    FROM meta_events me WHERE ${NO_PAIRINGS}
    GROUP BY shape ORDER BY n DESC
  `))
    console.log(`   ${String(r.n).padStart(4)}  ${String(r.shape).padEnd(42)} ${r.players} players`)

  console.log('\nthe finished-but-empty ones (would be a scrape gap):')
  const gap = await q(`
    SELECT me.name, me.player_count, me.rounds, me.date
    FROM meta_events me
    WHERE ${NO_PAIRINGS}
      AND me.rounds > 0 AND me.status_ended = 1
      AND me.date <= strftime('%s','now') * 1000
    ORDER BY me.player_count DESC LIMIT 15
  `)
  console.log(`   ${gap.length} shown`)
  for (const r of gap)
    console.log(
      `     ${String(r.player_count).padStart(4)}p ${String(r.rounds).padStart(2)}r ` +
        `${new Date(Number(r.date)).toISOString().slice(0, 10)}  ${r.name}`,
    )

  const tot = (await q(`SELECT COUNT(*) n FROM meta_events me WHERE ${NO_PAIRINGS}`))[0]!
  console.log(`\ntotal included events with no pairings: ${tot.n}`)
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
