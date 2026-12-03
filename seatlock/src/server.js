const { createApp } = require('./app');
const { pool, migrate } = require('./db');
require('dotenv').config();
async function sweep() {
  // Housekeeping only: correctness never depends on this (availability already
  // ignores lapsed holds). It just flips their status so lists/history are tidy.
  const r = await pool.query(
    `UPDATE reservations SET status='EXPIRED' WHERE status='HELD' AND expires_at <= UTC_TIMESTAMP(3)`);
  if (r.rowCount) console.log(`sweeper: expired ${r.rowCount} hold(s)`);
}

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
  await migrate();
  const port = Number(process.env.PORT || 3000);

createApp().listen(port, "0.0.0.0", () => {
    console.log(`SeatLock running on port ${port}`);
});
  setInterval(() => sweep().catch((e) => console.error('sweep failed', e.message)),
    Number(process.env.SWEEP_INTERVAL_MS || 5000));
})().catch((e) => { console.error(e); process.exit(1); });
