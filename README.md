# Fibre right-of-way and site incident tracker

A web application that stops road construction from cutting fibre optic cables, and tracks vandalism and outages at telecom sites, across all 36 states of Nigeria and the FCT.

- **Ministries of works** (the federal ministry, each of the 36 state ministries and the FCT Administration) enter an awarded road contract with its route GPS points, address and contractor. The app checks the route against every fibre route on record and shows who owns any fibre in the way, with their contact desk and 24-hour NOC.
- **Mobile network operators and fibre companies** see three windows only: **Road works nationwide** (every awarded road contract, read-only, with the ones near their fibre marked), **Fibre routes** (log new routes by hand, by file upload or through the API) and **Report fibre cut** (send a fibre-cut alert to the task force; the tracker names any road works within 1 km as a likely cause). They also get a signed webhook when an awarded road crosses or runs close to their fibre.
- **Field teams** log vandalism and outages at telecom sites and see hotspots on the map.
- **The task force administrator** sees everything, sets the conflict buffer, manages people, organisations, API keys and webhooks.

## How the conflict check works

Each road is sampled every 20 m and compared with every fibre route.

| Risk | Rule |
| --- | --- |
| High | The road crosses the fibre, or runs inside the buffer for 500 m or more |
| Medium | The road runs inside the buffer for a shorter stretch |
| Watch | The road comes within twice the buffer |

The default buffer is 50 m either side of the fibre. The administrator can change it in the app. A High or Medium result raises one alert per fibre owner per road.

## Who sees what

| Role | Fibre routes | Road contracts | Incidents |
| --- | --- | --- | --- |
| Operator or fibre company | Its own routes only | Roads that come near its fibre, with contractor contacts | No |
| Ministry of works | Only the stretches that meet its roads, and the owner's contact | Its own contracts (federal sees federal) | No |
| Field team | No | No | All, and can log and resolve |
| Task force admin | All | All | All |

## API for operator and ministry systems

The administrator creates an API key for each organisation under **People and keys**. Keys are stored hashed and shown once.

- `POST /api/v1/fibre-routes` (operator key): GeoJSON `Feature` or `FeatureCollection` of `LineString`s. `properties.route_id` updates an existing route with that code.
- `POST /api/v1/road-contracts` (ministry key): one contract or an array. `route` is a GeoJSON `LineString`. The reply carries the risk and every conflict found.
- `GET /api/v1/conflicts` (operator key): every road that affects the operator's fibre.
- Every conflict in these answers and in webhooks carries GPS points: `crossings` (km, lat, lon) and `buffer_stretches` (from and to km, start and end lat and lon). In the app, each road shows the same points, the conflict notice lists them, and the conflicts list has a CSV download.
- `POST /api/v1/fibre-cuts` (operator key): one report or an array, each with `lat`, `lon`, optional `route_id`, `type`, `severity`, `occurred_at` and `notes`. The reply names any road works within 1 km.
- Webhook: for each new alert the app posts `conflict.created` to the operator's HTTPS address, with header `X-Row-Signature: sha256=<HMAC-SHA256 of the body>` using the secret shown when the webhook was set.

GeoJSON coordinates are `[longitude, latitude]`. Everywhere else in the app, points are `latitude, longitude`.

## Deploy on Render

1. Put this folder in a GitHub repository.
2. In Render, choose **New > Blueprint**, connect the repository, and Render reads `render.yaml`.
3. When asked, enter `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 10 characters) for your administrator account.
4. Render creates the PostgreSQL database and the web service. The first deploy builds, creates the tables, loads the sample data and your admin account.
5. To try the demo accounts, open the web service's **Environment** tab in Render to read `DEMO_PASSWORD`.

For real use, set `SEED_SAMPLE_DATA` to `false` before the first deploy, or start a fresh database, and add your real organisations and people under **People and keys**.

Free plans are fine to try it: the free database expires after 30 days and the free web service sleeps when idle. Choose paid plans before relying on it.

## Run it locally

```
npm ci
export DATABASE_URL=postgres://user:pass@localhost:5432/fibre_row
export SEED_SAMPLE_DATA=true DEMO_PASSWORD='choose-a-long-one' ADMIN_EMAIL=you@example.org ADMIN_PASSWORD='choose-a-long-one'
npm start
```

Open http://localhost:3000. Run the tests against a throwaway database with `npm test` (the tests wipe the database they are given).

## Security notes

- Passwords are hashed with bcrypt; sessions are signed, HttpOnly cookies that last 12 hours; sign-in is rate limited.
- Writes from browsers must come from the same origin. A strict content security policy is set.
- Every change is written to the `audit_log` table.
- Fibre routes are critical national information infrastructure. Keep the database private, give each organisation its own key, and revoke keys that are no longer used.

## Before national rollout

- Replace the OpenStreetMap tile server with a tile provider that allows production traffic (OpenStreetMap's public tiles are for light use).
- Move geometry to PostGIS if the route count grows into the thousands.
- Add single sign-on for ministries and operators, and regular database backups.

All organisations, contacts, contractors and routes in the sample data are invented.

## Deploy on Vercel

The same code runs on Vercel as one serverless function (`api/index.js`, see `vercel.json`).

1. Import the repository as a Vercel project. Leave the framework as Other.
2. In the project, open Storage and connect a Postgres database (for example Neon, in a European region). Vercel adds `DATABASE_URL`.
3. Under Settings > Environment Variables add `SEED_SAMPLE_DATA=true` and `DEMO_PASSWORD` for the sample data and demo accounts, and optionally `ADMIN_EMAIL` and `ADMIN_PASSWORD`. `SESSION_SECRET` is optional on Vercel: if it is not set, the app makes one and keeps it in the database.
4. Redeploy. Until a database is connected, the site shows a short setup page.
