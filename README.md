# SeatLock – Smart Event Booking & Seat Management System

A secure and reliable event booking platform that manages limited-capacity events while preventing overbooking through database-level concurrency control.

## 🌐 Project Overview

SeatLock is a database-driven event booking application developed to solve one of the most important challenges in online booking systems: managing a limited number of seats when multiple users attempt to book simultaneously.

The application allows users to register, log in, browse events, reserve seats temporarily, confirm bookings, and manage their reservations. Organizers can create events with predefined seat capacities.

The system focuses on data consistency, booking reliability, security, and accurate seat inventory management.

## 📸 Application Preview

<!-- Add your actual website screenshot in docs/images/seatlock-preview.png -->

![SeatLock Application Preview](docs/images/seatlock-preview.png)

*SeatLock – Event Booking and Seat Management Dashboard*

## ✨ Key Features

### 1. User Authentication
- User registration and login.
- Secure account access.
- User-specific booking management.

### 2. Event Management
- Organizers can create events.
- Define event names and seat capacity.
- Browse available events.
- View current seat availability.

### 3. Temporary Seat Reservation
- Reserve between 1 and N seats.
- Temporarily hold seats before confirmation.
- Display the hold expiration countdown.
- Release expired reservations automatically.

### 4. Booking Confirmation
- Convert valid seat holds into confirmed bookings.
- Support idempotency keys.
- Prevent duplicate bookings when confirmation requests are retried.

### 5. Booking Cancellation
- Cancel eligible holds and bookings.
- Automatically return released seats to available inventory.
- Manage booking history.

### 6. My Bookings
- View personal reservations.
- Track active holds.
- View confirmed bookings.
- Check booking status.

## 🔐 Core System Guarantees

SeatLock is designed around five important correctness guarantees.

| Guarantee | Description |
|---|---|
| G1 – No Overselling | Active holds and confirmed bookings never exceed event capacity. |
| G2 – Automatic Expiration | Expired holds release their seats back into inventory. |
| G3 – Idempotent Confirmation | Retrying the same confirmation request does not create another booking. |
| G4 – Ownership Validation | Users can only confirm or cancel their own reservations. |
| G5 – Inventory Reconciliation | Available seats always equal capacity minus active holds and confirmed bookings. |

## ⚙️ Technology Stack

Update this section to match the technologies actually used in your implementation.

- **Backend:** Node.js
- **Database:** [Your actual database]
- **Frontend:** [Your actual frontend technology]
- **API:** REST API
- **Testing:** Automated booking and concurrency tests
- **Version Control:** Git and GitHub
- **Containerization:** Docker and Docker Compose (if configured and tested)

## 🏗️ Project Structure

```text
seatlock/
│
├── db/
│   └── schema.sql
│
├── public/
│   └── index.html
│
├── scripts/
│   ├── cleanup.js
│   └── seed.js
│
├── src/
│   ├── app.js
│   ├── db.js
│   └── server.js
│
├── test/
│   └── guarantees.test.js
│
├── .env.example
├── .gitignore
├── docker-compose.yml
├── package.json
├── package-lock.json
├── PROMPTS.md
└── README.md
```

## 🚀 Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/cherukurianusha745/seatlock.git
```

### 2. Navigate to the project directory

```bash
cd seatlock/seatlock
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file using `.env.example` as a reference.

Configure the required database connection and application settings.

### 5. Start the application

Use the start command defined in `package.json`.

```bash
npm start
```

### 6. Open the application

Visit the local URL configured by your application.

## 🧪 Testing and Validation

The project includes automated tests for important booking guarantees.

Testing should cover:

- Simultaneous requests for the last available seat.
- Automatic release of expired holds.
- Repeated confirmation requests with the same idempotency key.
- Unauthorized booking and cancellation attempts.
- Accurate seat availability after booking, cancellation, and expiration.

Run the test command configured in `package.json`.

## 🎯 Project Objective

The primary objective of SeatLock is to build a reliable booking system that maintains data integrity even under concurrent user requests.

Unlike a basic event booking application, SeatLock focuses on database-level consistency, secure reservation ownership, idempotent operations, and accurate inventory management.

## 📌 Future Enhancements

- Online payment integration.
- Email and SMS booking notifications.
- QR-code-based booking tickets.
- Event analytics dashboard.
- Advanced organizer management.
- Improved real-time booking updates.

## 👩‍💻 Developer

**Cherukuri Anusha**

Computer Science and Engineering

GitHub: [@cherukurianusha745](https://github.com/cherukurianusha745)

## 📄 License

Refer to the LICENSE file in this repository.
