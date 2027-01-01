import { createClient } from '@libsql/client'
import { createDbFromClient } from '@tabletop-tools/db'
import { applyTestSchema } from '@tabletop-tools/db/src/test-schema'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createCallerFactory } from '../trpc'
import { appRouter } from './index'

const client = createClient({ url: ':memory:' })
const db = createDbFromClient(client)

beforeAll(async () => {
  // Real schema from the committed migrations. The hand-rolled CREATE TABLEs
  // that used to live here drifted every time a shared table gained a column —
  // three times now, most recently tournaments.end_date.
  await applyTestSchema(client)

  await client.executeMultiple(`
    INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
    VALUES ('to-1', 'Alice', 'alice@example.com', 0, 0, 0);
    INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
    VALUES ('player-1', 'Bob', 'bob@example.com', 0, 0, 0);
    INSERT INTO tournaments (id, to_user_id, name, event_date, format, total_rounds, status, created_at)
    VALUES ('t1', 'to-1', 'Test GT', 1000, '2000pts', 5, 'IN_PROGRESS', 1000);
    INSERT INTO tournament_players (id, tournament_id, user_id, display_name, faction, list_locked, checked_in, dropped, registered_at)
    VALUES ('tp1', 't1', 'player-1', 'Bob', 'Orks', 0, 1, 0, 1000);
  `)
})

afterAll(() => client.close())

const createCaller = createCallerFactory(appRouter)

function toCaller() {
  return createCaller({
    db,
    user: { id: 'to-1', email: 'alice@example.com', name: 'Alice' },
    req: new Request('http://test'),
    environment: 'development',
  })
}

function playerCaller() {
  return createCaller({
    db,
    user: { id: 'player-1', email: 'bob@example.com', name: 'Bob' },
    req: new Request('http://test'),
    environment: 'development',
  })
}

describe('award router', () => {
  let awardId: string

  it('TO can create an award', async () => {
    const caller = toCaller()
    const award = await caller.award.create({
      tournamentId: 't1',
      name: 'Best Painted',
      description: 'Most impressive paint job',
    })
    expect(award).toBeDefined()
    expect(award!.name).toBe('Best Painted')
    expect(award!.description).toBe('Most impressive paint job')
    expect(award!.recipientId).toBeNull()
    awardId = award!.id
  })

  it('non-TO cannot create awards', async () => {
    const caller = playerCaller()
    await expect(
      caller.award.create({
        tournamentId: 't1',
        name: 'Best General',
      }),
    ).rejects.toThrow('Not authorized')
  })

  it('lists awards for tournament', async () => {
    const caller = toCaller()
    const awards = await caller.award.list({ tournamentId: 't1' })
    expect(awards.length).toBeGreaterThanOrEqual(1)
    expect(awards.some((a) => a.name === 'Best Painted')).toBe(true)
  })

  it('TO can assign an award to a player', async () => {
    const caller = toCaller()
    const award = await caller.award.assign({
      awardId,
      recipientId: 'tp1',
    })
    expect(award).toBeDefined()
    expect(award!.recipientId).toBe('tp1')
  })

  it('non-TO cannot assign awards', async () => {
    const caller = playerCaller()
    await expect(
      caller.award.assign({
        awardId,
        recipientId: 'tp1',
      }),
    ).rejects.toThrow('Not authorized')
  })
})
