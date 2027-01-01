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

describe('card router', () => {
  it('TO can issue a yellow card', async () => {
    const caller = toCaller()
    const card = await caller.card.issue({
      tournamentId: 't1',
      playerId: 'tp1',
      cardType: 'YELLOW',
      reason: 'Slow play',
    })
    expect(card).toBeDefined()
    expect(card!.cardType).toBe('YELLOW')
    expect(card!.reason).toBe('Slow play')
  })

  it('TO can issue a red card', async () => {
    const caller = toCaller()
    const card = await caller.card.issue({
      tournamentId: 't1',
      playerId: 'tp1',
      cardType: 'RED',
      reason: 'Unsportsmanlike conduct',
    })
    expect(card).toBeDefined()
    expect(card!.cardType).toBe('RED')
  })

  it('non-TO cannot issue cards', async () => {
    const caller = playerCaller()
    await expect(
      caller.card.issue({
        tournamentId: 't1',
        playerId: 'tp1',
        cardType: 'YELLOW',
        reason: 'test',
      }),
    ).rejects.toThrow('Not authorized')
  })

  it('lists cards for tournament', async () => {
    const caller = toCaller()
    const cards = await caller.card.listForTournament({ tournamentId: 't1' })
    expect(cards.length).toBeGreaterThanOrEqual(2)
  })

  it('lists card history for player', async () => {
    const caller = toCaller()
    const cards = await caller.card.playerHistory({ playerId: 'tp1' })
    expect(cards.length).toBeGreaterThanOrEqual(2)
    expect(cards.every((c) => c.playerId === 'tp1')).toBe(true)
  })
})
