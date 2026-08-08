/**
 * Report the state of meta_events.is_excluded against live Turso.
 *
 *   NODE_OPTIONS=--dns-result-order=ipv4first npx tsx scripts/verify-event-exclusion.ts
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

const DUR = '(me.end_date - me.start_date) / 86400000.0'

async function main(): Promise<void> {
  const client = createClient({
    url: process.env.TURSO_DB_URL!,
    authToken: process.env.TURSO_AUTH_TOKEN,
  })
  const q = async (s: string) => (await client.execute(s)).rows as Record<string, unknown>[]

  console.log(
    'bcp events:',
    JSON.stringify(
      (
        await q(
          `SELECT COUNT(*) n, SUM(is_excluded) excluded, SUM(start_date IS NULL) no_start,
                  SUM(is_online = 1) online
           FROM meta_events WHERE source = 'bcp'`,
        )
      )[0],
    ),
  )

  console.log(
    '\nby exclusion_reason:',
    JSON.stringify(
      await q('SELECT exclusion_reason, COUNT(*) n FROM meta_events GROUP BY exclusion_reason'),
    ),
  )

  const row = (r: Record<string, unknown>) =>
    `   ${String(r.d ?? 'null').padStart(6)}d ${String(r.games).padStart(4)}  ${r.is_online ? 'ONLINE' : '      '} ${r.name}`

  console.log('\nexcluded, highest game counts:')
  for (const r of await q(
    `SELECT me.name, ROUND(${DUR}, 1) d, me.is_online,
            (SELECT COUNT(*) FROM meta_pairings p WHERE p.event_id = me.id) games
     FROM meta_events me WHERE me.is_excluded = 1 ORDER BY games DESC LIMIT 8`,
  ))
    console.log(row(r))

  console.log('\nlong events KEPT (online-GT rescue, or duration unknown):')
  for (const r of await q(
    `SELECT me.name, ROUND(${DUR}, 1) d, me.is_online,
            (SELECT COUNT(*) FROM meta_pairings p WHERE p.event_id = me.id) games
     FROM meta_events me
     WHERE me.is_excluded = 0 AND (me.start_date IS NULL OR ${DUR} > 7)
     ORDER BY games DESC`,
  ))
    console.log(row(r))

  console.log(
    '\npairings:',
    JSON.stringify(
      (
        await q(
          `SELECT (SELECT COUNT(*) FROM meta_pairings) total,
                  (SELECT COUNT(*) FROM meta_pairings p
                   JOIN meta_events e ON e.id = p.event_id WHERE e.is_excluded = 1) in_excluded`,
        )
      )[0],
    ),
  )
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
