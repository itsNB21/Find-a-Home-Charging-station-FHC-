// FHC server: Express + SQLite (R*Tree spatial index). Run: npm install && npm start
const express = require('express'), Database = require('better-sqlite3'), path = require('path');
const db = new Database(process.env.DB_FILE || path.join(__dirname, 'fhc.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS hosts(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN('socket','ac','dc')), rate REAL NOT NULL, meter TEXT NOT NULL CHECK(meter IN('meter','soc','time')),
  amenities TEXT DEFAULT '', hours TEXT DEFAULT '24 hours', lat REAL NOT NULL, lng REAL NOT NULL, rating REAL DEFAULT 5, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE VIRTUAL TABLE IF NOT EXISTS host_idx USING rtree(id, min_lat, max_lat, min_lng, max_lng);
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY AUTOINCREMENT, host_id INTEGER NOT NULL REFERENCES hosts(id), vehicle TEXT NOT NULL,
  fee REAL NOT NULL, est_energy_cost REAL, code TEXT NOT NULL, payment_status TEXT DEFAULT 'demo-paid', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, host_id INTEGER NOT NULL REFERENCES hosts(id), body TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
const BASE = { socket: 16, ac: 18, dc: 24 }, FEES = { scooter: 10, car: 39 }, R = Math.PI / 180;
const hav = (a, b, c, d) => 12742 * Math.asin(Math.sqrt(Math.sin((c - a) * R / 2) ** 2 + Math.cos(a * R) * Math.cos(c * R) * Math.sin((d - b) * R / 2) ** 2));
const num = (v, lo, hi) => { v = Number(v); return Number.isFinite(v) && v >= lo && v <= hi ? v : null };
const str = (v, n) => String(v ?? '').trim().slice(0, n);
// Public pin is blurred by up to ~450 m; exact location is revealed only after a booking.
const blur = h => { const f = x => { const s = Math.sin(x) * 43758.5453; return s - Math.floor(s) - .5 };
  return [h.lat + f(h.id * 12.9898) * .008, h.lng + f(h.id * 78.233) * .008] };
const pub = (h, d, extra = {}) => { const b = blur(h); return { id: h.id, name: h.name, type: h.type, rate: h.rate, meter: h.meter, amenities: h.amenities,
  hours: h.hours, rating: h.rating, lat: b[0], lng: b[1], dist_km: +d.toFixed(1), phone: h.phone.slice(0, 2) + '••••••' + h.phone.slice(-2), ...extra } };

const insertHost = db.transaction(h => {
  const id = db.prepare('INSERT INTO hosts(name,phone,type,rate,meter,amenities,hours,lat,lng) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(h.name, h.phone, h.type, h.rate, h.meter, h.amenities, h.hours, h.lat, h.lng).lastInsertRowid;
  db.prepare('INSERT INTO host_idx VALUES(?,?,?,?,?)').run(id, h.lat, h.lat, h.lng, h.lng); return id });
const inBox = db.prepare(`SELECT h.* FROM host_idx i JOIN hosts h ON h.id=i.id
  WHERE i.min_lat>=? AND i.max_lat<=? AND i.min_lng>=? AND i.max_lng<=?`);

if (!db.prepare('SELECT 1 FROM hosts LIMIT 1').get()) [
  ['Gupta Dhaba, Kundli', '9810000001', 'socket', 16, 'meter', 'Chai, washroom, shade', '24 hours', 28.89, 77.12],
  ['Singh Farmhouse, Samalkha', '9810000002', 'ac', 18, 'meter', 'Garden seating, washroom', '6 AM – 10 PM', 29.24, 77.01],
  ['Highway Garage, Panipat', '9810000003', 'dc', 24, 'meter', 'Mechanic, snacks', '24 hours', 29.41, 76.95],
  ['Rawat Home, Gharaunda', '9810000004', 'socket', 14, 'time', 'Shaded porch', '8 AM – 8 PM', 29.54, 76.97],
  ['Verma Residence, Karnal', '9810000005', 'socket', 15, 'soc', 'Home-cooked meal option', '8 AM – 8 PM', 29.68, 77.02],
  ['Kaur Petrol Pump, Shahabad', '9810000006', 'ac', 19, 'meter', 'Washroom, store', '24 hours', 30.17, 76.87],
  ['Malik Guest House, Ambala', '9810000007', 'dc', 25, 'meter', 'Rooms, restaurant', '24 hours', 30.37, 76.8],
].forEach(([name, phone, type, rate, meter, amenities, hours, lat, lng]) => insertHost({ name, phone, type, rate, meter, amenities, hours, lat, lng }));

const app = express(); app.use(express.json({ limit: '200kb' })); app.use(express.static(path.join(__dirname, 'public')));

// GET /api/hosts/near?lat&lng&radius_km&type  -> bounding box via R*Tree, then exact haversine
app.get('/api/hosts/near', (q, r) => {
  const lat = num(q.query.lat, -90, 90), lng = num(q.query.lng, -180, 180), rad = num(q.query.radius_km, .1, 50), type = q.query.type;
  if (lat == null || lng == null || rad == null) return r.status(400).json({ error: 'lat, lng, radius_km (0.1-50) required' });
  const dl = rad / 111, dn = rad / (111 * Math.cos(lat * R));
  r.json(inBox.all(lat - dl, lat + dl, lng - dn, lng + dn).map(h => [h, hav(lat, lng, h.lat, h.lng)])
    .filter(([h, d]) => d <= rad && (!type || type === 'all' || h.type === type)).sort((a, b) => a[1] - b[1]).map(([h, d]) => pub(h, d)));
});

// POST /api/hosts/near-route {points:[[lat,lng],...], width_km} -> hosts within width of the driving route
const dseg = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return { d: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t } };
app.post('/api/hosts/near-route', (q, r) => {
  const pts = q.body.points, w = num(q.body.width_km, 1, 25), type = q.body.type;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > 3000 || w == null || !pts.every(p => Array.isArray(p) && num(p[0], -90, 90) != null && num(p[1], -180, 180) != null))
    return r.status(400).json({ error: 'points ([[lat,lng],...] 2-3000) and width_km (1-25) required' });
  const lat0 = pts[0][0], lng0 = pts[0][1], kx = 111 * Math.cos(lat0 * R), P = pts.map(p => [(p[1] - lng0) * kx, (p[0] - lat0) * 111]);
  const lats = pts.map(p => p[0]), lngs = pts.map(p => p[1]), dl = w / 111, dn = w / kx;
  const out = [];
  for (const h of inBox.all(Math.min(...lats) - dl, Math.max(...lats) + dl, Math.min(...lngs) - dn, Math.max(...lngs) + dn)) {
    if (type && type !== 'all' && h.type !== type) continue;
    const H = [(h.lng - lng0) * kx, (h.lat - lat0) * 111]; let best = 1e9, along = 0, cum = 0;
    for (let i = 0; i < P.length - 1; i++) { const s = dseg(H, P[i], P[i + 1]), L = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]);
      if (s.d < best) { best = s.d; along = cum + s.t * L } cum += L }
    if (best <= w) out.push(pub(h, best, { along_km: +along.toFixed(1) }));
  }
  r.json(out.sort((a, b) => a.along_km - b.along_km));
});

app.post('/api/hosts', (q, r) => {
  const b = q.body, name = str(b.name, 80), phone = str(b.phone, 10), type = b.type, meter = b.meter, lat = num(b.lat, 6, 38), lng = num(b.lng, 68, 98);
  const err = []; if (!name) err.push('name required'); if (!/^[6-9]\d{9}$/.test(phone)) err.push('valid 10-digit Indian mobile required');
  if (!BASE[type]) err.push('type must be socket, ac or dc'); if (!['meter', 'soc', 'time'].includes(meter)) err.push('meter must be meter, soc or time');
  if (lat == null || lng == null) err.push('location (inside India) required');
  const rate = BASE[type] && num(b.rate, BASE[type] * .75, BASE[type] * 1.25); if (BASE[type] && rate == null) err.push(`rate must be ${BASE[type] * .75} to ${BASE[type] * 1.25} per kWh`);
  if (b.safety_confirmed !== true) err.push('safety and responsibility confirmation required');
  if (err.length) return r.status(400).json({ errors: err });
  r.status(201).json({ id: insertHost({ name, phone, type, rate, meter, amenities: str(b.amenities, 200), hours: str(b.hours, 30) || '24 hours', lat, lng }) });
});

app.post('/api/hosts/:id/messages', (q, r) => {
  const body = str(q.body.body, 500), h = db.prepare('SELECT id FROM hosts WHERE id=?').get(q.params.id);
  if (!h || !body) return r.status(400).json({ error: 'valid host and message required' });
  db.prepare('INSERT INTO messages(host_id,body) VALUES(?,?)').run(h.id, body); r.json({ ok: true });
});

// Booking: traveller pays the flat FHC fee (payment is a stub here - plug in Razorpay/UPI); energy is paid to the host directly.
app.post('/api/bookings', (q, r) => {
  const h = db.prepare('SELECT * FROM hosts WHERE id=?').get(q.body.host_id), fee = FEES[q.body.vehicle];
  if (!h || fee == null) return r.status(400).json({ error: 'valid host_id and vehicle (scooter|car) required' });
  const code = String(Math.floor(1000 + Math.random() * 9000)), est = num(q.body.est_energy_cost, 0, 100000);
  const id = db.prepare('INSERT INTO bookings(host_id,vehicle,fee,est_energy_cost,code) VALUES(?,?,?,?,?)').run(h.id, q.body.vehicle, fee, est, code).lastInsertRowid;
  r.status(201).json({ booking_id: 'FHC' + (10000 + id), code, fee, host: { name: h.name, phone: h.phone, lat: h.lat, lng: h.lng } });
});


// ---- Map tile + geocoding proxies --------------------------------------------------------
// OpenStreetMap's servers block requests that don't identify the app (403 "Access blocked").
// So the browser asks OUR server, and our server fetches with a proper User-Agent and caches tiles on disk.
// Set CONTACT to your email or website. For production, use your own tile provider via TILE_URL.
const fs = require('fs');
const TILE_URL = process.env.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const UA = 'FHC/1.0 (' + (process.env.CONTACT || 'https://github.com/your-name/fhc') + ')';
const TILE_DIR = path.join(__dirname, 'tilecache'); fs.mkdirSync(TILE_DIR, { recursive: true });
app.get('/tiles/:z/:x/:y.png', async (q, r) => {
  const z = +q.params.z, x = +q.params.x, y = +q.params.y;
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 19 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return r.status(400).end();
  const f = path.join(TILE_DIR, `${z}-${x}-${y}.png`); r.set('Cache-Control', 'public, max-age=604800');
  try { if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 7 * 864e5) return r.type('png').send(fs.readFileSync(f));
    const t = await fetch(TILE_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y), { headers: { 'User-Agent': UA } });
    if (!t.ok) return r.status(t.status).end();
    const b = Buffer.from(await t.arrayBuffer()); fs.writeFileSync(f, b); r.type('png').send(b);
  } catch (e) { r.status(502).end() }
});
app.get('/api/geocode', async (q, r) => {
  const s = str(q.query.q, 200); if (!s) return r.status(400).json({ error: 'q required' });
  try { const g = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=' + encodeURIComponent(s), { headers: { 'User-Agent': UA } });
    r.json(await g.json()) } catch (e) { r.status(502).json({ error: 'geocoder unavailable' }) }
});

const port = process.env.PORT || 3000; app.listen(port, () => console.log('FHC running on http://localhost:' + port));
