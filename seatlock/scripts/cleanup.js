// Removes automated-test data (everything owned by *@test.dev users) so demo databases stay clean.
// Usage: npm run cleanup
const { pool } = require('../src/db');

async function cleanupTestData() {
  const T = "u.email LIKE '%@test.dev'";
  await pool.query(`DELETE i FROM idempotency_keys i JOIN users u ON u.id = i.user_id WHERE ${T}`);
  await pool.query(`DELETE r FROM reservations r JOIN users u ON u.id = r.user_id WHERE ${T}`);
  await pool.query(`DELETE r FROM reservations r JOIN events e ON e.id = r.event_id JOIN users u ON u.id = e.organiser_id WHERE ${T}`);
  await pool.query(`DELETE e FROM events e JOIN users u ON u.id = e.organiser_id WHERE ${T}`);
  await pool.query(`DELETE u FROM users u WHERE ${T}`);
}
module.exports = { cleanupTestData };

if (require.main === module) {
  require('../src/db').migrate()
    .then(cleanupTestData)
    .then(() => { console.log('Test data removed.'); return pool.end(); })
    .catch((e) => { console.error(e); process.exit(1); });
}
