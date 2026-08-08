/**
 * Investigation probe: dump EVERY field BCP returns for /v2/events/{id}, then
 * test whether those fields can separate leagues/online events from real ones.
 *
 * Exists because our BcpEventRaw interface describes what we chose to read, not
 * what BCP sends — which is how dates.start got discarded at ingest without
 * anyone noticing. This reads the payload with no interface in the way.
 *
 * Run from apps/bcp-scraper/server/:
 *   set -a && source ../../../.env && set +a
 *   NODE_OPTIONS=--dns-result-order=ipv4first \
 *     node --import tsx/esm scripts/probe-event-fields.ts --sample 8
 *   ... then --all to sweep every bcp event.
 *
 * Writes JSONL to --out (default ./.local/bcp-event-probe.jsonl).
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { createDb } from '@tabletop-tools/db'
import { sql } from 'drizzle-orm'

import { authenticateBcp } from '../src/lib/cognito.js'

const BASE_URL = 'https://newprod-api.bestcoastpairings.com'

/** Keys whose values are bulk arrays/blobs — recorded as shape, not content. */
const BULK_KEYS = new Set([
  'bracketPairings',
  'eventUsers',
  'listsDetails',
  'description',
  'eventImage',
  'playerCounts',
  'metrics',
  'softScores',
  'ticketing',
])

interface EventRow {
  id: string
  name: string
  source_id: string
  date: number
  player_count: number
}

function parseArgs() {
  const argv = process.argv.slice(2)
  const sampleIdx = argv.indexOf('--sample')
  const outIdx = argv.indexOf('--out')
  return {
    all: argv.includes('--all'),
    sample: sampleIdx >= 0 ? Number(argv[sampleIdx + 1]) : 0,
    out: outIdx >= 0 ? argv[outIdx + 1] : './.local/bcp-event-probe.jsonl',
  }
}

/** Describe a value compactly: scalars verbatim, containers by shape. */
function describe(v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (Array.isArray(v)) return `[array len=${v.length}]`
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(o)) {
      if (val !== null && typeof val === 'object') {
        out[k] = Array.isArray(val)
          ? `[array len=${val.length}]`
          : `{${Object.keys(val).join(',')}}`
      } else {
        out[k] = val
      }
    }
    return out
  }
  if (typeof v === 'string' && v.length > 200) return `${v.slice(0, 200)}…[len=${v.length}]`
  return v
}

async function fetchRawEvent(eventId: string, token: string): Promise<Record<string, unknown>> {
  const resp = await fetch(`${BASE_URL}/v2/events/${eventId}`, {
    headers: {
      'client-id': 'web-app',
      env: 'bcp',
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
  })
  if (!resp.ok) throw new Error(`BCP API error ${resp.status}`)
  return (await resp.json()) as Record<string, unknown>
}

async function main() {
  const { all, sample, out } = parseArgs()
  if (!all && !sample) {
    console.error('Pass --sample N or --all')
    process.exit(1)
  }

  const dbUrl = process.env.TURSO_DB_URL
  const authToken = process.env.TURSO_AUTH_TOKEN
  const bcpEmail = process.env.BCP_EMAIL
  const bcpPassword = process.env.BCP_PASSWORD
  if (!dbUrl || !bcpEmail || !bcpPassword) {
    console.error('TURSO_DB_URL, BCP_EMAIL, BCP_PASSWORD required')
    process.exit(1)
  }

  const db = createDb({ url: dbUrl, authToken })

  // Game counts per event, so the "<20 games" half of the rule is testable.
  // Narrow aggregate on meta_pairings only — no join, no strftime (Turso drops
  // the connection on wide scans; see CLAUDE.md gotchas).
  const gameCounts = new Map<string, number>()
  const counts = (await db.all(
    sql`SELECT event_id, COUNT(*) AS n FROM meta_pairings GROUP BY event_id`,
  )) as Array<{ event_id: string; n: number }>
  for (const c of counts) gameCounts.set(c.event_id, Number(c.n))

  const limitClause = all ? sql`` : sql`LIMIT ${sample}`
  const events = (await db.all(sql`
    SELECT id, name, source_id, date, player_count
    FROM meta_events
    WHERE source = 'bcp' AND source_id IS NOT NULL
    ORDER BY date DESC
    ${limitClause}
  `)) as EventRow[]

  console.log(`${events.length} events to probe (${counts.length} have pairings).`)

  console.log('Authenticating with BCP...')
  const token = await authenticateBcp({ email: bcpEmail, password: bcpPassword })
  console.log('Auth OK.')

  const keyUnion = new Map<string, number>()
  const lines: string[] = []
  let errors = 0

  for (const [i, ev] of events.entries()) {
    try {
      const raw = await fetchRawEvent(ev.source_id, token)

      for (const k of Object.keys(raw)) keyUnion.set(k, (keyUnion.get(k) ?? 0) + 1)

      const dates = raw.dates as { start?: string; end?: string } | undefined
      const start = dates?.start ? new Date(dates.start).getTime() : null
      const end = dates?.end ? new Date(dates.end).getTime() : null
      const durationDays = start && end ? (end - start) / 86_400_000 : null

      const fields: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(raw)) {
        fields[k] = BULK_KEYS.has(k) ? describe(v) : describe(v)
      }

      lines.push(
        JSON.stringify({
          dbId: ev.id,
          sourceId: ev.source_id,
          dbName: ev.name,
          dbDate: ev.date,
          dbPlayerCount: ev.player_count,
          games: gameCounts.get(ev.id) ?? 0,
          durationDays,
          startDate: dates?.start ?? null,
          endDate: dates?.end ?? null,
          isOnlineEvent: raw.isOnlineEvent ?? null,
          fields,
        }),
      )
    } catch (err) {
      errors++
      lines.push(
        JSON.stringify({
          dbId: ev.id,
          sourceId: ev.source_id,
          dbName: ev.name,
          games: gameCounts.get(ev.id) ?? 0,
          error: String(err),
        }),
      )
    }
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${events.length}…`)
  }

  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, lines.join('\n') + '\n')

  console.log(`\nWrote ${lines.length} records to ${out} (${errors} fetch errors).`)
  console.log('\nTop-level key union (key: events containing it):')
  for (const [k, n] of [...keyUnion.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${n}/${events.length}`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
