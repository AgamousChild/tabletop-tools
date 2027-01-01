import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchAndProcessMFM, parseMfmFactionYaml } from './mfm'

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

beforeEach(() => {
  mockFetch.mockReset()
})

const SAMPLE_YAML = `name: Test Faction
slug: test-faction
version: "1.0"
detachments:
  - name: Combat Patrol
    dp: 2
    objective: TAKE AND HOLD
    enhancements:
      - { name: Banner of Honour, points: 25 }
      - { name: Master Tactician, points: 15, leaderTo: [Captain, Lieutenant] }
  - name: Stealth Strike
    dp: 1
    objective: DISRUPTION
    unique: Acrobatic
    enhancements: []
units:
  - name: Veteran Squad
    pricing:
      - range: "[1,)"
        label: Your Unit Costs
        costs:
          - { models: 5, points: 90 }
          - { models: 10, points: 180 }
  - name: Honored Champion
    pricing:
      - range: "[1,2]"
        label: Your 1st to 2nd Units Cost
        costs:
          - { models: 1, points: 75 }
      - range: "[3,)"
        label: Your 3rd+ Unit Costs
        costs:
          - { models: 1, points: 90 }
    role: leader
    attachTo:
      - Veteran Squad
    wargear:
      - { item: Power Sword, points: 5 }
  - name: Old Marine
    pricing:
      - range: "[1,)"
        label: Your Unit Costs
        costs:
          - { models: 1, points: 60 }
    legends: true
`

/**
 * MFM v1.1 shape (BSData PR #25, 22/7/2026): faction-level `parent` on
 * SM-chapter files and per-enhancement `supportTo` mirroring `leaderTo`.
 */
const SAMPLE_YAML_V11 = `name: Black Templars
slug: black-templars
version: "1.1"
firstSeen: 2026-07-22
parent: Space Marines
detachments:
  - name: Righteous Crusaders
    dp: 2
    objective: TAKE AND HOLD
    enhancements:
      - { name: Sigismund's Seal, points: 25, leaderTo: [Marshal] }
      - { name: Tactica Frater, points: 15, supportTo: [Ancient, Apothecary] }
      - { name: Both Grants, points: 20, leaderTo: [Marshal], supportTo: [Apothecary] }
units:
  - name: Marshal
    pricing:
      - range: "[1,)"
        label: Your Unit Costs
        costs:
          - { models: 1, points: 80 }
    role: leader
    attachTo:
      - Sword Brethren Squad
`

/**
 * MFM v1.7 shape (Octolith-app/wh40k-11e-mfm, 9/12/2026): a detachment lists
 * `objectives` (a detachment can grant more than one Force Disposition), and a
 * unit can repeat with a `detachment` key carrying its price inside that
 * detachment only.
 */
const SAMPLE_YAML_V17 = `name: Test Faction
slug: test-faction
version: "1.7"
firstSeen: 2026-12-09
detachments:
  - name: Twin Purpose
    dp: 3
    objectives:
      - TAKE AND HOLD
      - PRIORITY ASSETS
    enhancements: []
  - name: Single Purpose
    dp: 1
    objectives:
      - DISRUPTION
    enhancements: []
units:
  - name: Star Shard
    pricing:
      - range: "[1,)"
        label: Your Unit Costs
        costs:
          - { models: 1, points: 330 }
  - name: Star Shard
    groupTitle: In The Twin Purpose Detachment
    detachment: Twin Purpose
    pricing:
      - range: "[1,)"
        label: Your Unit Costs
        costs:
          - { models: 1, points: 375 }
`

describe('parseMfmFactionYaml', () => {
  it('parses identity fields', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    expect(f.slug).toBe('test-faction')
    expect(f.name).toBe('Test Faction')
    expect(f.version).toBe('1.0')
  })

  it('parses detachments with enhancements', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    expect(f.detachments).toHaveLength(2)
    const cp = f.detachments[0]!
    expect(cp.name).toBe('Combat Patrol')
    expect(cp.dp).toBe(2)
    expect(cp.objective).toBe('TAKE AND HOLD')
    expect(cp.enhancements).toHaveLength(2)
    expect(cp.enhancements[1]!.leaderTo).toEqual(['Captain', 'Lieutenant'])
  })

  it('reads the v1.7 objectives list, joining multiple dispositions', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML_V17)
    expect(f.detachments.find((d) => d.name === 'Single Purpose')!.objective).toBe('DISRUPTION')
    expect(f.detachments.find((d) => d.name === 'Twin Purpose')!.objective).toBe(
      'TAKE AND HOLD / PRIORITY ASSETS',
    )
  })

  it('keeps a detachment-only price apart from the unit base price', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML_V17)
    const shards = f.units.filter((u) => u.name === 'Star Shard')
    expect(shards).toHaveLength(2)
    expect(shards[0]!.detachment).toBeUndefined()
    expect(shards[0]!.costing[0]!.costs[0]!.points).toBe(330)
    expect(shards[1]!.detachment).toBe('Twin Purpose')
    expect(shards[1]!.costing[0]!.costs[0]!.points).toBe(375)
  })

  it("repairs the upstream title-casing of possessives (Medusa'S → Medusa's)", () => {
    const f = parseMfmFactionYaml(
      SAMPLE_YAML_V17.replace('name: Twin Purpose', "name: Medusa'S Wrath").replace(
        '- name: Star Shard\n    pricing',
        '- name: Forgefather\u2019S Seekers\n    pricing',
      ),
    )
    expect(f.detachments[0]!.name).toBe("Medusa's Wrath")
    expect(f.units[0]!.name).toBe('Forgefather\u2019s Seekers')
  })

  it('preserves unique-detachment marker', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    const stealth = f.detachments.find((d) => d.name === 'Stealth Strike')!
    expect(stealth.unique).toBe('Acrobatic')
  })

  it('parses size-tier pricing (5 vs 10 models)', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    const vet = f.units.find((u) => u.name === 'Veteran Squad')!
    expect(vet.costing).toHaveLength(1)
    expect(vet.costing[0]!.costs).toEqual([
      { models: 5, points: 90 },
      { models: 10, points: 180 },
    ])
  })

  it('parses repeat-cost via interval ranges', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    const champ = f.units.find((u) => u.name === 'Honored Champion')!
    expect(champ.costing).toHaveLength(2)
    expect(champ.costing[0]!.range).toBe('[1,2]')
    expect(champ.costing[1]!.range).toBe('[3,)')
    expect(champ.costing[0]!.costs[0]!.points).toBe(75)
    expect(champ.costing[1]!.costs[0]!.points).toBe(90)
  })

  it('captures leader role and attachTo list', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    const champ = f.units.find((u) => u.name === 'Honored Champion')!
    expect(champ.role).toBe('leader')
    expect(champ.attachTo).toEqual(['Veteran Squad'])
  })

  it('captures wargear items', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    const champ = f.units.find((u) => u.name === 'Honored Champion')!
    expect(champ.wargear).toEqual([{ item: 'Power Sword', points: 5 }])
  })

  it('preserves legends flag', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    const old = f.units.find((u) => u.name === 'Old Marine')!
    expect(old.legends).toBe(true)
  })

  it('throws on missing required fields', () => {
    expect(() => parseMfmFactionYaml('detachments: []\nunits: []')).toThrow()
  })
})

describe('parseMfmFactionYaml — v1.1 additive fields (BSData PR #25)', () => {
  it('captures faction-level parent for SM-chapter YAMLs', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML_V11)
    expect(f.parent).toBe('Space Marines')
  })

  it('omits parent when the field is absent (10e-shaped faction)', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML)
    expect(f.parent).toBeUndefined()
  })

  it('omits parent when the field is an empty string', () => {
    const yaml = `name: X
slug: x
version: "1.1"
parent: ""
detachments: []
units: []
`
    const f = parseMfmFactionYaml(yaml)
    expect(f.parent).toBeUndefined()
  })

  it('captures supportTo on enhancements (Support-role grant)', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML_V11)
    const rc = f.detachments[0]!
    const tactica = rc.enhancements.find((e) => e.name === 'Tactica Frater')!
    expect(tactica.supportTo).toEqual(['Ancient', 'Apothecary'])
    expect(tactica.leaderTo).toBeUndefined()
  })

  it('captures leaderTo and supportTo independently on the same enhancement', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML_V11)
    const both = f.detachments[0]!.enhancements.find((e) => e.name === 'Both Grants')!
    expect(both.leaderTo).toEqual(['Marshal'])
    expect(both.supportTo).toEqual(['Apothecary'])
  })

  it('omits supportTo when the field is absent (10e enhancement shape)', () => {
    const f = parseMfmFactionYaml(SAMPLE_YAML_V11)
    const seal = f.detachments[0]!.enhancements.find((e) => e.name === "Sigismund's Seal")!
    expect(seal.leaderTo).toEqual(['Marshal'])
    expect(seal.supportTo).toBeUndefined()
  })
})

describe('fetchAndProcessMFM', () => {
  it('skips when commit SHA matches', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ sha: 'sha-x' }),
    })
    const result = await fetchAndProcessMFM('sha-x')
    expect(result.skipped).toBe(true)
    expect(result.factions).toHaveLength(0)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('fetches and parses faction YAMLs', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ sha: 'sha-y' }),
    })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          tree: [
            { path: 'data/meta.yaml', type: 'blob', url: '', sha: '' }, // skipped
            { path: 'data/test-faction.yaml', type: 'blob', url: '', sha: '' },
            { path: 'README.md', type: 'blob', url: '', sha: '' }, // skipped
          ],
        }),
    })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      text: () => Promise.resolve(SAMPLE_YAML),
    })

    const result = await fetchAndProcessMFM()
    expect(result.skipped).toBe(false)
    expect(result.commitSha).toBe('sha-y')
    expect(result.factions).toHaveLength(1)
    expect(result.factions[0]!.slug).toBe('test-faction')
    expect(result.factions[0]!.units).toHaveLength(3)
  })

  it('continues on individual file parse errors', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ sha: 'sha-z' }),
    })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          tree: [{ path: 'data/bad.yaml', type: 'blob', url: '', sha: '' }],
        }),
    })
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 })

    const result = await fetchAndProcessMFM()
    expect(result.skipped).toBe(false)
    expect(result.factions).toHaveLength(0)
  })
})
