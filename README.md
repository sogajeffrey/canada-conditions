# Canada Conditions — canada.jeffventures.org

A single-page dashboard showing, at a glance:

- **Roads to the mountains** — DriveBC road events for Hwy 99 (Sea-to-Sky),
  Hwy 1 (Trans-Canada, BC), Hwy 5 (Coquihalla), Hwy 97 (Okanagan), Hwy 3
  (Crowsnest), Hwy 93 (Banff–Radium / Icefields Parkway), Hwy 95
  (Golden–Radium), Hwy 23 (Revelstoke) and Hwy 16 (Yellowhead, BC).
  Alberta highways (Trans-Canada AB, Icefields Parkway AB, Yellowhead AB)
  have no usable live feed, so those cards link out to 511 Alberta.
- **Resorts** — lift status where available + 3-day snow forecast for 28
  western Canada resorts (BC + Alberta): 9 on Ikon, 5 on Epic, 12 on Indy,
  2 Independent (Whitewater, Marmot Basin). A pass filter
  (All / Ikon / Epic / Indy / Independent) with counts filters the resort
  grid; every card shows its pass badges, and every resort name links to
  its official site.
- **Weather** — today + next 6 days for 26 towns, in metric (cm, °C,
  km/h). Open-Meteo multi-model forecast with snow level and day/night
  splits for the 12 major places. The same pass filter chips sit above
  the weather cards and share one selection with the resort grid. Each
  card links to the official Environment Canada forecast for that place.

Hosted entirely on the **Cloudflare Workers free tier** — no server, no keys,
no paid services. The Worker serves the page and fetches all the live data
server-side (which also avoids browser CORS problems).

## How it works

```
Browser ──► Worker (canada.jeffventures.org)
              ├─ /api/conditions ──► DriveBC Open511 events (1 call, active
              │                    │  events filtered by highway in the Worker)
              │                    ├─ Direct lift status: POWDR JSON API
              │                    │  (SilverStar), Mt. Norquay's own
              │                    │  conditions page (HTML), Vail status
              │                    │  page (Whistler Blackcomb — usually
              │                    │  Akamai-blocked)
              │                    └─ Open-Meteo multi-model forecast + hourly
              │                       snow level (26 towns + 28 resorts)
              └─ /* ──► static index.html from ./public
```

- `/api/conditions` is cached for **5 minutes** (Cache API + `Cache-Control`),
  so repeat visitors don't hammer the sources.
- One conditions call makes **~5 upstream fetches** (1 Open511 + 1 POWDR +
  1 Norquay + 1 Whistler + 2 Open-Meteo), under the Workers free-tier
  limit of 50 subrequests per request. Worst case with one retry each for
  POWDR and Norquay: 7 fetches.
- **Lift status is thin for Canada — by design, not by accident.** Only 3
  of 28 resorts have a fetchable direct source (see table below). The rest
  publish lift status via client-side JavaScript, behind bot protection,
  or not at all in a structured form. The page shows "Status unavailable"
  with a link to the resort site rather than guessing. Liftie is
  bot-blocked from the Worker and is not attempted at all (25 attempts
  would only burn subrequests).
- **Season passes:** each resort carries a `passes` array (`ikon` /
  `epic` / `indy`, or `[]` for no major pass), verified Dec 1, 2026
  against the official pass rosters (ikonpass.com destinations,
  epicpass.com / Resorts of the Canadian Rockies, indyskipass.com
  Canada roster). Whitewater and Marmot Basin are on no Ikon/Epic/Indy
  roster for 2026-27 (Marmot is on Mountain Collective, 2 days — not a
  filter pass, same as Sugar Bowl on the Tahoe site), so they show as
  Independent.
- **Resort-reported snow:** no verified source exists for western Canada
  (no Alterra/mtnpowder resort here — Tremblant and Blue Mountain are
  the only Canadian mtnpowder resorts; POWDR has no snow endpoint), so
  resort cards show the Open-Meteo snow forecast only.
- The page auto-refreshes every 10 minutes. Without the Worker (e.g. the
  preview), it fetches the Open-Meteo forecast directly in the browser and
  shows labeled sample road data from Dec 1, 2026.

## Files

| File | What it is |
|---|---|
| `public/index.html` | The whole dashboard (HTML + CSS + JS, no framework) |
| `src/worker.js` | Worker: serves the page, aggregates `/api/conditions` |
| `wrangler.toml` | Worker name, entrypoint, static-assets config |
| `README.md` | This guide |
| `research/canada-sources-dec2026.md` | Source research notes (what worked, what didn't, why) |

## Deploy (Jeff — on your Cloudflare account)

### 1. Prerequisites

- A Cloudflare account with the **jeffventures.org** zone active on
  Cloudflare (DNS managed there).
- Node.js 18+ and npm on your Mac (`node -v` to check; install from
  https://nodejs.org if needed).

### 2. Deploy the Worker

```bash
cd ~/canada-site            # wherever you put these files
npx wrangler login         # opens Cloudflare in your browser — approve it
npx wrangler deploy        # uploads the Worker + the page
```

First deploy gives you a `*.workers.dev` URL, e.g.
`https://jeffventures-canada.<your-subdomain>.workers.dev`. Open it and check
that the page loads and `/api/conditions` returns JSON
(`https://<that-url>/api/conditions`).

### 3. Attach canada.jeffventures.org

In the Cloudflare dashboard:

1. **Workers & Pages** → click **jeffventures-canada** → **Settings** →
   **Domains** → **Add custom domain** → enter `canada.jeffventures.org` →
   **Add domain**. Cloudflare creates the DNS record for you.
2. (Alternative: add a `CNAME` in **DNS → Records**: name `canada`, target
   `jeffventures-canada.<your-subdomain>.workers.dev`, proxied/on.)

Wait a minute for DNS, then open https://canada.jeffventures.org. The lock
icon should show a valid certificate — Cloudflare issues it automatically.

### 4. Verify

- Page loads, "Live · via Cloudflare Worker" pill is green.
- Roads show DriveBC event badges (BC) and "Check Alberta 511" (AB).
- Resorts show lift counts for SilverStar and Mt. Norquay; Whistler
  Blackcomb will likely say "Status unavailable" (Akamai-blocked) and the
  rest link out to their resort sites.
- `/api/health` returns `{"ok": true, ...}`.

### 5. Updating later

Edit `public/index.html` or `src/worker.js`, then run
`npx wrangler deploy` again. That's it — no server to restart.

## Free-tier limits to know about

- **100,000 requests/day** on the Workers free tier. Each page load is
  ~2 requests (page + API call), and the API response is cached 5 minutes,
  so this site would need ~50k visitors/day to come close. No risk of a bill
  — Cloudflare doesn't charge overages on the free tier; requests past the
  limit just get an error page until the next day.
- **CPU time**: 10 ms per request on free tier (the aggregation is mostly
  waiting on upstream fetches, which don't count against CPU).
- **No Cron Triggers on free tier** — not needed; data is fetched on demand
  and cached.
- **No secrets/keys** — every source here is a free public feed.

## Data sources (verified live Dec 1, 2026)

| Source | URL | What it gives | Notes |
|---|---|---|---|
| DriveBC Open511 API | `https://api.open511.gov.bc.ca/events?status=ACTIVE&limit=500` | Active road events (incidents, construction, closures) for all BC highways, with road name, severity, description, GeoJSON geometry | Free open data, no key, OGL-BC licence. **One call per conditions request** — a second call within seconds returned 429 during research, so the Worker fetches once and filters by highway in code. Events have no chain-control equivalent; badges are "No reported events" / "minor events" / "Major disruption reported" |
| Alberta 511 | `https://511.alberta.ca/` | Nothing fetchable — session-based map app; `GetGeoJson` endpoints return empty bodies | AB road cards link out to 511 Alberta. If Alberta ever publishes a feed, wire it the same way as Open511 |
| POWDR JSON API | `https://api.skisilverstar.com/api/v1/dor/drupal/lifts` | Live lift status for SilverStar | Plain JSON array of lifts with `status` (`open`/`closed`/…). No key. POWDR has **no snow endpoint**, so no resort-reported snow |
| Mt. Norquay conditions page | `https://banffnorquay.com/conditions/` | Live lift status for Mt. Norquay | Server-rendered Elementor page; each lift is a `jet-toggle` row with a `lift-status is-open/is-closed` span. Verified live Dec 1, 2026 (6 lifts, 2 open). Parser dedupes by lift name |
| Vail status page | `https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx` | Live lift status for Whistler Blackcomb | Same embedded-JSON (`FR.TerrainStatusFeed`) parser as the Tahoe site. **Akamai-blocked from datacenter fetches** (1,868-byte error page), so Whistler usually shows "unavailable" — the fetcher stays in case the Worker's egress works |
| Season-pass rosters | ikonpass.com destinations, epicpass.com / RCR, indyskipass.com/our-resorts/canada | Which of Ikon / Epic / Indy each resort is on, 2026-27 | Verified Dec 1, 2026. Ikon: Banff Sunshine, Lake Louise, Mt Norquay (7 days combined SkiBig3), Revelstoke, Panorama, Red Mountain, Sun Peaks, SilverStar, Cypress (7 days each). Epic: Whistler Blackcomb (unlimited) + Fernie, Kicking Horse, Kimberley, Nakiska (7 days shared RCR pool). Indy: Apex, Big White, Castle Mountain, Hudson Bay, Manning Park, Mt. Washington, Murray Ridge, Shames, Sasquatch, Phoenix, Pass Powderkeg, Fairmont Hot Springs (2 days each; sold out for 2026-27). **Not** Indy in 2026-27: Whitewater, Powder King, Troll (absent from the official Canada roster). Marmot Basin is on Mountain Collective (2 days), not a filter pass |
| Open-Meteo | `https://api.open-meteo.com/v1/forecast` | 7-day multi-model forecast (best_match, GFS, ECMWF IFS, ICON) for all 54 locations + hourly snowfall/freezing level for 12 major places | Free, no key, CORS-enabled. Metric units (cm/°C/km/h). The model spread gives the snowfall range; hourly data gives the snow level and day/night splits |
| Environment Canada | `https://weather.gc.ca/en/location/index.html?coords=<lat>,<lon>` | Official EC forecast, linked per weather card | EC's citypage XML needs dated-file discovery on the MSC Datamart (one listing fetch per province + one file per place) — not wired in. The link is the official fallback |
| Resort lift/run totals | Wikipedia infoboxes (resort figures) for the majors; OpenSkiMap for the small Indy hills | Static lift/run counts shown on each card | Small-hill run counts (Manning Park, Shames, Sasquatch, Murray Ridge, Phoenix, Pass Powderkeg, Fairmont) are OpenSkiMap segment counts. Norquay's lift total (6) matches its live status list; Whistler 36 = Wikipedia's 19+17 breakdown (OSM agrees) |
| OpenSkiMap | `https://api.openskimap.org/search?query=<name>` | Resort coordinates (centroids) and lift/run statistics | Static data only — no live lift status. SilverStar's centroid was fixed to the village (50.3599,-119.0581) after a bad search match |

### What was checked and rejected

- **Alterra mtnpowder feed** — the only Canadian resorts on it are
  Tremblant (QC) and Blue Mountain (ON); no western Canada resort uses
  it. Verified live: `v4.mtnfeed.com/resorts/blue-mountain.json` works
  (resortId 3); there is no BC/AB equivalent.
- **RCR snow-report pages** (Fernie, Kicking Horse, Kimberley, Nakiska)
  — lift status renders client-side into empty `snowReport*Status` divs;
  the data endpoint could not be identified (theme JS files contain no
  fetch URL; the `t3.skifernie.com` host times out). Unavailable.
- **Lake Louise, Banff Sunshine, Revelstoke, Panorama, RED, Sun Peaks,
  Cypress, Whitewater, Big White, Castle, Marmot + the small Indy hills**
  — conditions pages are JS-driven or have no server-rendered lift
  status. Unavailable; cards link to the resort site.
- **Liftie** (`liftie.info/api/resort/<slug>`) — connection terminated
  from the harness (bot protection), same as the Tahoe site. Not
  attempted in the Worker at all.
- **Environment Canada citypage XML** — current path is
  `dd.weather.gc.ca/today/citypage_weather/{PROV}/{HH}` with dated
  filenames; wiring it would cost 2 listing fetches + up to 26 file
  fetches per request. Not worth it for a forecast Open-Meteo already
  covers; EC is linked instead.
- **Snowdata.ai MCP** — untested end-to-end (see the Tahoe research
  doc); a possible future source for resort-reported snow/lifts if it
  proves reachable from a Worker.

## Troubleshooting

- **Page loads but roads say "Status unavailable"**: check
  `/api/conditions` in your browser. If it 502s, an upstream source is down
  (usually DriveBC Open511 rate-limiting — it 429s on rapid repeat calls;
  the 5-minute cache normally prevents this). The page keeps working off
  the other sources.
- **SilverStar / Norquay lift status always unavailable**: the direct
  source is likely failing or the page markup changed. Open the POWDR API
  URL or the Norquay conditions page in your browser — if it loads there
  but not via the Worker, it's bot protection; the resort links still work.
- **Custom domain shows a Cloudflare error**: DNS can take a few minutes.
  Check **DNS → Records** for the `canada` record and that the Worker has the
  custom domain attached under **Settings → Domains**.
- **`wrangler deploy` fails on the assets binding**: make sure your wrangler
  is recent (`npx wrangler --version`, want 3.x+). `npm i -g wrangler` to
  upgrade.
