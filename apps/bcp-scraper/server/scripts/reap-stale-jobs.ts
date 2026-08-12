/**
 * Close out scrape jobs abandoned at status='running'.
 *
 * runScrape now reaps on every run, so this is only needed to clear rows that
 * predate that — or to check the job table on demand.
 *
 * Run from apps/bcp-scraper/server/:
 *   set -a && source ../../../.env && set +a
 *   NODE_OPTIONS=--dns-result-order=ipv4first \
 *     node --import tsx/esm scripts/reap-stale-jobs.ts
 */
import { createDb } from '@tabletop-tools/db'
import { sql } from 'drizzle-orm'

import { reapStaleJobs } from '../src/lib/reap-stale-jobs.js'

async function main(): Promise<void> {
  const db = createDb({ url: process.env.TURSO_DB_URL!, authToken: process.env.TURSO_AUTH_TOKEN })

  const before = (await db.all(
    sql`SELECT status, COUNT(*) n FROM bcp_scrape_jobs GROUP BY status`,
  )) as Array<{ status: string; n: number }>
  console.log('before:', JSON.stringify(before))

  const reaped = await reapStaleJobs(db)
  console.log(`reaped ${reaped} abandoned job(s)`)

  const after = (await db.all(
    sql`SELECT status, COUNT(*) n FROM bcp_scrape_jobs GROUP BY status`,
  )) as Array<{ status: string; n: number }>
  console.log('after: ', JSON.stringify(after))
}

main().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
