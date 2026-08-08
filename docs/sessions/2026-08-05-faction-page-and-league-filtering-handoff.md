# Handoff — faction page fixes shipped; league/online filtering designed, not built

**Shipped and live.** PR #156 merged to `main` as `b8fcffe` (merge commit, 24 commits
preserved — Micah does not want squash). Branch `fix/timeline-chart`. CI green.
Deployed and verified on `tabletop-tools.net/new-meta/`.

The open work is at the bottom: **excluding leagues and online events from the meta.**
The evidence is already gathered — read that section before touching BCP, it will save
you an hour and two wrong turns.

---

## What shipped

Five bugs, four of which were invisible because every signal said things were fine.

| | |
|---|---|
| Faction page ignored the meta window | Frame/granularity lived in `Dashboard`'s `useState`; navigating unmounted it, so `FactionDetail` queried with no frame and the server fell back to its own default. The URL hash owns them now (`?frame=&g=`). |
| Top lists ignored the frame | `WHERE ep.faction_id = ?` and nothing else, while every sibling query filtered `meta_for_id`. "Top lists" meant "anyone who ever placed well" — the GSC page led with a November 2024 event. |
| Timeline ignored the frame | Pulled every Month frame in the database, so the chart spanned 2024-09 → 2026-08 next to figures scoped to one quarter. |
| Win-rate chart plotted the wrong variable | Bar heights were `games / maxGames` — sample size, with win rate only as the bar colour. Now an SVG line with a 50% parity reference. |
| **Parser corrupted newline-bearing lists** | `findNameStart` scans back for the last lowercase→uppercase transition. On a newline-delimited list the preceding char is `\n`, so nothing matched, it fell through to "first capital in the preceding text", and every unit name absorbed all the units before it. Stored `parseStatus: "ok"` while doing it. |

Army lists now render from the parsed `list_ttt` in three layouts (Roster / Ledger /
Tiles) with a cycle button, remembered in `localStorage`. They were previously dumped
into a `<pre>` as raw `list_text` — which BCP delivers with **every newline stripped**,
so it was one run-on string. A sampled GSC list: 2,794 characters, zero line breaks.

`meta-frame-scope.test.ts` pins the scoping. Its fixture puts the better placement on
the out-of-frame event, so an unfiltered query is guaranteed to surface it — all five
tests fail against the previous router.

---

## Changes made outside git — these are not recoverable from code

**Turso data.** `parsePendingLists` had a hardcoded `2026-01-01` cutoff, so 23,533
lists from 2024–2025 had never been parsed. Backfilled. Then the parser fix above
invalidated 6,342 newline-bearing parses, which were cleared and re-parsed.

Verified at the time: 36,223 lists stored, **0 unparsed**. The ok/partial/failed split
was last measured mid-re-parse and is *not* re-verified — any query touching `list_ttt`
across all rows now times out on Turso (see gotchas).

`--retry-newlines` on `scripts/parse-lists.ts` selects on *input shape*
(`instr(list_text, char(10)) > 0`), because `--retry-failed` cannot see those rows —
they were all `"ok"`.

**Cloudflare.** Six `tabletop-tools-{app}` Pages projects deleted, and their six
dangling CNAMEs removed from DNS. The zone went from 11 records to 5 (apex, `auth`,
two email records, DKIM). Everything now serves from the single `tabletop-tools`
gateway project.

Those projects were orphaned by the February 2026 consolidation (`ece8879`), which
moved every SPA into the gateway and deleted the per-app `wrangler.toml` files but not
the Cloudflare projects. They kept serving a frozen five-month-old copy of each app on
`{app}.tabletop-tools.net`, with auth CORS-blocked because the auth Worker only ever
trusted the apex origin — a working-looking sign-in page that could not sign anyone in.

---

## Open work: exclude leagues and online events

Micah wants league events and online/TTS events out of the meta **and** out of the
event list. Nothing has been built. The design below is settled; the schema work is not.

> **Built and live, 2026-08-07.** Read the rest of this section for the evidence, but
> the decisions changed in two places:
>
> - **The `< 20 games` half of the rule was dropped.** It kept the 11 worst offenders,
>   because game count *is* a league's weight in the meta — Liga de Veteranos (447
>   games), Leodis Competitive League (322), Wargamers Welcome (384). Duration alone
>   separates cleanly: longest real event 3.4 days, shortest league 30.3, nothing in
>   between. Threshold is 7 days, sitting in a 27-day empty band.
> - **Online GTs are kept, not excluded.** `isOnlineEvent` is not an exclusion
>   criterion; long online events whose name matches `\bGT\b|grand tournament` are
>   rescued. That keeps all 3 online GTs and still drops every online league.
>
> Result: 46 events excluded, 2,332 pairings out of the rollups, 104 junk frames
> deleted. `classifyMetaEvent()` in `packages/server-core/src/meta-event-classify.ts`
> owns the rule; migrations 0021 and 0022 add the columns.
>
> **The frames were the bigger half, and this section does not mention them.**
> `generateFrames()` derives Event/Weekend/Month/Quarter frames from each event's
> date, so leagues minted `quarter:2026:4`, `month:2026-12`, `weekend:2027-01-02` and
> 46 Event frames of their own. Filtering games out of the rollups leaves those
> frames in place, empty and still selectable — and one of them had already become
> the default once, per the comment in `resolveDefaultFrame`. Excluding a league from
> the rollups is not enough; it must not generate a frame at all.

### The rule (Micah's, and it is the right one)

> Any event lasting more than one week with fewer than 20 games.

Duration separates them with a gap you could drive a truck through:

```
Leodis Competitive League            181.3 days   isOnlineEvent=false
Wargamers Welcome Global Online GT    40.0 days   isOnlineEvent=true
LVO XII Warhammer 40k Champs           2.5 days   isOnlineEvent=false
Kalispell Crusade GT                   1.5 days   isOnlineEvent=false
War in the Wastelands GT               1.4 days   isOnlineEvent=false
War in the Wastelands Narrative        0.5 days   isOnlineEvent=false
```

Real events are 0.5–2.5 days; leagues are 40–181. Nothing sits near the boundary.

### The blocker

`meta_events` stores a single `date` column. `bcp-api.ts` maps **both** `dates.start`
and `dates.end`, and `scrape.ts:253` keeps only `end`. **Duration is discarded at
ingest.** Neither `meta_pairings` nor `fact_game_results` carries a timestamp either —
every game inherits the event's one date.

So this needs a schema column plus a backfill of 403 events. `BcpApiClient.getEvent()`
already exists and `meta_events.source_id` holds the BCP id, so it is 403 calls and no
re-scrape of pairings.

> **Correction, 2026-08-07.** The paragraph above is right about the code and wrong
> about the data. `scrape.ts:253` does read `event.endDate`, but the value actually
> stored in `meta_events.date` is the event's **start**, at local midnight, on every
> row checked:
>
> ```
> Leodis Competitive League   BCP start 2025-12-01T10:00Z   BCP end 2026-05-31T18:00Z
>                             stored date 2025-12-01T05:00Z
> LVO 2025 40k Champs         BCP start 2025-01-16T18:00Z   BCP end 2025-01-20T02:45Z
>                             stored date 2025-01-16T05:00Z
> ```
>
> So `date` could not be used as the interval end — `(date - start_date)` came out at
> roughly zero or slightly negative. Migration 0022 adds an explicit `end_date` rather
> than redefining `date`, because every frame, rollup and cube row is keyed on `date`
> as it stands and moving it would silently re-bucket the entire meta.

### What BCP actually returns

This is the important part. **Our TypeScript interfaces are what we chose to read, not
what the API sends** — they are evidence about our code, not about BCP. That blind spot
is exactly how `dates.start` got dropped without anyone noticing.

Raw `/v2/events/{id}` top-level keys:

```
boardGameEvent, bracketPairings, countLabel, countString, created_at, dates,
description, eventImage, eventUsers, externalUrl, featured, flags, following,
format, gameSystem, id, isOnlineEvent, isTO, leagues, listsDetails, location,
metrics, name, owner, playerCounts, scorecardId, softScores, sponsored, status,
teamEventOptions, ticketing, updated_at
```

> **Added 2026-08-07**, from dumping all 403 payloads rather than one sample. Keys the
> list above missed, with the number of events carrying each:
>
> ```
> gameStore 108/403, podRound 72/403, gwoEvent 71/403,
> teamPlayerCounts 6/403, onlineEventLink 3/403, teamScorecardId 3/403
> ```
>
> `leagues` is on 366/403, not all of them, and `playerCounts` / `eventUsers` /
> `countLabel` / `countString` are absent on 6 — including LVO XII. `mapEvent` read
> `raw.playerCounts.total` unguarded and threw on those; it only never fired in
> practice because the scrape path reaches events through `searchEvents`, not
> `getEvent`.

- `dates: {start, end}` — both present. This is the duration.
- **`isOnlineEvent`** — a real boolean, and it is correct. `true` only for the Global
  Online GT among those sampled. TTS/online filtering needs no name matching.
- `created_at` on every **pairing** (`/v1/events/{id}/pairings`) — round 1 of a 2-day
  GT was stamped `2026-07-25T14:55:45.960Z`. Real per-game timestamps exist if wanted.

### Dead ends — do not repeat these

- **`meta_events.format` is useless here.** Only ever `GT`, `Major`, `Super Major`,
  `RTT`. Every league is labelled `GT`.
- **`format.leagueEvent` is a trap.** It exists in the payload, it is named exactly
  what you want, and it is `false` on all 400 events that fetched — including
  "TAGS 40K League, Season 2", which runs 178 days. Do not reach for it.
- **Nothing structural separates an online GT from an online league.** Wargamers
  Welcome Global Online GT (40 days, 384 games) and Art of War TTS League Season 1
  (48 days, 259 games) both run 5 rounds and are identical in every field. The name
  is the only signal, which is why the GT-name rescue in `classifyMetaEvent` exists
  and is scoped to online events.
- **The `leagues` field is a red herring.** Every event carries it, including LVO and
  War in the Wastelands — and the latter shares a league id (`BYaaUfKum7z0`) with
  Kalispell Crusade GT. It is BCP's organiser grouping, not a "this is a league" flag.
- **Name matching is worse than duration.** A `crusade|campaign` regex flags
  Kalispell Crusade GT (204 games), the UKTC Macharian Crusade RTT (100 games) and
  The Black Crusade Open XI — all real events. `season` flags SHOGUN CUP 2026 Season 2.
  `online` flags Wargamers Welcome Global Online GT, a legitimate 768-game major.
  Duration gets all of these right.

### Open question for Micah — he had not answered when the session ended

What to store: just `start_date` + `is_online`, or the per-game timestamps too?

He also asked, and it is worth carrying forward: *why don't we store all the columns?*
There is no size, time or performance reason — 403 events is nothing. It is the root
CLAUDE.md "no hoarding" rule, and here it backfired. That rule is aimed at bulk (dice
photos, list text, raw payloads); applying it to cheap scalars off a rate-limited API
you cannot cheaply re-query is the wrong trade. `dates.start`, `isOnlineEvent`,
`status.started`/`ended` and `format.teamEvent` are four columns that would have cost
nothing and would have avoided the 403-call backfill now required.

### Caveat

`Art of War TTS League Season 1` errored on fetch — no `dates` on the response. Some
older events will not backfill cleanly. The filter must handle a missing duration
rather than assume one.

> **Confirmed, and the fetch failures are not stable.** Art of War fetched fine on the
> next run; three different events 404 instead. `classifyMetaEvent` never excludes on
> unknown duration — one of the permanent 404s is *Show Me Showdown Warhammer 40k
> Championships*, which carries 423 games.

---

## Found while doing this, and much larger: May 2026 has no pairings

76 of 77 May 2026 events have zero `meta_pairings` rows. 71 of them have player rows,
so the scrape wrote events and players and then failed on pairings. June and July are
healthy only because `scrape-jun-jul.ts` backfilled exactly that window; May was never
covered.

Missing from every rollup: THE BRISTOL 40K SUPER MAJOR (338 players), Warhammer Open
Dallas (296), GERMAN SUPER MAJOR 2026 (257), Bay Area Open (161) and ~73 others —
4,627 players in total. This distorts the meta considerably more than the 46 leagues
did. Find out why that run lost pairings before re-running it.

---

## Gotchas found this session

- **`app_deploy`'s client step used to be a no-op for users.** Fixed in this PR: it now
  runs the gateway. `tabletop-tools.net/{app}/` is served by the `tabletop-tools`
  gateway project, which builds all nine SPAs. There is no per-app client deploy any
  more. `deploy_gateway` replaces `app_deploy_client`.
- **`.env` has three Cloudflare tokens with inconsistent scopes.** `CF_FULL_API_TOKEN`
  does Pages but cannot read DNS. `CLOUDFLARE_API_TOKEN` reads *and writes* DNS but not
  Pages. None has Rulesets, so Cloudflare Redirect Rules are unavailable from the CLI.
  An "Authentication error" from the CF API usually means wrong token, not no access.
- **Deleting a Pages project requires detaching its custom domains first**, and wrangler
  has no `pages domain` command — use the API
  (`DELETE /accounts/{acc}/pages/projects/{p}/domains/{domain}`).
- **Do not pipe `gh run watch` into anything.** `gh run watch --exit-status | tail`
  reports *tail's* exit code, so a failed CI run looks green. Redirect to `/dev/null`
  and read `$?`, then confirm with `gh run view --json conclusion`.
- **Turso closes the connection on long scans.** Anything aggregating over `list_ttt`
  across all 36k rows, or joining `meta_event_players` to `meta_events` with `strftime`,
  now fails with `fetch failed`. Narrow the query or count one status at a time.
- **Workers and Pages projects share a namespace visually but not actually.** Both are
  named `tabletop-tools-{app}`; deleting the Pages projects did not touch the Workers.
  Verified after the fact — the API kept serving.
