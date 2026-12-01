# Canada site — source research notes

Researched Dec 1, 2026, from a Node harness on this VM (datacenter IP).
Results marked "verified live" were actually fetched. Anything else was not
confirmed from a live fetch — do not build on it without a test.

## Resort list (28) — pass assignments verified Dec 1, 2026

| Resort | Pass | Source |
|---|---|---|
| Whistler Blackcomb | Epic (unlimited) | epicpass.com via slopeward/zrankings/onthesnow (epicpass.com itself Akamai-blocked) |
| Banff Sunshine, Lake Louise, Mt Norquay | Ikon (7 days combined, SkiBig3) | ikonpass.com destinations; skitourism.org (checked Sep 10, 2026) |
| Revelstoke, Panorama, Red Mountain, Sun Peaks, SilverStar, Cypress | Ikon (7 days each) | ikonpass.com destinations (Sun Peaks confirmed on its own Ikon page + ikonpass.com/sun-peaks-resort); skimag Mar 6, 2026 |
| Fernie, Kicking Horse, Kimberley, Nakiska | Epic (7 days shared RCR pool) | epicpass.com via slopeward (as of Nov 1, 2026), zrankings, onthesnow |
| Apex, Big White, Castle Mountain, Hudson Bay, Manning Park, Mt. Washington, Murray Ridge, Shames, Sasquatch, Phoenix, Pass Powderkeg, Fairmont Hot Springs | Indy (2 days each) | indyskipass.com/our-resorts/canada, fetched live Dec 1, 2026 |
| Whitewater | Independent | Absent from the official Indy Canada roster (0 hits on the page) |
| Marmot Basin | Independent (Mountain Collective, 2 days) | Not on Ikon/Epic/Indy rosters; alpinehito cites the Mountain Collective roster |

Not Indy in 2026-27 (checked against the official Canada roster):
Whitewater, Powder King, Troll Mountain — all absent from
indyskipass.com/our-resorts/canada. They were Indy partners in past
seasons; they are not on the 2026-27 roster.

## Lift-status sources — what worked

| Resort | Source | Live result Dec 1, 2026 |
|---|---|---|
| SilverStar | POWDR JSON API `api.skisilverstar.com/api/v1/dor/drupal/lifts` | 200, JSON array of lifts with `status` (all closed at check; notes "Closed for the season", updated Dec 1, 2026) |
| Mt. Norquay | `banffnorquay.com/conditions/` (server-rendered Elementor) | 200, 750 KB; 6 lifts parsed from `jet-toggle__label-text` + `lift-status is-open/is-closed` spans: North American Closed, Spirit Closed, Sundance Carpet Open, Cascade Open, Mystic Closed, Rundle Closed (2/6 open). Snow-report text on the same page confirms "2 lifts open" |
| Whistler Blackcomb | Vail status page, `FR.TerrainStatusFeed` JSON | 200, 1,868 bytes = Akamai error page. Fetcher kept in code in case Worker egress works |

## Lift-status sources — what did NOT work

- **RCR (Fernie, Kicking Horse, Kimberley, Nakiska):** snow-report pages
  render lift status client-side into empty `snowReport*Status` divs.
  Theme JS (`rcr_conditionsstatus.js`, `rcr_script_child.js`,
  `zn_script_child.js`) contains no fetch URL; the only data-ish host
  referenced, `t3.skifernie.com`, times out / fails to resolve. No
  admin-ajax action for lift status found (the 26 admin-ajax hits are
  generic plugin endpoints). Unavailable.
- **Lake Louise:** homepage/conditions redirect to the homepage; no lift
  status in the HTML (only marketing mentions of chairs). Unavailable.
- **Banff Sunshine:** site JS-redirects to `/lander` (114-byte stub).
  Unavailable.
- **Revelstoke:** conditions page (121 KB) contains no lift names at all
  — JS-driven. Unavailable.
- **Panorama, RED, Sun Peaks, Cypress, Big White, Marmot, Castle:**
  guessed conditions URLs 404 (SPA fallbacks); no server-rendered lift
  status found. Unavailable.
- **Whitewater:** conditions page has lift rows (`status__item`,
  `data-update-lift`, `data-update-run="raven_chair"`) but statuses are
  "loading status" placeholders filled by JS from an unidentified
  endpoint. Unavailable.
- **Liftie:** `liftie.info/api/resort/whistler-blackcomb` — connection
  terminated (bot protection). Not attempted in the Worker.
- **Alterra mtnpowder:** only Tremblant (QC) + Blue Mountain (ON) are
  Canadian mtnpowder resorts. `v4.mtnfeed.com/resorts/blue-mountain.json`
  works live (resortId 3); no BC/AB resort exists on the feed.

## Roads

- **DriveBC Open511** (`api.open511.gov.bc.ca/events`): verified live.
  `?status=ACTIVE&limit=100` returned 200 with 100 events (285 KB);
  roads include "Highway 1" (20 events), "Highway 99" (6), "Highway 97",
  "Highway 3", "Highway 93" etc. Open data, no key, OGL-BC licence.
  **Rate limit observed:** a second call seconds later returned 429.
  The Worker therefore makes exactly ONE events call per
  `/api/conditions` request (limit=500) and filters by highway in code;
  the 5-minute cache keeps repeat loads off the API.
- **Alberta 511** (`511.alberta.ca`): ASP.NET session-based map app.
  `NoSession/GetGeoJson?name=RoadConditions|WinterDrivingConditions|
  Events|Incidents|Closures|RoadReports` all return 200 with 0-byte
  bodies (no session). No usable public feed found. AB cards link out.

## Weather

- **Open-Meteo:** verified live for Canadian coordinates (Whistler +
  Banff test call, 200). Global coverage, metric units natively.
- **Environment Canada citypage XML:** the old path
  `dd.weather.gc.ca/citypage_weather/xml/{PROV}/{code}_e.xml` 404s.
  Current path is `dd.weather.gc.ca/today/citypage_weather/{PROV}/{HH}`
  with dated filenames (`{YYYYMMDD}T{HHmmss}Z_MSC_CitypageWeather_
  {SiteCode}_{L}.xml`), which needs a directory-listing fetch per
  province plus one file per place. Not wired in; each weather card
  links to the EC forecast page (`weather.gc.ca/en/location/index.html?
  coords=lat,lon`).
- **NWS (api.weather.gov):** does not cover Canada. Not used.

## Resort metadata

- Lifts/runs: Wikipedia `Infobox ski area` (`lift_system`,
  `number_trails`) for the majors; OpenSkiMap for the small Indy hills.
  Whistler 36 lifts = Wikipedia's 19+17 breakdown (OSM agrees); runs 200
  = the resort's "200+" figure (Wikipedia's 241 counts trail segments).
  Norquay 6 lifts matches its live status list.
- Coordinates: OpenSkiMap centroids (`api.openskimap.org/search?query=`).
  SilverStar's search matched a trail feature, so its coordinates were
  fixed to the village (50.3599, -119.0581).
- Websites: OpenSkiMap `websites` field, with Sunshine fixed to
  sunshinevillage.com (OSM gave the SkiBig3 site skibanff.com).
