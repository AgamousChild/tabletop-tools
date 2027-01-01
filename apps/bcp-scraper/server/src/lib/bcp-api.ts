const BASE_URL = 'https://newprod-api.bestcoastpairings.com'
const GAME_SYSTEM_ID = 'WGMSzfKFYA'

export interface BcpEvent {
  id: string
  name: string
  startDate: string
  endDate: string
  city?: string
  state?: string
  country?: string
  latitude?: number
  longitude?: number
  rounds: number | null
  playerCount: number | null
  isTeamEvent: boolean
  isOnline: boolean | null
  gwoEvent: boolean | null
  pairingStyle: string | null
  currentRound: number | null
  statusStarted: boolean | null
  statusEnded: boolean | null
  playersCheckedIn: number | null
  playersActive: number | null
  playersDropped: number | null
  externalUrl: string | null
  scorecardId: string | null
  ownerName: string | null
  sourceCreatedAt: number | null
  sourceUpdatedAt: number | null
}

export interface BcpPairing {
  round: number
  table: number
  player1: { name: string; faction: string; listId?: string; userId?: string }
  player2: { name: string; faction: string; listId?: string; userId?: string }
  player1Game: { result: number; points: number } | null
  player2Game: { result: number; points: number } | null
}

// What BCP actually sends, verified 2026-08-06 by dumping every top-level key
// off /v2/events/{id} for all 403 scraped events. This interface used to
// describe only the handful of fields we chose to read, which is how
// dates.start — and with it event duration — was discarded without anyone
// noticing. Fields present on every event unless marked optional.
interface BcpEventRaw {
  id: string
  name: string
  dates: { start: string; end: string }
  location?: {
    city?: string
    state?: string
    country?: string
    point?: { latitude: number; longitude: number }
  }
  // Optional, and they really are absent: 6 of 403 events carry no
  // playerCounts at all (LVO XII among them). Typing them as required made
  // mapEvent throw on those, which is only survivable because the scrape path
  // reaches events via searchEvents rather than getEvent.
  status?: { numberOfRounds?: number; started?: boolean; ended?: boolean; currentRound?: number }
  playerCounts?: { total?: number; checkedIn?: number; active?: number; dropped?: number }
  format?: { teamEvent?: boolean; pairingStyle?: string }
  isOnlineEvent?: boolean
  /** Games Workshop official event. Present on 71 of 403; absent otherwise. */
  gwoEvent?: boolean
  externalUrl?: string
  scorecardId?: string
  owner?: { id?: string; firstName?: string; lastName?: string }
  created_at?: string
  updated_at?: string
}

/** Epoch ms, or null when the source field is missing or unparseable. */
function toEpoch(v: string | undefined): number | null {
  if (!v) return null
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : null
}

interface BcpPairingRaw {
  round: number
  table: number
  player1: {
    user: { id?: string; firstName: string; lastName: string }
    faction: string
    listId?: string | null
  }
  player2: {
    user: { id?: string; firstName: string; lastName: string }
    faction: string
    listId?: string | null
  }
  player1Game: { result: number; points: number }
  player2Game: { result: number; points: number }
}

function mapEvent(raw: BcpEventRaw): BcpEvent {
  return {
    id: raw.id,
    name: raw.name,
    startDate: raw.dates.start,
    endDate: raw.dates.end,
    city: raw.location?.city,
    state: raw.location?.state,
    country: raw.location?.country,
    latitude: raw.location?.point?.latitude,
    longitude: raw.location?.point?.longitude,
    // Null, not 0: a missing count must fall through to players.length at
    // ingest rather than overwrite a real roster size with zero.
    rounds: raw.status?.numberOfRounds ?? null,
    playerCount: raw.playerCounts?.total ?? null,
    isTeamEvent: raw.format?.teamEvent ?? false,
    isOnline: raw.isOnlineEvent ?? null,
    gwoEvent: raw.gwoEvent ?? null,
    pairingStyle: raw.format?.pairingStyle ?? null,
    currentRound: raw.status?.currentRound ?? null,
    statusStarted: raw.status?.started ?? null,
    statusEnded: raw.status?.ended ?? null,
    playersCheckedIn: raw.playerCounts?.checkedIn ?? null,
    playersActive: raw.playerCounts?.active ?? null,
    playersDropped: raw.playerCounts?.dropped ?? null,
    externalUrl: raw.externalUrl || null,
    scorecardId: raw.scorecardId ?? null,
    ownerName: raw.owner
      ? `${raw.owner.firstName ?? ''} ${raw.owner.lastName ?? ''}`.trim() || null
      : null,
    sourceCreatedAt: toEpoch(raw.created_at),
    sourceUpdatedAt: toEpoch(raw.updated_at),
  }
}

function mapPairing(raw: BcpPairingRaw): BcpPairing | null {
  // Skip BYEs (no player2)
  if (!raw.player1 || !raw.player2) return null

  return {
    round: raw.round,
    table: raw.table,
    player1: {
      name: `${raw.player1.user?.firstName || ''} ${raw.player1.user?.lastName || ''}`.trim(),
      faction: raw.player1.faction || '',
      listId: raw.player1.listId ?? undefined,
      userId: raw.player1.user?.id ?? undefined,
    },
    player2: {
      name: `${raw.player2.user?.firstName || ''} ${raw.player2.user?.lastName || ''}`.trim(),
      faction: raw.player2.faction || '',
      listId: raw.player2.listId ?? undefined,
      userId: raw.player2.user?.id ?? undefined,
    },
    player1Game: raw.player1Game
      ? { result: raw.player1Game.result, points: raw.player1Game.points }
      : null,
    player2Game: raw.player2Game
      ? { result: raw.player2Game.result, points: raw.player2Game.points }
      : null,
  }
}

export class BcpApiClient {
  private token: string
  private fetch: typeof globalThis.fetch

  constructor(token: string, fetchFn?: typeof globalThis.fetch) {
    this.token = token
    this.fetch = fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  }

  private headers(auth: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'client-id': 'web-app',
      env: 'bcp',
      'content-type': 'application/json',
    }
    if (auth) {
      h['authorization'] = `Bearer ${this.token}`
    }
    return h
  }

  private async request<T>(url: string, auth: boolean): Promise<T> {
    const resp = await this.fetch(url, { headers: this.headers(auth) })
    if (!resp.ok) {
      throw new Error(`BCP API error ${resp.status}`)
    }
    return resp.json() as Promise<T>
  }

  async searchEvents(params: {
    startDate: string
    endDate: string
    minPlayers: number
    minRounds: number
  }): Promise<BcpEvent[]> {
    // Exact URL format captured from BCP website network requests
    const qs = new URLSearchParams({
      limit: '40',
      sortAscending: 'false',
      sortKey: 'eventDate',
      startDate: `${params.startDate}T00:00:00Z`,
      endDate: `${params.endDate}T00:00:00Z`,
      gameSystemId: GAME_SYSTEM_ID,
      numberOfRounds: String(params.minRounds),
      numberOfPlayers: String(params.minPlayers),
    })
    const data = await this.request<{ data: BcpEventRaw[] }>(`${BASE_URL}/v2/events?${qs}`, true)
    return data.data.map(mapEvent)
  }

  async getEvent(eventId: string): Promise<BcpEvent> {
    const raw = await this.request<BcpEventRaw>(`${BASE_URL}/v2/events/${eventId}`, true)
    return mapEvent(raw)
  }

  async getPairings(eventId: string, round: number): Promise<BcpPairing[]> {
    const qs = new URLSearchParams({
      eventId,
      round: String(round),
      pairingType: 'Pairing',
    })
    const data = await this.request<{ active: BcpPairingRaw[] }>(
      `${BASE_URL}/v1/events/${eventId}/pairings?${qs}`,
      true,
    )
    return data.active.map(mapPairing).filter((p): p is BcpPairing => p !== null)
  }
}
