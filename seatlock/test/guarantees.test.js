// Integration tests against a REAL Postgres (set DATABASE_URL). Each test maps to a guarantee.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.HOLD_TTL_SECONDS = '60';
process.env.MAX_SEATS_PER_HOLD = '10';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../src/app');
const { pool, migrate } = require('../src/db');
const { cleanupTestData } = require('../scripts/cleanup');

let server, base;
before(async () => {
  await migrate();
  await cleanupTestData();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
// Tests never leave data behind: all test users use @test.dev and are removed here.
after(async () => { server.close(); await cleanupTestData(); await pool.end(); });

async function api(method, path, { token, body, headers } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const tag = crypto.randomUUID().slice(0, 8);
let n = 0;
async function newUser() {
  const r = await api('POST', '/api/auth/signup', { body: { email: `u${tag}-${n++}@test.dev`, password: 'password123', name: 'T' } });
  assert.equal(r.status, 201);
  return r.body.token;
}
async function newUsers(count) { return Promise.all(Array.from({ length: count }, newUser)); }
async function newEvent(token, capacity) {
  const r = await api('POST', '/api/events', { token, body: { name: 'TEST Event ' + tag, capacity } });
  assert.equal(r.status, 201);
  return r.body.id;
}
const hold = (token, eventId, seats) => api('POST', `/api/events/${eventId}/holds`, { token, body: { seats } });
const confirm = (token, id, key) => api('POST', `/api/reservations/${id}/confirm`, { token, headers: { 'idempotency-key': key } });
const audit = async (token, eventId) => (await api('GET', `/api/events/${eventId}/audit`, { token })).body;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('accounts: signup, duplicate, login, auth required', async () => {
  const email = `acct${tag}@test.dev`;
  assert.equal((await api('POST', '/api/auth/signup', { body: { email, password: 'password123', name: 'A' } })).status, 201);
  assert.equal((await api('POST', '/api/auth/signup', { body: { email: email.toUpperCase(), password: 'password123', name: 'A' } })).status, 409);
  assert.equal((await api('POST', '/api/auth/login', { body: { email, password: 'wrongpass' } })).status, 401);
  const ok = await api('POST', '/api/auth/login', { body: { email, password: 'password123' } });
  assert.equal(ok.status, 200);
  assert.equal((await api('GET', '/api/events')).status, 401);
  assert.equal((await api('POST', '/api/auth/signup', { body: { email: 'bad', password: 'x', name: '' } })).status, 400);
});

test('G1: 60 concurrent single-seat holds on 10 seats -> exactly 10 succeed', async () => {
  const org = await newUser();
  const users = await newUsers(60);
  const ev = await newEvent(org, 10);
  const results = await Promise.all(users.map((t) => hold(t, ev, 1)));
  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => r.status === 409).length;
  assert.equal(ok, 10);
  assert.equal(rejected, 50);
  const a = await audit(org, ev);
  assert.equal(a.active_holds, 10);
  assert.equal(a.available, 0);
  assert.ok(a.balanced);
});

test('G1: two people race for the last seat -> exactly one wins (repeated 15x)', async () => {
  const org = await newUser();
  const [a, b] = await newUsers(2);
  for (let i = 0; i < 15; i++) {
    const ev = await newEvent(org, 1);
    const [r1, r2] = await Promise.all([hold(a, ev, 1), hold(b, ev, 1)]);
    assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
  }
});

test('G1: mixed hold sizes under load never exceed capacity', async () => {
  const org = await newUser();
  const users = await newUsers(40);
  const ev = await newEvent(org, 25);
  const results = await Promise.all(users.map((t, i) => hold(t, ev, (i % 4) + 1)));
  const granted = results.filter((r) => r.status === 201).reduce((s, r) => s + r.body.seats, 0);
  assert.ok(granted <= 25, `granted ${granted} > 25`);
  const a = await audit(org, ev);
  assert.equal(a.active_holds, granted);
  assert.equal(a.available, 25 - granted);
});

test('G1/G5: concurrent holds + confirms + cancels keep the books balanced', async () => {
  const org = await newUser();
  const users = await newUsers(30);
  const ev = await newEvent(org, 12);
  const holds = (await Promise.all(users.map((t) => hold(t, ev, 1).then((r) => ({ t, r }))))).filter((x) => x.r.status === 201);
  assert.equal(holds.length, 12);
  await Promise.all(holds.map(({ t, r }, i) =>
    i % 3 === 0 ? api('POST', `/api/reservations/${r.body.id}/cancel`, { token: t })
    : i % 3 === 1 ? confirm(t, r.body.id, crypto.randomUUID()) : Promise.resolve()));
  // 4 cancelled (freed), 4 confirmed, 4 still held => 8 used, 4 free
  const a = await audit(org, ev);
  assert.equal(a.confirmed_bookings, 4);
  assert.equal(a.active_holds, 4);
  assert.equal(a.available, 4);
  assert.ok(a.balanced);
  const refill = await Promise.all(users.slice(12).map((t) => hold(t, ev, 1)));
  assert.equal(refill.filter((r) => r.status === 201).length, 4); // freed seats are re-bookable, none lost
  assert.equal((await audit(org, ev)).available, 0);
});

test('G2: an unconfirmed hold stops counting after TTL and seats are bookable again', async () => {
  const org = await newUser();
  const [a, b] = await newUsers(2);
  const ev = await newEvent(org, 2);
  process.env.HOLD_TTL_SECONDS = '2';
  const h = await hold(a, ev, 2);
  process.env.HOLD_TTL_SECONDS = '60';
  assert.equal(h.status, 201);
  assert.equal(h.body.ttl_seconds, 2);
  assert.ok(h.body.ttl_seconds_remaining >= 1);
  assert.equal((await hold(b, ev, 1)).status, 409);
  await sleep(2300); // no sweeper running in tests: this proves lazy expiry
  assert.equal((await audit(org, ev)).available, 2);
  assert.equal((await hold(b, ev, 2)).status, 201);
  const late = await confirm(a, h.body.id, crypto.randomUUID());
  assert.equal(late.status, 409);
  const mine = await api('GET', '/api/me/reservations', { token: a });
  assert.equal(mine.body.reservations.find((r) => r.id === h.body.id).status, 'EXPIRED');
});

test('G3: 12 concurrent confirms with the same key -> one booking, same result', async () => {
  const org = await newUser();
  const [u] = await newUsers(1);
  const ev = await newEvent(org, 5);
  const h = await hold(u, ev, 3);
  const key = crypto.randomUUID();
  const rs = await Promise.all(Array.from({ length: 12 }, () => confirm(u, h.body.id, key)));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(new Set(rs.map((r) => r.body.booking.id)).size, 1);
  assert.equal(rs.filter((r) => !r.body.replayed).length, 1);
  assert.equal(new Set(rs.map((r) => r.body.booking.confirmed_at)).size, 1);
  const a = await audit(org, ev);
  assert.equal(a.confirmed_bookings, 3);
  const { rows } = await pool.query(`SELECT CAST(COUNT(*) AS SIGNED) AS c FROM reservations WHERE event_id=? AND status='CONFIRMED'`, [ev]);
  assert.equal(rows[0].c, 1);
  // a later retry (after commit) still returns the stored result, even if TTL would have lapsed
  const again = await confirm(u, h.body.id, key);
  assert.equal(again.body.replayed, true);
});

test('G3: key misuse and missing key are rejected', async () => {
  const org = await newUser();
  const [u] = await newUsers(1);
  const ev = await newEvent(org, 5);
  const h1 = await hold(u, ev, 1);
  const h2 = await hold(u, ev, 1);
  const key = crypto.randomUUID();
  assert.equal((await confirm(u, h1.body.id, key)).status, 200);
  assert.equal((await confirm(u, h2.body.id, key)).status, 422);        // same key, different hold
  assert.equal((await confirm(u, h1.body.id, crypto.randomUUID())).status, 409); // new key, already booked
  assert.equal((await api('POST', `/api/reservations/${h2.body.id}/confirm`, { token: u })).status, 400); // no key
});

test('G4: users cannot confirm or cancel someone else\'s hold or booking', async () => {
  const org = await newUser();
  const [owner, thief] = await newUsers(2);
  const ev = await newEvent(org, 5);
  const h = await hold(owner, ev, 2);
  assert.equal((await confirm(thief, h.body.id, crypto.randomUUID())).status, 403);
  assert.equal((await api('POST', `/api/reservations/${h.body.id}/cancel`, { token: thief })).status, 403);
  assert.equal((await audit(org, ev)).active_holds, 2); // untouched
  const key = crypto.randomUUID();
  assert.equal((await confirm(owner, h.body.id, key)).status, 200);
  assert.equal((await api('POST', `/api/reservations/${h.body.id}/cancel`, { token: thief })).status, 403);
  assert.equal((await confirm(thief, h.body.id, key)).status, 403); // even replaying the owner's key
  assert.equal((await audit(org, ev)).confirmed_bookings, 2);
  assert.equal((await api('GET', '/api/me/reservations', { token: thief })).body.reservations.length, 0);
  assert.equal((await confirm(thief, crypto.randomUUID(), 'k')).status, 404);
  assert.equal((await confirm(thief, 'not-a-uuid', 'k')).status, 400);
});

test('cancel: cancelling a hold or a booking returns the seats; cancel is repeatable', async () => {
  const org = await newUser();
  const [u] = await newUsers(1);
  const ev = await newEvent(org, 4);
  const h = await hold(u, ev, 4);
  assert.equal((await audit(org, ev)).available, 0);
  assert.equal((await api('POST', `/api/reservations/${h.body.id}/cancel`, { token: u })).status, 200);
  assert.equal((await audit(org, ev)).available, 4);
  assert.equal((await api('POST', `/api/reservations/${h.body.id}/cancel`, { token: u })).status, 200);
  assert.equal((await confirm(u, h.body.id, crypto.randomUUID())).status, 409);
  const h2 = await hold(u, ev, 4);
  await confirm(u, h2.body.id, crypto.randomUUID());
  assert.equal((await audit(org, ev)).available, 0);
  assert.equal((await api('POST', `/api/reservations/${h2.body.id}/cancel`, { token: u })).status, 200);
  assert.equal((await audit(org, ev)).available, 4);
});

test('validation: bad inputs are rejected server-side', async () => {
  const org = await newUser();
  assert.equal((await api('POST', '/api/events', { token: org, body: { name: 'x', capacity: 0 } })).status, 400);
  assert.equal((await api('POST', '/api/events', { token: org, body: { name: 'x', capacity: 1.5 } })).status, 400);
  assert.equal((await api('POST', '/api/events', { token: org, body: { name: '', capacity: 5 } })).status, 400);
  const ev = await newEvent(org, 5);
  for (const seats of [0, -1, 2.5, '2', 11, null]) assert.equal((await hold(org, ev, seats)).status, 400);
  assert.equal((await hold(org, 999999999, 1)).status, 404);
  assert.equal((await api('GET', '/api/events/abc', { token: org })).status, 400);
});

test('browse: list shows live availability', async () => {
  const org = await newUser();
  const ev = await newEvent(org, 7);
  await hold(org, ev, 3);
  const list = await api('GET', '/api/events', { token: org });
  const e = list.body.events.find((x) => x.id === ev);
  assert.deepEqual([e.capacity, e.held, e.confirmed, e.available], [7, 3, 0, 4]);
});

test('event details: venue, city, category, start time and price are stored and returned', async () => {
  const org = await newUser();
  const when = new Date(Date.now() + 7 * 864e5).toISOString();
  const r = await api('POST', '/api/events', { token: org, body: { name: 'TEST Detail ' + tag, capacity: 50, venue: 'Town Hall', city: 'Anantapur', category: 'Comedy', starts_at: when, price: 499.5, description: 'Test show' } });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.venue, r.body.city, r.body.category, r.body.price, r.body.price_minor], ['Town Hall', 'Anantapur', 'Comedy', 499.5, 49950]);
  const h = await hold(org, r.body.id, 2);
  assert.equal(h.status, 201);
  assert.equal(h.body.total, 999); // 2 seats x 499.50
  const mine = await api('GET', '/api/me/events', { token: org });
  assert.ok(mine.body.events.some((e) => e.id === r.body.id && e.held === 2));
  for (const bad of [{ category: 'Nope' }, { price: -1 }, { starts_at: 'not a date' }, { starts_at: '2001-01-01T00:00:00Z' }])
    assert.equal((await api('POST', '/api/events', { token: org, body: { name: 'x', capacity: 5, ...bad } })).status, 400);
});

test('an event that has already started cannot be booked', async () => {
  const org = await newUser();
  const ev = await newEvent(org, 5);
  await pool.query('UPDATE events SET starts_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 HOUR) WHERE id = ?', [ev]);
  const r = await hold(org, ev, 1);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /already started/);
});
