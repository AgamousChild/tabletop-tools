import { createClient } from '@libsql/client'
import {
  authCookie,
  createRequestHelper,
  setupAuthTables,
  TEST_SECRET,
  TEST_TOKEN_2,
  TEST_USER,
} from '@tabletop-tools/auth/src/test-helpers'
import { createDbFromClient } from '@tabletop-tools/db'
import { applyTestSchema } from '@tabletop-tools/db/src/test-schema'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createServer } from './server'

const client = createClient({ url: ':memory:' })
const db = createDbFromClient(client)
const ADMIN_EMAILS = [TEST_USER.email]

beforeAll(async () => {
  await setupAuthTables(client)
  // Real schema from the committed migrations. The hand-rolled CREATE TABLEs
  // that used to live here drifted every time a shared table gained a column —
  // three times now, most recently tournaments.end_date.
  await applyTestSchema(client)
})

afterAll(() => client.close())

const makeRequest = createRequestHelper(() => createServer(db, ADMIN_EMAILS, TEST_SECRET))

describe('HTTP integration — stats.overview via session cookie', () => {
  it('returns overview when admin authenticated', async () => {
    const res = await makeRequest('/trpc/stats.overview', {
      cookie: await authCookie(),
    })

    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(json.result?.data?.users).toBeDefined()
    expect(json.result.data.sessions).toBeDefined()
  })

  it('returns UNAUTHORIZED without a cookie', async () => {
    const res = await makeRequest('/trpc/stats.overview')
    const json = (await res.json()) as any
    expect(json.error?.data?.code).toBe('UNAUTHORIZED')
  })

  it('returns FORBIDDEN for non-admin user', async () => {
    const res = await makeRequest('/trpc/stats.overview', {
      cookie: await authCookie(TEST_TOKEN_2),
    })
    const json = (await res.json()) as any
    expect(json.error?.data?.code).toBe('FORBIDDEN')
  })
})

describe('HTTP integration — stats.recentUsers via session cookie', () => {
  it('returns recent users when admin authenticated', async () => {
    const res = await makeRequest('/trpc/stats.recentUsers', {
      cookie: await authCookie(),
    })

    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(Array.isArray(json.result?.data)).toBe(true)
  })

  it('returns UNAUTHORIZED without a cookie', async () => {
    const res = await makeRequest('/trpc/stats.recentUsers')
    const json = (await res.json()) as any
    expect(json.error?.data?.code).toBe('UNAUTHORIZED')
  })
})

describe('HTTP integration — health endpoint (public)', () => {
  it('works without auth', async () => {
    const res = await makeRequest('/trpc/health')
    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(json.result?.data?.status).toBe('ok')
  })
})
