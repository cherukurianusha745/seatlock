// Loads a realistic catalogue of live events (sample/fictional shows and venues).
// Safe to re-run: events that already exist (same name) are skipped.
// Usage: npm run seed
const bcrypt = require('bcryptjs');
const { pool, migrate } = require('../src/db');
const { cleanupTestData } = require('./cleanup');

const ORGANISER = { email: 'organiser@seatlock.demo', name: 'Seatlock Live Events', password: 'Organiser@123' };

// Default start 7:00 PM IST (13:30 UTC). `days` = earliest days from today; `weekday` (0=Sun..6=Sat) moves to the next such day;
// `utc: [h, m]` overrides the time (stored in UTC).
const EVENTS = [
  { name: 'Monsoon Sessions: An Evening of Indie Folk', category: 'Concert', venue: 'Open Air Amphitheatre, Cubbon Park Road', city: 'Bengaluru', days: 9, price: 1200, capacity: 150,
    description: 'Six acoustic acts, one open sky. Bring a shawl, find your spot on the terraced lawn, and listen to new indie-folk songs in Kannada, Hindi and English.' },
  { name: 'Midnight Raga Fusion Live', category: 'Concert', venue: 'Lalitha Kala Auditorium', city: 'Hyderabad', days: 14, price: 1800, capacity: 120,
    description: 'Sitar, bass guitar and electronic textures share the stage in a two-hour set that reinterprets late-night ragas for a modern audience. Reserved seating.' },
  { name: 'Coastal Beats: Electronic Night', category: 'Festival', venue: 'Beachfront Arena, RK Beach Road', city: 'Visakhapatnam', days: 21, price: 2500, capacity: 300,
    description: 'Five DJs, a sea-facing main stage and a laser-lit finale. Gates open at 6 PM; food courts and cloakroom included with every ticket.' },
  { name: 'Carnatic Vocal & Veena Evening', category: 'Classical', venue: 'Sri Venkateswara Cultural Hall', city: 'Tirupati', days: 6, price: 600, capacity: 200,
    description: 'A traditional kutcheri featuring a senior vocalist with veena and mridangam accompaniment. Doors open 30 minutes early; please be seated before the first piece.' },
  { name: 'Stand-Up Saturday: Laughs Unlimited', category: 'Comedy', venue: 'The Comedy Loft, Nungambakkam', city: 'Chennai', days: 4, weekday: 6, price: 750, capacity: 80,
    description: 'An intimate room, five comedians, and zero filler. A 90-minute showcase of fresh material in English and Tamil. Recommended for ages 16 and above.' },
  { name: 'Acoustic Rooftop Nights', category: 'Concert', venue: 'Skyline Terrace, Banjara Hills', city: 'Hyderabad', days: 11, price: 999, capacity: 60,
    description: 'Unplugged covers and originals with the city skyline behind you. Limited to 60 guests so every seat is close to the music. Includes one welcome drink.' },
  { name: 'Rock the Rayalaseema: Battle of Bands', category: 'Festival', venue: 'Town Hall Grounds', city: 'Anantapur', days: 18, price: 500, capacity: 250,
    description: 'Eight college and independent bands compete for the regional title, judged live by working musicians. Loud, local and very much worth the ticket.' },
  { name: 'Jazz & Chai Sunday Concert', category: 'Concert', venue: 'The Garden Cafe, Indiranagar', city: 'Bengaluru', days: 10, weekday: 0, utc: [11, 0], price: 1500, capacity: 40,
    description: 'A slow Sunday afternoon: a live jazz quartet, a menu of single-estate chai and baked snacks. Only 40 seats in the garden room.' },
  { name: 'Songwriting Workshop with Live Performance', category: 'Workshop', venue: 'Studio 9, Jubilee Hills', city: 'Hyderabad', days: 8, price: 1400, capacity: 25,
    description: 'Three hours on lyric structure, melody and performance, followed by a short live showcase of what the group writes. Bring a notebook; instruments optional.' },
];

(async () => {
  await migrate();
  await cleanupTestData(); // drop leftovers such as "E-ab76600" created by earlier test runs
  let org = (await pool.query('SELECT id FROM users WHERE email = ?', [ORGANISER.email])).rows[0];
  if (!org) {
    const r = await pool.query('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)',
      [ORGANISER.email, ORGANISER.name, await bcrypt.hash(ORGANISER.password, 10)]);
    org = { id: r.insertId };
  }
  let added = 0;
  for (const e of EVENTS) {
    const exists = (await pool.query('SELECT id FROM events WHERE name = ?', [e.name])).rows[0];
    if (exists) continue;
    const d = new Date(); d.setUTCDate(d.getUTCDate() + e.days);
    if (e.weekday !== undefined) while (d.getUTCDay() !== e.weekday) d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(...(e.utc || [13, 30]), 0, 0);
    await pool.query(
      `INSERT INTO events (name, capacity, description, venue, city, category, starts_at, price_minor, organiser_id)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [e.name, e.capacity, e.description, e.venue, e.city, e.category, d, e.price * 100, org.id]);
    added++;
  }
  console.log(`Seeded ${added} new event(s). Organiser login: ${ORGANISER.email} / ${ORGANISER.password}`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
