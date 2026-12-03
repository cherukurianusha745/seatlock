const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, tx, HttpError } = require('./db');

const JWT_SECRET = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
  return process.env.JWT_SECRET;
};
const ttlSeconds = () => Number(process.env.HOLD_TTL_SECONDS || 120);
const maxSeats = () => Number(process.env.MAX_SEATS_PER_HOLD || 10);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// "Used" seats, evaluated by the database clock (UTC). A lapsed hold stops counting
// the instant expires_at passes - no sweeper needed for correctness (G2).
const USED_SQL = `
  COALESCE(SUM(CASE WHEN r.status = 'CONFIRMED' THEN r.seats END), 0) AS confirmed,
  COALESCE(SUM(CASE WHEN r.status = 'HELD' AND r.expires_at > UTC_TIMESTAMP(3) THEN r.seats END), 0) AS held`;

const CATEGORIES = ['Concert', 'Festival', 'Comedy', 'Classical', 'Workshop', 'Other'];

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parseId(v, what = 'id') {
  if (!/^\d{1,15}$/.test(String(v))) throw new HttpError(400, `Invalid ${what}`);
  return Number(v);
}
function parseUuid(v) {
  if (!UUID_RE.test(String(v))) throw new HttpError(400, 'Invalid reservation id');
  return String(v).toLowerCase();
}

function auth(req, _res, next) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Sign in required'));
  try {
    const p = jwt.verify(token, JWT_SECRET());
    req.user = { id: Number(p.sub), email: p.email, name: p.name };
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired token'));
  }
}

function presentEvent(row) {
  const held = Number(row.held), confirmed = Number(row.confirmed); // SUM() arrives as a string in MySQL
  return {
    id: Number(row.id), name: row.name, description: row.description, venue: row.venue, city: row.city,
    category: row.category, starts_at: row.starts_at, price: (row.price_minor || 0) / 100, price_minor: row.price_minor || 0,
    capacity: row.capacity, held, confirmed, available: row.capacity - held - confirmed,
    created_at: row.created_at,
  };
}
function presentReservation(r) {
  const live = r.status === 'HELD' && new Date(r.expires_at) > new Date();
  return {
    id: r.id, reference: String(r.id).slice(0, 8).toUpperCase(),
    event_id: Number(r.event_id), event_name: r.event_name, venue: r.venue, city: r.city, starts_at: r.starts_at,
    seats: r.seats, total: (r.seats * (r.price_minor || 0)) / 100,
    // a HELD row past its TTL is reported as EXPIRED even before the sweeper touches it
    status: r.status === 'HELD' && !live ? 'EXPIRED' : r.status,
    expires_at: r.status === 'HELD' ? r.expires_at : null,
    ttl_seconds_remaining: live ? Math.max(0, Math.ceil((new Date(r.expires_at) - Date.now()) / 1000)) : 0,
    created_at: r.created_at, confirmed_at: r.confirmed_at, cancelled_at: r.cancelled_at,
  };
}

const RES_SELECT = `SELECT r.*, e.name AS event_name, e.venue, e.city, e.starts_at, e.price_minor FROM reservations r JOIN events e ON e.id = r.event_id`;
const loadReservation = async (c, id) => (await c.query(`${RES_SELECT} WHERE r.id = ?`, [id])).rows[0];

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', wrap(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  }));

  // ---------- 1. Accounts ----------
  const issue = (u) => ({
    token: jwt.sign({ sub: u.id, email: u.email, name: u.name }, JWT_SECRET(), { expiresIn: '12h' }),
    user: { id: Number(u.id), email: u.email, name: u.name },
  });

  app.post('/api/auth/signup', wrap(async (req, res) => {
    const { email, password, name } = req.body || {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required');
    if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Name is required');
    const hash = await bcrypt.hash(password, 10);
    try {
      const r = await pool.query('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)',
        [email.trim(), name.trim(), hash]);
      res.status(201).json(issue({ id: r.insertId, email: email.trim(), name: name.trim() }));
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That email is already registered');
      throw e;
    }
  }));

  app.post('/api/auth/login', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string') throw new HttpError(400, 'Email and password are required');
    const { rows } = await pool.query('SELECT * FROM users WHERE email = ?', [email.trim()]);
    const ok = rows[0] && (await bcrypt.compare(password, rows[0].password_hash));
    if (!ok) throw new HttpError(401, 'Wrong email or password');
    res.json(issue(rows[0]));
  }));

  // ---------- 2. Create event ----------
  app.post('/api/events', auth, wrap(async (req, res) => {
    const b = req.body || {};
    const text = (v, max, what, required = false) => {
      if (v == null || v === '') { if (required) throw new HttpError(400, `${what} is required`); return null; }
      if (typeof v !== 'string' || v.trim().length > max) throw new HttpError(400, `${what} must be text up to ${max} characters`);
      return v.trim() || null;
    };
    const name = text(b.name, 200, 'Event name', true);
    if (!Number.isInteger(b.capacity) || b.capacity < 1 || b.capacity > 1_000_000) throw new HttpError(400, 'Capacity must be a whole number from 1 to 1,000,000');
    const description = text(b.description, 2000, 'Description');
    const venue = text(b.venue, 200, 'Venue');
    const city = text(b.city, 100, 'City');
    const category = b.category == null ? 'Concert' : b.category;
    if (!CATEGORIES.includes(category)) throw new HttpError(400, `Category must be one of: ${CATEGORIES.join(', ')}`);
    let startsAt = null;
    if (b.starts_at != null && b.starts_at !== '') {
      startsAt = new Date(b.starts_at);
      if (Number.isNaN(startsAt.getTime())) throw new HttpError(400, 'Start date/time is not valid');
      if (startsAt <= new Date()) throw new HttpError(400, 'Start date/time must be in the future');
    }
    const price = b.price == null || b.price === '' ? 0 : Number(b.price);
    if (!Number.isFinite(price) || price < 0 || price > 1_000_000) throw new HttpError(400, 'Price must be a number from 0 to 1,000,000');
    const ins = await pool.query(
      `INSERT INTO events (name, capacity, description, venue, city, category, starts_at, price_minor, organiser_id)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [name, b.capacity, description, venue, city, category, startsAt, Math.round(price * 100), req.user.id]);
    const { rows } = await pool.query('SELECT * FROM events WHERE id = ?', [ins.insertId]);
    res.status(201).json(presentEvent({ ...rows[0], held: 0, confirmed: 0 }));
  }));

  // ---------- 3. Browse with live availability ----------
  const eventSelect = `
    SELECT e.*, ${USED_SQL}
    FROM events e LEFT JOIN reservations r ON r.event_id = e.id`;

  app.get('/api/events', auth, wrap(async (_req, res) => {
    const { rows } = await pool.query(`${eventSelect} GROUP BY e.id ORDER BY (e.starts_at IS NULL), e.starts_at ASC, e.id DESC`);
    res.json({ events: rows.map(presentEvent) });
  }));

  app.get('/api/me/events', auth, wrap(async (req, res) => {
    const { rows } = await pool.query(`${eventSelect} WHERE e.organiser_id = ? GROUP BY e.id ORDER BY e.id DESC`, [req.user.id]);
    res.json({ events: rows.map(presentEvent) });
  }));

  app.get('/api/events/:id', auth, wrap(async (req, res) => {
    const id = parseId(req.params.id, 'event id');
    const { rows } = await pool.query(`${eventSelect} WHERE e.id = ? GROUP BY e.id`, [id]);
    if (!rows[0]) throw new HttpError(404, 'Event not found');
    res.json(presentEvent(rows[0]));
  }));

  // ---------- 4. Hold (the G1 critical section) ----------
  app.post('/api/events/:id/holds', auth, wrap(async (req, res) => {
    const eventId = parseId(req.params.id, 'event id');
    const seats = (req.body || {}).seats;
    if (!Number.isInteger(seats) || seats < 1 || seats > maxSeats())
      throw new HttpError(400, `seats must be a whole number from 1 to ${maxSeats()}`);

    const hold = await tx(async (c) => {
      // Row lock on the event: every hold for THIS event queues here, one at a
      // time. Other events are unaffected. The count below therefore can't be
      // stale by the time we insert - this is what makes "last seat" races safe.
      const ev = await c.query(
        'SELECT id, capacity, (starts_at IS NOT NULL AND starts_at <= UTC_TIMESTAMP(3)) AS started FROM events WHERE id = ? FOR UPDATE', [eventId]);
      if (!ev.rows[0]) throw new HttpError(404, 'Event not found');
      if (ev.rows[0].started) throw new HttpError(409, 'This event has already started');

      const used = await c.query(
        `SELECT COALESCE(SUM(seats), 0) AS used FROM reservations
          WHERE event_id = ? AND (status = 'CONFIRMED' OR (status = 'HELD' AND expires_at > UTC_TIMESTAMP(3)))`,
        [eventId]);
      const available = ev.rows[0].capacity - Number(used.rows[0].used);
      if (seats > available)
        throw new HttpError(409, available === 0 ? 'Sold out' : `Only ${available} seat(s) left`, { available });

      const id = crypto.randomUUID();
      await c.query(
        `INSERT INTO reservations (id, event_id, user_id, seats, status, expires_at)
         VALUES (?,?,?,?, 'HELD', DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND))`,
        [id, eventId, req.user.id, seats, ttlSeconds()]);
      return loadReservation(c, id);
    });
    res.status(201).json({ ...presentReservation(hold), ttl_seconds: ttlSeconds() });
  }));

  // ---------- 5. Confirm (G3 idempotent, G4 owner-only) ----------
  app.post('/api/reservations/:id/confirm', auth, wrap(async (req, res) => {
    const id = parseUuid(req.params.id);
    const key = req.get('idempotency-key');
    if (!key || key.length > 200) throw new HttpError(400, 'Idempotency-Key header is required (max 200 chars)');

    const { booking, replayed } = await tx(async (c) => {
      // Lock the reservation row: concurrent confirms of the same hold queue here,
      // so a retry that races the original sees the stored result instead of re-running.
      const r = await c.query('SELECT user_id, status FROM reservations WHERE id = ? FOR UPDATE', [id]);
      const row = r.rows[0];
      if (!row) throw new HttpError(404, 'Reservation not found');
      if (Number(row.user_id) !== req.user.id) throw new HttpError(403, 'This reservation belongs to someone else');

      const prior = await c.query('SELECT reservation_id, response FROM idempotency_keys WHERE user_id = ? AND idem_key = ?', [req.user.id, key]);
      if (prior.rows[0]) {
        if (prior.rows[0].reservation_id !== id)
          throw new HttpError(422, 'This Idempotency-Key was already used for a different reservation');
        const stored = prior.rows[0].response;
        return { booking: typeof stored === 'string' ? JSON.parse(stored) : stored, replayed: true };
      }

      if (row.status === 'CONFIRMED') throw new HttpError(409, 'Already confirmed with a different Idempotency-Key');
      if (row.status === 'CANCELLED') throw new HttpError(409, 'Reservation was cancelled');
      // The guarded UPDATE re-checks status and the DB clock atomically.
      const upd = await c.query(
        `UPDATE reservations SET status = 'CONFIRMED', confirmed_at = UTC_TIMESTAMP(3)
          WHERE id = ? AND status = 'HELD' AND expires_at > UTC_TIMESTAMP(3)`, [id]);
      if (upd.affectedRows !== 1) throw new HttpError(409, 'Hold expired - seats were released. Place a new hold.');

      const body = presentReservation(await loadReservation(c, id));
      await c.query('INSERT INTO idempotency_keys (user_id, idem_key, reservation_id, response) VALUES (?,?,?,?)',
        [req.user.id, key, id, JSON.stringify(body)]);
      return { booking: body, replayed: false };
    });
    res.set('Idempotent-Replay', String(replayed)).status(200).json({ booking, replayed });
  }));

  // ---------- 6. Cancel (hold or booking) ----------
  app.post('/api/reservations/:id/cancel', auth, wrap(async (req, res) => {
    const id = parseUuid(req.params.id);
    const out = await tx(async (c) => {
      const r = await c.query(
        'SELECT user_id, status, (expires_at <= UTC_TIMESTAMP(3)) AS lapsed FROM reservations WHERE id = ? FOR UPDATE', [id]);
      const row = r.rows[0];
      if (!row) throw new HttpError(404, 'Reservation not found');
      if (Number(row.user_id) !== req.user.id) throw new HttpError(403, 'This reservation belongs to someone else');
      if (row.status !== 'CANCELLED') { // cancelling twice is a harmless no-op
        if (row.status === 'EXPIRED' || (row.status === 'HELD' && row.lapsed))
          throw new HttpError(409, 'Hold already expired');
        await c.query(`UPDATE reservations SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3) WHERE id = ?`, [id]);
      }
      return loadReservation(c, id);
    });
    res.json(presentReservation(out));
  }));

  // ---------- 7. My bookings ----------
  app.get('/api/me/reservations', auth, wrap(async (req, res) => {
    const { rows } = await pool.query(`${RES_SELECT} WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 200`, [req.user.id]);
    res.json({ reservations: rows.map(presentReservation) });
  }));

  // ---------- G5: audit ----------
  app.get('/api/events/:id/audit', auth, wrap(async (req, res) => {
    const id = parseId(req.params.id, 'event id');
    const { rows } = await pool.query(`${eventSelect} WHERE e.id = ? GROUP BY e.id`, [id]);
    if (!rows[0]) throw new HttpError(404, 'Event not found');
    const e = presentEvent(rows[0]);
    res.json({
      event_id: e.id, capacity: e.capacity,
      active_holds: e.held, confirmed_bookings: e.confirmed, available: e.available,
      identity: 'available = capacity - active_holds - confirmed_bookings',
      balanced: e.available >= 0 && e.available + e.held + e.confirmed === e.capacity,
    });
  }));

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'Malformed JSON' });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    console.error(err);
    res.status(500).json({ error: 'Internal error' });
  });
  return app;
}

module.exports = { createApp };
