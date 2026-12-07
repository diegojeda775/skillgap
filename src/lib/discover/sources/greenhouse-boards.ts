/**
 * Tech companies hiring through Greenhouse, searched for every user. Each name is the
 * company's board token (boards.greenhouse.io/<token>); all were live on 2026-12-02.
 * Boards found in search results are added on top of these (the JobBoard table).
 */
export const GREENHOUSE_BOARDS = [
  "affirm", "airbnb", "airtable", "andurilindustries", "anthropic", "appian", "asana", "betterment", "brex",
  "calendly", "calm", "carta", "checkr", "chime", "clear", "cloudflare", "cockroachlabs", "databricks",
  "datadog", "discord", "doordashusa", "doximity", "dropbox", "duolingo", "elastic", "epicgames", "figma",
  "fireblocks", "fivetran", "flexport", "gemini", "gitlab", "grafanalabs", "gusto", "instacart", "lattice",
  "launchdarkly", "lyft", "mercury", "mongodb", "netlify", "newrelic", "nextdoor", "nuro", "okta", "oscar",
  "pagerduty", "peloton", "planetscale", "relativity", "riotgames", "ripple", "roblox",
  "robinhood", "samsara", "scaleai", "sofi", "spacex", "squarespace", "toast", "twilio", "twitch",
  "vercel", "waymo", "webflow", "ziprecruiter", "zoominfo",
  // Los Angeles-area employers (from jobfinder), live on 2026-12-07.
  "divergent", "epirus", "ever", "naughtydog", "rocketlab", "scopely", "sonyinteractiveentertainmentglobal",
  "sweetgreen", "thetradedesk", "thrivemarket", "vardaspace",
];

/** Lever and Ashby boards searched for every user, like the Greenhouse ones (jobs.lever.co/<token>, jobs.ashbyhq.com/<token>). */
export const LEVER_BOARDS = ["chownow", "matchgroup", "spotify"];
export const ASHBY_BOARDS = ["goodrx"];

/** Boards never searched, even when found in search results: their roles scored poorly for this user's level. */
export const BLOCKED_GREENHOUSE_BOARDS = ["coinbase", "pinterest", "reddit", "stripe"];
