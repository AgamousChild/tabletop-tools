// ============================================================
// reap-stale-jobs — mark abandoned scrape jobs failed.
//
// runScrape wraps its work in try/catch, so an exception marks the job
// failed. Nothing covers the process simply going away: a Worker hitting
// its CPU limit (Rule 9), a deploy mid-run, or a caller aborting on an
// idle timeout. Those rows sit at 'running' forever.
//
// The cost is not cosmetic. Four such rows were in prod, two of them
// cron, and it is why the May 2026 pairing failure went unnoticed for
// three months: bcp_scrape_jobs looked busy rather than broken, so
// nothing distinguished a live run from a corpse.
// ============================================================

import type { Db } from '@tabletop-tools/db'
import { sql } from 'drizzle-orm'

/**
 * How long a job may stay 'running' before it is presumed dead.
 *
 * Generous on purpose. The Jun–Jul backfill legitimately ran for over an
 * hour, and a false "failed" on a live job is worse than a slow reap: the
 * next run would be looking at a status that contradicts reality. Six hours
 * is far beyond any real run and far below the months these rows survived.
 */
export const STALE_JOB_MS = 6 * 60 * 60 * 1000

/**
 * Mark every 'running' job older than STALE_JOB_MS as failed. Returns how
 * many were reaped.
 *
 * Call at the START of a run rather than on a timer: the next scrape is
 * exactly when a stale row starts doing damage, and it needs no scheduler.
 *
 * `now` is injected so the behaviour is testable without faking clocks.
 */
export async function reapStaleJobs(db: Db, now: number = Date.now()): Promise<number> {
  // bcp_scrape_jobs uses Drizzle `mode: 'timestamp'`, which stores SECONDS.
  // Comparing against epoch millis here would make every job look ancient and
  // reap live runs on their first tick.
  const cutoff = Math.floor((now - STALE_JOB_MS) / 1000)
  const completedAt = Math.floor(now / 1000)

  const stale = (await db.all(sql`
    SELECT id FROM bcp_scrape_jobs WHERE status = 'running' AND started_at < ${cutoff}
  `)) as Array<{ id: string }>

  if (stale.length === 0) return 0

  await db.run(sql`
    UPDATE bcp_scrape_jobs
    SET status = 'failed',
        completed_at = ${completedAt},
        -- Legible later. "failed" with no explanation is barely better than
        -- "running" forever.
        errors = COALESCE(errors || char(10), '') ||
                 'Abandoned: still running after ' ||
                 ${Math.round(STALE_JOB_MS / 3_600_000)} ||
                 ' hours, marked failed by the next run. The process died ' ||
                 'without reaching runScrape''s error handler — CPU limit, ' ||
                 'deploy, or an aborted caller.'
    WHERE status = 'running' AND started_at < ${cutoff}
  `)

  return stale.length
}
