import { createClient } from '@libsql/client'
import {
  authCookie,
  createRequestHelper,
  setupAuthTables,
  TEST_SECRET,
  TEST_USER,
} from '@tabletop-tools/auth/src/test-helpers'
import { createDbFromClient } from '@tabletop-tools/db'
import { applyTestSchema } from '@tabletop-tools/db/src/test-schema'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createServer } from './server'

const client = createClient({ url: ':memory:' })
const db = createDbFromClient(client)

beforeAll(async () => {
  await setupAuthTables(client)
  // Real schema from the committed migrations. The hand-rolled CREATE TABLEs
  // that used to live here drifted every time a shared table gained a column —
  // three times now, most recently tournaments.end_date.
  await applyTestSchema(client)
})

afterAll(() => client.close())

const makeRequest = createRequestHelper(() => createServer(db, TEST_SECRET))

describe('HTTP integration — tournament.create via session cookie', () => {
  it('creates a tournament when authenticated', async () => {
    const res = await makeRequest('/trpc/tournament.create', {
      method: 'POST',
      cookie: await authCookie(),
      body: {
        name: 'GT Finals London',
        eventDate: Date.now(),
        format: '2000pts Matched Play',
        totalRounds: 5,
      },
    })

    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(json.result?.data?.name).toBe('GT Finals London')
    expect(json.result.data.toUserId).toBe(TEST_USER.id)
    expect(json.result.data.status).toBe('DRAFT')
  })

  it('returns UNAUTHORIZED without a cookie', async () => {
    const res = await makeRequest('/trpc/tournament.create', {
      method: 'POST',
      body: {
        name: 'GT Finals London',
        eventDate: Date.now(),
        format: '2000pts Matched Play',
        totalRounds: 5,
      },
    })

    const json = (await res.json()) as any
    expect(json.error?.data?.code).toBe('UNAUTHORIZED')
  })
})

describe('HTTP integration — tournament.listMine via session cookie', () => {
  it('lists tournaments when authenticated', async () => {
    const res = await makeRequest('/trpc/tournament.listMine', {
      cookie: await authCookie(),
    })

    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(Array.isArray(json.result?.data)).toBe(true)
    expect(json.result.data.length).toBeGreaterThan(0)
  })

  it('returns UNAUTHORIZED without a cookie', async () => {
    const res = await makeRequest('/trpc/tournament.listMine')
    const json = (await res.json()) as any
    expect(json.error?.data?.code).toBe('UNAUTHORIZED')
  })
})

describe('HTTP integration — tournament.delete via session cookie', () => {
  it('deletes a DRAFT tournament when authenticated', async () => {
    const createRes = await makeRequest('/trpc/tournament.create', {
      method: 'POST',
      cookie: await authCookie(),
      body: {
        name: 'Deletable Event',
        eventDate: Date.now(),
        format: '1000pts',
        totalRounds: 3,
      },
    })
    const createJson = (await createRes.json()) as any
    const id = createJson.result.data.id

    const res = await makeRequest('/trpc/tournament.delete', {
      method: 'POST',
      cookie: await authCookie(),
      body: id,
    })

    expect(res.status).toBe(200)
    const json = (await res.json()) as any
    expect(json.result?.data?.deleted).toBe(true)
  })

  it('returns UNAUTHORIZED without a cookie', async () => {
    const res = await makeRequest('/trpc/tournament.delete', {
      method: 'POST',
      body: 'some-id',
    })
    const json = (await res.json()) as any
    expect(json.error?.data?.code).toBe('UNAUTHORIZED')
  })
})
