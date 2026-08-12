import { createClient } from '@libsql/client'
import { createDbFromClient } from '@tabletop-tools/db'
import { applyTestSchema } from '@tabletop-tools/db/src/test-schema'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'

import { reapStaleJobs, STALE_JOB_MS } from './reap-stale-jobs'

/**
 * A scrape job that dies without throwing is never marked failed.
 *
 * runScrape's try/catch covers exceptions, but nothing covers the process
 * simply going away: a Worker hitting its CPU limit, a deploy mid-run, or the
 * ops MCP call aborting on its idle timeout. Prod had 4 rows stuck at
 * 'running', two of them cron.
 *
 * That is not cosmetic. It is why the May 2026 pairing failure went unnoticed
 * for three months — the job table looked busy rather than broken, so nothing
 * distinguished a live run from a corpse.
 */
const NOW = Date.UTC(2026, 7, 12, 12, 0, 0)

let client: ReturnType<typeof createClient>
let db: ReturnType<typeof createDbFromClient>

/** bcp_scrape_jobs uses Drizzle `mode: 'timestamp'` — SECONDS, not millis. */
function secs(ms: number): number {
  return Math.floor(ms / 1000)
}

async function insertJob(id: string, status: string, startedMs: number): Promise<void> {
  await db.run(sql`
    INSERT INTO bcp_scrape_jobs (id, started_at, status, triggered_by)
    VALUES (${id}, ${secs(startedMs)}, ${status}, 'cron')
  `)
}

async function statusOf(id: string): Promise<{ status: string; errors: string | null }> {
  const rows = (await db.all(
    sql`SELECT status, errors FROM bcp_scrape_jobs WHERE id = ${id}`,
  )) as Array<{ status: string; errors: string | null }>
  return rows[0]!
}

beforeEach(async () => {
  client = createClient({ url: ':memory:' })
  db = createDbFromClient(client)
  await applyTestSchema(client)
})

describe('reapStaleJobs', () => {
  it('marks a long-running job failed', async () => {
    await insertJob('dead', 'running', NOW - STALE_JOB_MS - 60_000)

    const reaped = await reapStaleJobs(db, NOW)

    expect(reaped).toBe(1)
    const job = await statusOf('dead')
    expect(job.status).toBe('failed')
    // The reason has to be legible later — "failed" with no errors text is
    // barely better than "running" forever.
    expect(job.errors).toMatch(/abandoned/i)
  })

  it('leaves a job that is still within the window alone', async () => {
    await insertJob('alive', 'running', NOW - 60_000)

    expect(await reapStaleJobs(db, NOW)).toBe(0)
    expect((await statusOf('alive')).status).toBe('running')
  })

  it('does not touch completed or already-failed jobs', async () => {
    await insertJob('done', 'completed', NOW - STALE_JOB_MS - 60_000)
    await insertJob('bad', 'failed', NOW - STALE_JOB_MS - 60_000)

    expect(await reapStaleJobs(db, NOW)).toBe(0)
    expect((await statusOf('done')).status).toBe('completed')
    expect((await statusOf('bad')).status).toBe('failed')
  })

  it('reaps several at once and sets completedAt', async () => {
    await insertJob('d1', 'running', NOW - STALE_JOB_MS - 1)
    await insertJob('d2', 'running', NOW - STALE_JOB_MS * 4)
    await insertJob('ok', 'running', NOW - 1000)

    expect(await reapStaleJobs(db, NOW)).toBe(2)

    const rows = (await db.all(
      sql`SELECT id, completed_at FROM bcp_scrape_jobs WHERE status = 'failed'`,
    )) as Array<{ id: string; completed_at: number | null }>
    expect(rows).toHaveLength(2)
    for (const r of rows) expect(r.completed_at).toBe(secs(NOW))
    expect((await statusOf('ok')).status).toBe('running')
  })

  it('is safe to run against an empty table', async () => {
    expect(await reapStaleJobs(db, NOW)).toBe(0)
  })
})
