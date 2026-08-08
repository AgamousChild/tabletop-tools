/**
 * CLI wrapper for backfillEventFields().
 *
 * Run from apps/bcp-scraper/server/:
 *   set -a && source ../../../.env && set +a
 *   NODE_OPTIONS=--dns-result-order=ipv4first \
 *     node --import tsx/esm scripts/backfill-event-fields.ts [--force] [--limit N]
 *
 * Required env: TURSO_DB_URL, TURSO_AUTH_TOKEN, BCP_EMAIL, BCP_PASSWORD
 */

import { createDb } from '@tabletop-tools/db'

import { backfillEventFields } from '../src/lib/backfill-event-fields.js'
import { authenticateBcp } from '../src/lib/cognito.js'

async function main() {
  const argv = process.argv.slice(2)
  const limitIdx = argv.indexOf('--limit')

  const dbUrl = process.env.TURSO_DB_URL
  const authToken = process.env.TURSO_AUTH_TOKEN
  const bcpEmail = process.env.BCP_EMAIL
  const bcpPassword = process.env.BCP_PASSWORD
  if (!dbUrl || !bcpEmail || !bcpPassword) {
    console.error('TURSO_DB_URL, BCP_EMAIL, BCP_PASSWORD required')
    process.exit(1)
  }

  const db = createDb({ url: dbUrl, authToken })

  console.log('Authenticating with BCP...')
  const token = await authenticateBcp({ email: bcpEmail, password: bcpPassword })
  console.log('Auth OK.')

  const result = await backfillEventFields(db, token, {
    force: argv.includes('--force'),
    limit: limitIdx >= 0 ? Number(argv[limitIdx + 1]) : undefined,
    onProgress: (done, total) => {
      if (done % 25 === 0 || done === total) console.log(`  ${done}/${total}…`)
    },
  })

  console.log(
    `\nconsidered ${result.considered}, updated ${result.updated}, excluded ${result.excluded}, failed ${result.failed.length}`,
  )
  for (const f of result.failed) console.log(`  FAILED ${f.name} (${f.sourceId}): ${f.error}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
