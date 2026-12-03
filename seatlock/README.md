# Seatlock Live: concert & live-event booking (MySQL + Node.js)

Node.js + Express + **MySQL 8** (InnoDB). Sells exactly the seats that exist, never one more.
Holds expire by themselves, confirms are idempotent, users can only touch their own reservations.

## Run locally
```bash
docker compose up -d                # MySQL 8 on :3306 (or use your own MySQL, see below)
npm install
export DATABASE_URL=mysql://root:root@127.0.0.1:3306/seatlock
export JWT_SECRET=any-long-random-string
export DB_ALLOW_PUBLIC_KEY=true     # local MySQL 8 without TLS
npm run seed                        # loads 9 realistic sample events + a demo organiser (safe to re-run)
npm start                           # tables are created automatically on boot -> http://localhost:3000
npm test                            # integration tests against the real DB
```
Own MySQL instead of Docker: `CREATE DATABASE seatlock;` then point `DATABASE_URL` at it. Needs MySQL 8.0.16+ (CHECK constraints) or MariaDB 10.5+.

`npm run seed` prints the organiser login (`organiser@seatlock.demo` / `Organiser@123`). `npm run cleanup` deletes automated-test data (everything owned by `@test.dev` users); `npm test` does this itself before and after running, so test events never appear on your site.

## Features
- **Events** with name, category, venue, city, date/time, per-seat price (INR), capacity and description. Search + category filter.
- **Booking flow:** choose seats -> 2-minute hold with live countdown -> confirm -> booking reference. Retries are safe (idempotency key sent by the UI).
- **My bookings:** ticket-style cards for holds, confirmed bookings and history; cancel any time.
- **Organiser dashboard:** publish events and watch capacity / held / booked / free update live.
- Events that have already started cannot be booked. Databases created by an earlier version are upgraded automatically on boot.

## Deploy
Any Node host + any hosted MySQL (Railway, Aiven, TiDB Cloud, Clever Cloud...). Set `DATABASE_URL`, `JWT_SECRET`, and `DB_SSL=true` if the provider requires TLS. Build command `npm install`, start command `npm start`, health check `/health`.

## How each guarantee is enforced
| | Mechanism (where to look) |
|---|---|
| **G1 No oversell** | `POST /events/:id/holds` runs in one transaction that first takes `SELECT ... FROM events WHERE id=? FOR UPDATE`. All holds for an event queue on that **row lock**, so the capacity check and the insert can't interleave with another hold. Different events don't block each other. `src/app.js`, "Hold" section. |
| **G2 Holds expire** | A seat counts only if `status='CONFIRMED'` or `status='HELD' AND expires_at > UTC_TIMESTAMP(3)`. Expiry is therefore **lazy and exact** (enforced in every query, by the DB clock). A background sweeper (`src/server.js`) additionally flips old holds to `EXPIRED` for tidy history; correctness never depends on it. |
| **G3 Idempotent confirm** | Client sends `Idempotency-Key`. Confirm locks the reservation row (`FOR UPDATE`), so concurrent retries serialize. First one flips `HELD -> CONFIRMED` and stores the response in `idempotency_keys` (PK `(user_id,idem_key)`, plus a unique index on `reservation_id`). Retries return the stored response (`Idempotent-Replay: true`). Same key on a different hold -> 422. |
| **G4 Owners only** | Every cancel/confirm loads the row and compares `user_id` to the JWT's user **on the server**: 403 if it's someone else's, 404 if it doesn't exist. Another user's key cannot replay their booking either (ownership is checked before the key lookup). |
| **G5 Books reconcile** | Nothing is stored as a counter. `available = capacity - active_holds - confirmed` is computed from the reservation rows each time, so it cannot drift. `GET /api/events/:id/audit` recomputes it and reports `balanced`. |

State machine: `HELD -> CONFIRMED | CANCELLED | EXPIRED`, `CONFIRMED -> CANCELLED`. Cancelled/expired rows consume nothing.

## API (all JSON; everything except auth needs `Authorization: Bearer <token>`)
| Method & path | Notes |
|---|---|
| `POST /api/auth/signup` `{email,password,name}` | 201 + token |
| `POST /api/auth/login` `{email,password}` | 200 + token |
| `POST /api/events` `{name,capacity}` | creator = organiser |
| `GET /api/events` / `GET /api/events/:id` | live `capacity, held, confirmed, available` |
| `POST /api/events/:id/holds` `{seats}` | 1..`MAX_SEATS_PER_HOLD`; 201 with `expires_at`, `ttl_seconds_remaining`; 409 if not enough seats |
| `POST /api/reservations/:id/confirm` + header `Idempotency-Key` | 200 `{booking, replayed}`; 409 if expired/cancelled |
| `POST /api/reservations/:id/cancel` | holds or bookings; seats return immediately |
| `GET /api/me/reservations` | my holds and bookings |
| `GET /api/events/:id/audit` | reconciliation check |

## Config
`DATABASE_URL` (mysql://...), `JWT_SECRET` (required) · `HOLD_TTL_SECONDS` (120) · `MAX_SEATS_PER_HOLD` (10) · `SWEEP_INTERVAL_MS` (5000) · `DB_SSL` · `DB_ALLOW_PUBLIC_KEY` · `DB_POOL_MAX`.

## MySQL-specific notes
- Transactions run at **READ COMMITTED** (MySQL defaults to REPEATABLE READ, which can read a stale snapshot). After the event row lock is granted, the seat count sees every committed hold.
- Times are stored as UTC `DATETIME(3)`; the pool sets `time_zone='+00:00'`.
- InnoDB deadlocks (error 1213) are retried up to 4 times inside `tx()`.
- `key` is a reserved word in MySQL, so the column is `idem_key` (case-sensitive `utf8mb4_bin`).

## Tests
`npm test` fires real concurrent HTTP requests: 60 users for 10 seats, a 2-person last-seat race x15, mixed hold sizes, 12 simultaneous confirm retries, TTL lapse with **no sweeper running**, ownership attacks, and balance audits. 14 tests, all passing.

## Trade-offs / what I'd do next
- One lock per event is simple and correct; a single mega-popular event serializes holds (fast, since the critical section is two small queries). At larger scale: Redis-fronted queue or sharded inventory buckets.
- Auth uses a stateless JWT (12h) with no refresh/revocation; add rate limiting on auth routes.
- Any signed-in user may create events (they become that event's organiser); roles weren't required.
