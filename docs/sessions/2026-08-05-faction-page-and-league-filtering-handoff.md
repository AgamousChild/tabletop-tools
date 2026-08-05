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

- `dates: {start, end}` — both present. This is the duration.
- **`isOnlineEvent`** — a real boolean, and it is correct. `true` only for the Global
  Online GT among those sampled. TTS/online filtering needs no name matching.
- `created_at` on every **pairing** (`/v1/events/{id}/pairings`) — round 1 of a 2-day
  GT was stamped `2026-07-25T14:55:45.960Z`. Real per-game timestamps exist if wanted.

### Dead ends — do not repeat these

- **`meta_events.format` is useless here.** Only ever `GT`, `Major`, `Super Major`,
  `RTT`. Every league is labelled `GT`.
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
