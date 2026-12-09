# FHC – Find a Home Charging station

Real OpenStreetMap map + SQLite database with a spatial (R*Tree) index. Free to run.

## Run
    npm install
    CONTACT=you@example.com npm start    # then open http://localhost:3000 (not the .html file directly)

Needs Node 18+. The database file `fhc.db` and 7 sample hosts are created on first run.

## What's inside
- `server.js` – API + database. R*Tree narrows hosts to a bounding box, then exact distance is computed.
  - `GET  /api/hosts/near?lat&lng&radius_km&type`
  - `POST /api/hosts/near-route` `{points:[[lat,lng]...], width_km}` (hosts near the driving route, ordered along it)
  - `POST /api/hosts`, `POST /api/hosts/:id/messages`, `POST /api/bookings`
- `public/index.html` – Leaflet map (OSM tiles), Nominatim place search, OSRM routing, GPS button.

## Business rules implemented
- Host sets price (±25% of suggested). Traveller pays host directly. Hosts keep 100%.
- Traveller pays FHC a flat booking fee: ₹10 scooter, ₹39 car (see `FEES` in server.js).
- Public pins are blurred ~450 m. Exact location and phone are revealed after booking.

## Before going live
- **Payments:** `/api/bookings` marks the fee as paid without charging. Integrate Razorpay/UPI and confirm via webhook first.
- **Auth:** add phone OTP login for hosts and travellers; hosts should only edit their own listings. Add rate limiting.
- **Free map services have fair-use limits:** Nominatim (about 1 request/second, no heavy use) and the OSRM demo server are for testing. For production, self-host them or use a provider such as Mappls, Ola Maps or Google.
- **Scale:** for millions of rows, move from SQLite to PostgreSQL + PostGIS (`ST_DWithin`, `ST_Distance`, `GEOGRAPHY`). The API stays the same.
- Host verification (ID, photo of socket and wiring), reviews, and an in-app way for hosts to read and reply to messages are still to do.

## Map tiles
OpenStreetMap blocks apps that don't identify themselves (the "Access blocked" 403 tiles). The server proxies tiles and place search with a proper User-Agent (set `CONTACT`) and caches tiles in `tilecache/`. This is fine for development and small use; for real traffic set `TILE_URL` to a provider such as MapTiler, Stadia, Mappls or your own tile server.
