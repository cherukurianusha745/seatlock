-- MySQL 8 / MariaDB 10.5+ (InnoDB). Idempotent: safe to run on every boot.
CREATE TABLE IF NOT EXISTS users (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  email         VARCHAR(255) NOT NULL,
  name          VARCHAR(200) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY users_email_uq (email)            -- *_ci collation => case-insensitive uniqueness
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS events (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  name         VARCHAR(200) NOT NULL,
  capacity     INT NOT NULL,
  description  TEXT NULL,
  venue        VARCHAR(200) NULL,
  city         VARCHAR(100) NULL,
  category     VARCHAR(40) NOT NULL DEFAULT 'Concert',
  starts_at    DATETIME(3) NULL,
  price_minor  INT NOT NULL DEFAULT 0,          -- price per seat in paise (INR x 100), integers only
  organiser_id BIGINT NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT events_cap_pos CHECK (capacity > 0),
  CONSTRAINT events_name_nonempty CHECK (CHAR_LENGTH(TRIM(name)) > 0),
  FOREIGN KEY (organiser_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One table for holds AND bookings. A seat is "used" iff:
--   status = 'CONFIRMED'                                  (a booking), or
--   status = 'HELD' AND expires_at > UTC_TIMESTAMP(3)     (a live hold)
-- Availability is DERIVED from these rows, never stored, so it cannot drift (G5).
-- All times are stored in UTC.
CREATE TABLE IF NOT EXISTS reservations (
  id           CHAR(36) PRIMARY KEY,
  event_id     BIGINT NOT NULL,
  user_id      BIGINT NOT NULL,
  seats        INT NOT NULL,
  status       VARCHAR(10) NOT NULL,
  expires_at   DATETIME(3) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  confirmed_at DATETIME(3) NULL,
  cancelled_at DATETIME(3) NULL,
  CONSTRAINT res_seats_pos CHECK (seats > 0),
  CONSTRAINT res_status_ok CHECK (status IN ('HELD','CONFIRMED','CANCELLED','EXPIRED')),
  KEY reservations_event_status_idx (event_id, status),
  KEY reservations_user_idx (user_id, created_at),
  FOREIGN KEY (event_id) REFERENCES events(id),
  FOREIGN KEY (user_id)  REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Stored result of each confirm. The PRIMARY KEY is the last line of defence
-- against duplicates even if app logic were wrong. (`key` is reserved in MySQL, hence idem_key.)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id        BIGINT NOT NULL,
  idem_key       VARCHAR(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  reservation_id CHAR(36) NOT NULL,
  response       JSON NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, idem_key),
  UNIQUE KEY idempotency_one_per_reservation (reservation_id),   -- a hold is confirmed at most once, ever
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (reservation_id) REFERENCES reservations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
