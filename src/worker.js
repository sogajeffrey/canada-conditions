/**
 * canada.jeffventures.org — Cloudflare Worker
 *
 * Serves the western Canada conditions dashboard (static files from
 * ./public via the ASSETS binding) and provides /api/conditions, which
 * aggregates live data:
 *   - Roads: DriveBC Open511 API (https://api.open511.gov.bc.ca/events)
 *     — one call, active events filtered in the Worker by highway. BC
 *     winter-tire rules apply Oct 1–Apr 30 on most BC highways. Alberta
 *     roads (Trans-Canada AB, Icefields Parkway, Yellowhead AB) have NO
 *     usable public feed — Alberta 511 (511.alberta.ca) is a session-based
 *     map app; its GetGeoJson endpoints return empty bodies without a
 *     session — so those cards link out to 511 Alberta instead of
 *     showing live data.
 *   - Lift status: direct from the resort where available — SilverStar
 *     via POWDR's JSON API (api.skisilverstar.com), Mt. Norquay via its
 *     own server-rendered conditions page (Elementor lift toggles), and
 *     Whistler Blackcomb via Vail's own status page (same embedded-JSON
 *     fetcher as the Tahoe site; Akamai-blocked from datacenter fetches,
 *     kept in case the Worker's egress works). Everything else is
 *     JS-rendered or has no fetchable feed (see README), so those
 *     resorts show "Status unavailable" with a link to the resort site.
 *     Liftie is bot-blocked from the Worker — it is not attempted at
 *     all here (26 attempts would only burn subrequests). Failures
 *     degrade to "status unavailable", never a guess.
 *   - Forecast: Open-Meteo multi-model (best_match, GFS, ECMWF IFS,
 *     ICON) for 7 days, metric units (cm/°C/km/h), for all 28 resort
 *     locations + 26 towns; hourly snowfall + freezing level for 12
 *     major places gives the snow level and day/night splits. There is
 *     NO NWS equivalent for Canada. Environment Canada's citypage XML
 *     needs dated-file discovery on the MSC Datamart (one listing fetch
 *     per province plus one file per place) and was not wired in; each
 *     weather card links to the official EC forecast page instead.
 *   - Season passes per resort (ikon/epic/indy, or [] for no major
 *     pass), verified Dec 1, 2026 against the official pass rosters
 *     (ikonpass.com destinations, epicpass.com / RCR, and
 *     indyskipass.com/our-resorts/canada). Whitewater and Marmot Basin
 *     are on no Ikon/Epic/Indy roster for 2026-27 (Marmot is on
 *     Mountain Collective, 2 days — not a filter pass, same as Sugar
 *     Bowl on the Tahoe site), so they show as Independent.
 *   - Resort-reported snow: no verified source exists for western
 *     Canada (no Alterra/mtnpowder resort here — Tremblant and Blue
 *     Mountain are the only Canadian mtnpowder resorts; POWDR has no
 *     snow endpoint), so resort cards show the Open-Meteo snow
 *     forecast only, never a guess.
 *
 * No API keys. Response is cached 5 minutes (Cache API + Cache-Control).
 * Free-tier budget: one /api/conditions call makes ~5 upstream fetches
 * (1 Open511 + 1 POWDR + 1 Norquay + 1 Whistler + 2 Open-Meteo), under
 * the 50 subrequest/request limit. Worst case with one retry each for
 * POWDR and Norquay: 7 fetches.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const CACHE_TTL_SECONDS = 300;

/* Resort metadata. Lifts/runs totals: Wikipedia infoboxes (resort
   figures) for the majors, OpenSkiMap for the small Indy hills (noted in
   README); Norquay's lift total (6) matches its live status list;
   Whistler 36 = Wikipedia's 19+17 breakdown (OSM agrees). Coordinates
   are OpenSkiMap centroids (SilverStar fixed to the resort village).
   `passes` is the resort's 2026-27 multi-resort pass affiliation,
   verified Dec 1, 2026 against the official pass rosters (see header). */
const RESORTS = [
  { name: 'Whistler Blackcomb', slug: 'whistler',   lat: 50.0889, lon: -122.9423, site: 'https://www.whistlerblackcomb.com',      lifts: 36, runs: 200, passes: ['epic'], direct: { kind: 'epic', pageUrl: 'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx' } },
  { name: 'Banff Sunshine',     slug: 'sunshine',   lat: 51.0891, lon: -115.7646, site: 'https://www.sunshinevillage.com/',         lifts: 12, runs: 137, passes: ['ikon'] },
  { name: 'Lake Louise',        slug: 'lakelouise', lat: 51.4526, lon: -116.1314, site: 'https://www.skilouise.com/',                lifts: 10, runs: 145, passes: ['ikon'] },
  { name: 'Mt Norquay',         slug: 'norquay',    lat: 51.1982, lon: -115.5995, site: 'https://www.banffnorquay.com/',             lifts: 6,  runs: 60,  passes: ['ikon'], direct: { kind: 'html', parser: 'norquay', pageUrl: 'https://banffnorquay.com/conditions/' } },
  { name: 'Revelstoke',         slug: 'revelstoke', lat: 50.9630, lon: -118.1195, site: 'https://www.revelstokemountainresort.com/', lifts: 5,  runs: 69,  passes: ['ikon'] },
  { name: 'Kicking Horse',      slug: 'kickinghorse', lat: 51.2871, lon: -117.0719, site: 'https://www.kickinghorseresort.com/',      lifts: 5,  runs: 120, passes: ['epic'] },
  { name: 'Fernie',             slug: 'fernie',     lat: 49.4565, lon: -115.1018, site: 'https://www.skifernie.com',                lifts: 10, runs: 142, passes: ['epic'] },
  { name: 'Nakiska',            slug: 'nakiska',    lat: 50.9475, lon: -115.1689, site: 'https://www.skinakiska.com',               lifts: 6,  runs: 64,  passes: ['epic'] },
  { name: 'Kimberley',          slug: 'kimberley',  lat: 49.6864, lon: -116.0323, site: 'https://www.skikimberley.com',             lifts: 5,  runs: 80,  passes: ['epic'] },
  { name: 'Panorama',           slug: 'panorama',   lat: 50.4456, lon: -116.2237, site: 'https://www.panoramaresort.com',           lifts: 10, runs: 129, passes: ['ikon'] },
  { name: 'Red Mountain',       slug: 'red',        lat: 49.1062, lon: -117.8408, site: 'https://www.redresort.com/',               lifts: 6,  runs: 110, passes: ['ikon'] },
  { name: 'Whitewater',         slug: 'whitewater', lat: 49.4397, lon: -117.1566, site: 'https://www.skiwhitewater.com/',           lifts: 5,  runs: 97,  passes: [] },
  { name: 'Marmot Basin',       slug: 'marmot',     lat: 52.7963, lon: -118.1059, site: 'https://www.skimarmot.com',                lifts: 7,  runs: 91,  passes: [] },
  { name: 'Castle Mountain',    slug: 'castle',     lat: 49.3137, lon: -114.4273, site: 'https://www.skicastle.ca',                 lifts: 7,  runs: 94,  passes: ['indy'] },
  { name: 'SilverStar',         slug: 'silverstar', lat: 50.3599, lon: -119.0581, site: 'https://www.skisilverstar.com/',           lifts: 12, runs: 132, passes: ['ikon'], direct: { kind: 'powdr', apiUrl: 'https://api.skisilverstar.com/api/v1/dor/drupal/lifts' } },
  { name: 'Big White',          slug: 'bigwhite',   lat: 49.7355, lon: -118.9478, site: 'https://www.bigwhite.com/',                lifts: 16, runs: 119, passes: ['indy'] },
  { name: 'Sun Peaks',          slug: 'sunpeaks',   lat: 50.8871, lon: -119.8927, site: 'https://www.sunpeaksresort.com/',          lifts: 13, runs: 144, passes: ['ikon'] },
  { name: 'Cypress Mountain',   slug: 'cypress',    lat: 49.3817, lon: -123.1795, site: 'https://cypressmountain.com/',             lifts: 6,  runs: 53,  passes: ['ikon'] },
  { name: 'Apex Mountain',      slug: 'apex',       lat: 49.3845, lon: -119.9188, site: 'https://apexresort.com/',                  lifts: 4,  runs: 79,  passes: ['indy'] },
  { name: 'Mount Washington',   slug: 'mtwashington', lat: 49.7487, lon: -125.2978, site: 'https://www.mountwashington.ca',         lifts: 5,  runs: 82,  passes: ['indy'] },
  { name: 'Manning Park',       slug: 'manning',    lat: 49.0768, lon: -120.8398, site: 'https://www.manningpark.com/',             lifts: 5,  runs: 57,  passes: ['indy'] },
  { name: 'Shames Mountain',    slug: 'shames',     lat: 54.4915, lon: -128.9620, site: 'https://mymountaincoop.ca/',               lifts: 3,  runs: 27,  passes: ['indy'] },
  { name: 'Sasquatch Mountain', slug: 'sasquatch',  lat: 49.3814, lon: -121.9443, site: 'https://sasquatchmountain.ca/',            lifts: 5,  runs: 36,  passes: ['indy'] },
  { name: 'Hudson Bay Mountain', slug: 'hudsonbay', lat: 54.7705, lon: -127.2620, site: 'https://hudsonbaymountain.ca/',            lifts: 4,  runs: 44,  passes: ['indy'] },
  { name: 'Murray Ridge',       slug: 'murrayridge', lat: 54.5249, lon: -124.2004, site: 'https://www.murrayridge.com/',            lifts: 2,  runs: 26,  passes: ['indy'] },
  { name: 'Phoenix Mountain',   slug: 'phoenix',    lat: 49.1054, lon: -118.5869, site: 'https://skiphoenix.ca/',                   lifts: 2,  runs: 18,  passes: ['indy'] },
  { name: 'Pass Powderkeg',     slug: 'powderkeg',  lat: 49.6014, lon: -114.4527, site: 'https://www.passpowderkeg.com/',            lifts: 3,  runs: 31,  passes: ['indy'] },
  { name: 'Fairmont Hot Springs', slug: 'fairmont', lat: 50.3375, lon: -115.8207, site: 'https://www.fairmonthotsprings.com',       lifts: 3,  runs: 25,  passes: ['indy'] },
];

/* Roads. `open511` = the Open511 roads[].name to match (DriveBC).
   `ab: true` = Alberta road with no usable live feed — the card links
   out to 511 Alberta instead of showing live data. */
const HIGHWAYS = [
  { id: 'hwy99',  label: 'Hwy 99',  sub: 'Sea-to-Sky · Vancouver – Whistler – Pemberton',        open511: 'Highway 99', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy1bc', label: 'Hwy 1',   sub: 'Trans-Canada (BC) · Hope – Kamloops – Revelstoke – Golden', open511: 'Highway 1', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy5',   label: 'Hwy 5',   sub: 'Coquihalla · Hope – Kamloops',                          open511: 'Highway 5', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy97',  label: 'Hwy 97',  sub: 'Okanagan · Kelowna – Vernon (Big White / SilverStar)',  open511: 'Highway 97', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy3',   label: 'Hwy 3',   sub: 'Crowsnest · Hope – Fernie – Kimberley – Crowsnest Pass', open511: 'Highway 3', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy93',  label: 'Hwy 93',  sub: 'Banff – Radium · Icefields Parkway (Banff – Jasper)',    open511: 'Highway 93', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy95',  label: 'Hwy 95',  sub: 'Golden – Radium (Kicking Horse / Panorama)',            open511: 'Highway 95', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy23',  label: 'Hwy 23',  sub: 'Revelstoke – Mica Creek',                               open511: 'Highway 23', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy16bc', label: 'Hwy 16', sub: 'Yellowhead (BC) · Prince George – Smithers – Terrace',  open511: 'Highway 16', drivebc: 'https://www.drivebc.ca/' },
  { id: 'hwy1ab', label: 'Hwy 1',   sub: 'Trans-Canada (AB) · Calgary – Banff – Lake Louise',     ab: true },
  { id: 'hwy93ab', label: 'Hwy 93', sub: 'Icefields Parkway (AB) · Lake Louise – Jasper',         ab: true },
  { id: 'hwy16ab', label: 'Hwy 16', sub: 'Yellowhead (AB) · Jasper – Edmonton',                   ab: true },
];

/* Weather places (towns serving the resorts). Hourly snow level +
   day/night splits are fetched for the 12 places flagged `hourly`. */
const PLACES = [
  { name: 'Whistler',           lat: 50.1163, lon: -122.9574, hourly: true },
  { name: 'Banff',              lat: 51.1784, lon: -115.5708, hourly: true },
  { name: 'Lake Louise',        lat: 51.4254, lon: -116.1773, hourly: true },
  { name: 'Jasper',             lat: 52.8737, lon: -118.0814, hourly: true },
  { name: 'Revelstoke',         lat: 50.9981, lon: -118.1957, hourly: true },
  { name: 'Golden',             lat: 51.2961, lon: -116.9648, hourly: true },
  { name: 'Fernie',             lat: 49.5047, lon: -115.0624, hourly: true },
  { name: 'Kimberley',          lat: 49.6697, lon: -115.9773, hourly: true },
  { name: 'Panorama',           lat: 50.4556, lon: -116.2395, hourly: true },
  { name: 'Rossland',           lat: 49.0786, lon: -117.7993, hourly: true },
  { name: 'Nelson',             lat: 49.4928, lon: -117.2948 },
  { name: 'Vernon',             lat: 50.2671, lon: -119.2691, hourly: true },
  { name: 'Kelowna',            lat: 49.8880, lon: -119.4960 },
  { name: 'Sun Peaks',          lat: 50.8871, lon: -119.8927, hourly: true },
  { name: 'Cypress Mountain',   lat: 49.3817, lon: -123.1795 },
  { name: 'Penticton',          lat: 49.4883, lon: -119.5917 },
  { name: 'Courtenay',          lat: 49.6835, lon: -124.9734 },
  { name: 'Hope',               lat: 49.3811, lon: -121.4344 },
  { name: 'Terrace',            lat: 54.5182, lon: -128.6032 },
  { name: 'Agassiz',            lat: 49.2293, lon: -121.7661 },
  { name: 'Smithers',           lat: 54.7819, lon: -127.1744 },
  { name: 'Fort St. James',     lat: 54.4361, lon: -124.2448 },
  { name: 'Grand Forks',        lat: 49.0312, lon: -118.4615 },
  { name: 'Crowsnest Pass',     lat: 49.6014, lon: -114.4527 },
  { name: 'Fairmont Hot Springs', lat: 50.3375, lon: -115.8207 },
  { name: 'Nakiska',            lat: 50.9475, lon: -115.1689 },
];

async function fetchTimeout(url, ms, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
  } finally { clearTimeout(t); }
}

async function fetchJSON(url, ms, opts = {}) {
  const r = await fetchTimeout(url, ms, opts);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

async function fetchText(url, ms) {
  const r = await fetchTimeout(url, ms);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.text();
}

async function retryOnce(fn, delayMs = 500) {
  try { return await fn(); }
  catch (e) {
    await new Promise((r) => setTimeout(r, delayMs));
    return fn();
  }
}

/* ---- DriveBC Open511 (one call, limit=500, filter in the Worker) ---- */
/* Open511 rate-limits rapid repeat calls (a second call within seconds
   returned 429 during research, Dec 1, 2026), so the Worker makes exactly
   ONE events call per /api/conditions request and the 5-minute cache
   keeps repeat page loads off the API. Events carry roads[].name
   ("Highway 99"), severity (MINOR/MAJOR), event_type and a description. */
function summarizeOpen511(events, roadName) {
  const onRoad = (events || []).filter((e) =>
    (e.roads || []).some((r) => r.name === roadName));
  if (!onRoad.length) return { count: 0, major: 0, events: [] };
  const major = onRoad.filter((e) => e.severity === 'MAJOR');
  const sorted = [...onRoad].sort((a, b) =>
    (a.severity === 'MAJOR' ? 0 : 1) - (b.severity === 'MAJOR' ? 0 : 1));
  return {
    count: onRoad.length,
    major: major.length,
    events: sorted.slice(0, 3).map((e) => ({
      headline: e.headline || e.event_type || 'Event',
      severity: e.severity || '',
      detail: (e.description || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    })),
  };
}

/* ---- Direct lift status ---- */
/* POWDR (SilverStar): plain JSON array of lifts with `status`.
   Verified live Dec 1, 2026 (api.skisilverstar.com). */
async function fetchPowdr(resort) {
  const lifts = await fetchJSON(resort.direct.apiUrl, 6000);
  if (!Array.isArray(lifts) || !lifts.length) throw new Error('powdr: no lift list');
  const open = lifts.filter((l) => l.status === 'open').length;
  return { liftsOpen: open, liftsTotal: lifts.length, status: open > 0 ? 'open' : 'closed' };
}

/* Vail/Epic (Whistler Blackcomb): the resort's own
   terrain-and-lift-status.aspx page embeds the lift board as JSON in a
   <script type="module"> line: `FR.TerrainStatusFeed = {...};`. Same
   parser as the Tahoe site. Akamai-blocked from datacenter fetches
   (1,868-byte error page, verified Dec 1, 2026) — the fetcher stays in
   case the Worker's egress works. */
async function fetchEpic(resort) {
  const html = await fetchText(resort.direct.pageUrl, 8000);
  const candidates = [];
  for (const line of html.split('\n')) {
    const i = line.indexOf('FR.TerrainStatusFeed');
    if (i < 0) continue;
    const eq = line.indexOf(' = ', i);
    if (eq < 0) continue;
    let jsonText = line.slice(eq + 3).trim();
    if (jsonText.endsWith(';')) jsonText = jsonText.slice(0, -1);
    try { candidates.push(JSON.parse(jsonText)); } catch (e) { /* not JSON, keep looking */ }
  }
  let feed = null;
  for (const c of candidates) {
    if (c && Array.isArray(c.Lifts) && typeof c.Date === 'string' && !c.Date.includes('Date(')) { feed = c; break; }
  }
  if (!feed) feed = candidates.find((c) => c && Array.isArray(c.Lifts)) || null;
  if (!feed) throw new Error('epic: no TerrainStatusFeed JSON found in page');
  const lifts = feed.Lifts;
  if (!lifts.length) return { liftsOpen: 0, liftsTotal: 0, status: 'closed' };
  const open = lifts.filter((l) => l.Status === 'Open').length;
  return { liftsOpen: open, liftsTotal: lifts.length, status: open > 0 ? 'open' : 'closed' };
}

/* Mt. Norquay: the conditions page is server-rendered (WordPress /
   Elementor). Each lift is a jet-toggle row:
     <div class="jet-toggle__label-text">North American Chair
       <span class="lift-status is-closed">Closed</span></div>
   Dedupe by lift name (desktop + mobile markup can repeat a row).
   Verified live Dec 1, 2026: 6 lifts, 2 open. */
function parseNorquay(html) {
  const rows = [...html.matchAll(/jet-toggle__label-text">\s*([^<]+?)\s*<span class="lift-status is-(open|closed)">(Open|Closed)<\/span>/gi)];
  const seen = new Map();
  for (const [, name, cls] of rows) {
    const n = name.trim();
    if (!seen.has(n)) seen.set(n, cls.toLowerCase());
  }
  if (!seen.size) throw new Error('norquay: no lift rows');
  let open = 0;
  for (const s of seen.values()) if (s === 'open') open++;
  return { liftsOpen: open, liftsTotal: seen.size };
}

async function fetchHtmlLift(resort) {
  const html = await fetchText(resort.direct.pageUrl, 8000);
  const parsers = { norquay: parseNorquay };
  const parse = parsers[resort.direct.parser];
  if (!parse) throw new Error('html: unknown parser ' + resort.direct.parser);
  const r = parse(html);
  return { liftsOpen: r.liftsOpen, liftsTotal: r.liftsTotal, status: r.liftsOpen > 0 ? 'open' : 'closed' };
}

async function fetchDirectLift(resort) {
  try {
    let r;
    if (resort.direct.kind === 'powdr') r = await retryOnce(() => fetchPowdr(resort));
    else if (resort.direct.kind === 'epic') r = await fetchEpic(resort);
    else if (resort.direct.kind === 'html') r = await retryOnce(() => fetchHtmlLift(resort));
    else return null;
    return { ...resort, liftsOpen: r.liftsOpen, runsOpen: null, status: r.status, source: 'direct', snow: null };
  } catch (e) {
    return null;
  }
}

/* Direct source first for the 3 resorts that have one (SilverStar,
   Norquay, Whistler). Liftie is NOT attempted: it is bot-blocked from
   the Worker, and 25 attempts would only burn subrequests. A resort no
   source can reach shows "status unavailable" with a link to the resort
   site — the page never guesses. */
async function fetchResortLift(resort) {
  if (resort.direct) {
    const d = await fetchDirectLift(resort);
    if (d) return d;
    return { ...resort, status: 'unknown', liftsOpen: null, runsOpen: null, source: 'unavailable' };
  }
  return { ...resort, status: 'unknown', liftsOpen: null, runsOpen: null, source: 'unavailable' };
}

/* ---- Open-Meteo (metric: cm snow, °C, km/h) ---- */
/* With `models` set, each daily variable comes back suffixed per model
   (snowfall_sum_best_match, snowfall_sum_gfs_seamless, ...). Headline
   snowfall is best_match; snowLo/snowHi are the spread across models.
   Snowfall is requested in mm and converted to cm in normalizeMeteo. */
const OM_MODELS = ['best_match', 'gfs_seamless', 'ecmwf_ifs025', 'icon_seamless'];
function meteoURL(locs) {
  const lat = locs.map((l) => l.lat).join(',');
  const lon = locs.map((l) => l.lon).join(',');
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&daily=temperature_2m_max,temperature_2m_min,snowfall_sum,wind_speed_10m_max` +
    `&current=temperature_2m,wind_speed_10m,snowfall` +
    `&timezone=America%2FVancouver&forecast_days=7` +
    `&temperature_unit=celsius&wind_speed_unit=kmh&precipitation_unit=mm` +
    `&models=${OM_MODELS.join(',')}`;
}

function modelVal(d, base, model, j) {
  const v = d[`${base}_${model}`] && d[`${base}_${model}`][j];
  return v == null ? null : v;
}

function normalizeMeteo(raw, locs) {
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.map((r, i) => {
    const d = r.daily || {};
    const days = (d.time || []).map((t, j) => {
      const snows = OM_MODELS.map((m) => modelVal(d, 'snowfall_sum', m, j)).filter((v) => v != null);
      const hi = modelVal(d, 'temperature_2m_max', 'best_match', j) ?? modelVal(d, 'temperature_2m_max', 'gfs_seamless', j);
      const lo = modelVal(d, 'temperature_2m_min', 'best_match', j) ?? modelVal(d, 'temperature_2m_min', 'gfs_seamless', j);
      const wind = modelVal(d, 'wind_speed_10m_max', 'best_match', j) ?? modelVal(d, 'wind_speed_10m_max', 'gfs_seamless', j);
      const snowMm = modelVal(d, 'snowfall_sum', 'best_match', j) ?? (snows.length ? snows[0] : 0);
      const mm2cm = (mm) => Math.round((mm / 10) * 10) / 10;
      return {
        date: t,
        hiC: hi == null ? null : Math.round(hi),
        loC: lo == null ? null : Math.round(lo),
        snowCm: mm2cm(snowMm || 0),
        snowLo: snows.length ? mm2cm(Math.min(...snows)) : null,
        snowHi: snows.length ? mm2cm(Math.max(...snows)) : null,
        windKmh: wind == null ? null : Math.round(wind),
      };
    });
    const c = r.current || {};
    const temp = c.temperature_2m ?? c.temperature_2m_best_match ?? null;
    const wind = c.wind_speed_10m ?? c.wind_speed_10m_best_match ?? null;
    const snow = c.snowfall ?? c.snowfall_best_match ?? null;
    return {
      name: locs[i].name,
      current: temp != null
        ? { tempC: Math.round(temp), windKmh: wind == null ? null : Math.round(wind), snowCm: snow ? Math.round((snow / 10) * 10) / 10 : 0 }
        : null,
      days,
    };
  });
}

/* ---- Open-Meteo hourly (12 places): snowfall + freezing level ----
   Used for day/night snowfall splits and the snow level per day. */
function meteoHourlyURL(locs) {
  const lat = locs.map((l) => l.lat).join(',');
  const lon = locs.map((l) => l.lon).join(',');
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=snowfall,freezing_level_height` +
    `&timezone=America%2FVancouver&forecast_days=7` +
    `&precipitation_unit=mm`;
}

/* Per location: { [date]: { snowDayCm, snowNightCm, snowLevelM } }.
   Day = 06:00–17:59 local, night = 18:00–05:59. Snow level = median
   freezing level (m) during hours with snow, else median all day. */
function normalizeHourly(raw, locs) {
  const arr = Array.isArray(raw) ? raw : [raw];
  const out = {};
  arr.forEach((r, i) => {
    const h = r.hourly || {};
    const times = h.time || [];
    const snow = h.snowfall || [];
    const flh = h.freezing_level_height || [];
    const byDate = {};
    times.forEach((t, k) => {
      const date = t.slice(0, 10);
      const hour = Number(t.slice(11, 13));
      const s = snow[k] || 0;
      const b = byDate[date] || (byDate[date] = { day: 0, night: 0, flhSnow: [], flhAll: [] });
      if (hour >= 6 && hour < 18) b.day += s; else b.night += s;
      if (flh[k] != null) {
        b.flhAll.push(flh[k]);
        if (s > 0.5) b.flhSnow.push(flh[k]);
      }
    });
    const days = {};
    for (const [date, b] of Object.entries(byDate)) {
      const flhList = b.flhSnow.length ? b.flhSnow : b.flhAll;
      const levelM = flhList.length ? Math.round(median(flhList) / 100) * 100 : null;
      days[date] = {
        snowDayCm: Math.round((b.day / 10) * 10) / 10,
        snowNightCm: Math.round((b.night / 10) * 10) / 10,
        snowLevelM: levelM,
      };
    }
    out[locs[i].name] = days;
  });
  return out;
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/* ---- /api/conditions ---- */
async function buildConditions() {
  const meteoLocs = PLACES.concat(RESORTS.map((r) => ({ name: r.name, lat: r.lat, lon: r.lon })));
  const hourlyLocs = PLACES.filter((p) => p.hourly);

  const [events, meteo, meteoHourly, resortLifts] = await Promise.all([
    fetchJSON('https://api.open511.gov.bc.ca/events?status=ACTIVE&limit=500', 15000).catch(() => null),
    fetchJSON(meteoURL(meteoLocs), 15000).catch(() => null),
    fetchJSON(meteoHourlyURL(hourlyLocs), 15000).catch(() => null),
    Promise.all(RESORTS.map(fetchResortLift)),
  ]);
  const eventList = events && Array.isArray(events.events) ? events.events : null;

  const roads = HIGHWAYS.map((h) => {
    if (h.ab) {
      return {
        id: h.id, badge: 'unknown', badgeLabel: 'Check Alberta 511',
        detail: 'No live feed available for Alberta highways — check 511 Alberta before you drive.',
        carRule: null, events: [], ab: true,
      };
    }
    const summary = eventList ? summarizeOpen511(eventList, h.open511) : null;
    if (!summary) {
      return {
        id: h.id, badge: 'unknown', badgeLabel: 'Status unavailable',
        detail: 'Live DriveBC data is unavailable right now — check DriveBC before you drive.',
        carRule: null, events: [],
      };
    }
    let badge = 'open', badgeLabel = 'No reported events', detail = 'No active DriveBC events on this highway.';
    if (summary.major > 0) {
      badge = 'chains'; badgeLabel = 'Major disruption reported';
      detail = `${summary.major} major event${summary.major > 1 ? 's' : ''} on this highway (${summary.count} active total).`;
    } else if (summary.count > 0) {
      badge = 'open'; badgeLabel = `Open — ${summary.count} minor event${summary.count > 1 ? 's' : ''}`;
      detail = `${summary.count} minor active event${summary.count > 1 ? 's' : ''} reported — check details before you drive.`;
    }
    return {
      id: h.id, badge, badgeLabel, detail,
      carRule: 'Winter tires required Oct 1–Apr 30 on most BC highways',
      events: summary.events,
    };
  });

  // Weather: Open-Meteo multi-model base; hourly snow level + day/night
  // splits for the 12 hourly places.
  const wxAll = meteo ? normalizeMeteo(meteo, meteoLocs) : [];
  const wxByName = {};
  wxAll.forEach((w) => { wxByName[w.name] = w; });
  const hourlyByName = meteoHourly ? normalizeHourly(meteoHourly, hourlyLocs) : {};

  for (const p of PLACES) {
    const w = wxByName[p.name];
    if (!w) continue;
    const hourlyMap = hourlyByName[p.name] || {};
    w.days = w.days.map((d) => {
      const h = hourlyMap[d.date];
      return {
        ...d,
        snowDayCm: h ? h.snowDayCm : null,
        snowNightCm: h ? h.snowNightCm : null,
        snowLevelM: h ? h.snowLevelM : null,
      };
    });
  }

  const resorts = resortLifts.map((r) => ({
    name: r.name, site: r.site,
    liftsTotal: r.lifts, runsTotal: r.runs,
    liftsOpen: r.liftsOpen, runsOpen: r.runsOpen,
    status: r.status,
    source: r.source,
    passes: r.passes || [],
    snow: r.snow || null,
    statusNote: r.status === 'unknown' ? 'Live lift status unavailable — check the resort site.' : null,
  }));

  const directCount = resortLifts.filter((r) => r.source === 'direct').length;

  return {
    updatedAt: new Date().toISOString(),
    roads,
    resorts,
    weather: PLACES.map((p) => wxByName[p.name]).filter(Boolean),
    resortWx: wxByName,
    sources: {
      drivebc: eventList ? 'live' : 'unavailable',
      drivebcEvents: eventList ? eventList.length : 0,
      directLifts: directCount,
      openMeteo: meteo ? 'live' : 'unavailable',
    },
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/conditions') {
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), request);
      let res = await cache.match(cacheKey);
      if (!res) {
        try {
          const data = await buildConditions();
          res = new Response(JSON.stringify(data), {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': `public, max-age=${CACHE_TTL_SECONDS}`,
              'Access-Control-Allow-Origin': '*',
            },
          });
          // Cache a clone; serve the original.
          await cache.put(cacheKey, res.clone());
        } catch (e) {
          return new Response(JSON.stringify({ error: 'conditions unavailable', detail: String(e) }), {
            status: 502, headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      return res;
    }

    if (url.pathname === '/api/health') {
      return new Response(JSON.stringify({ ok: true, time: new Date().toISOString() }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Everything else: static files from ./public (index.html).
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Static assets binding (ASSETS) is not configured.', { status: 500 });
  },
};
