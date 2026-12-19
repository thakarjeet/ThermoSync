# ThermoSync

ThermoSync is a live multi-college hot-water session booking app. React + Vite serves the frontend; a Python API owns college structures, bathroom schedules, bookings, identities, and aggregate insights.

## What is implemented

- First-launch role selection with switchable Organizer and User roles.
- Organizer sign-up/login, college invite codes, a resumable hostel setup wizard, publishing/editing/archiving, and aggregate-only dashboards.
- User gate and college search, three-step college/hostel/floor onboarding, and saved server-issued user credentials.
- Bathroom schedule tabs by bath area and bathroom, server-generated availability, booking/waitlist/check-in/cancel, reservations across the floor, and server-backed personal and area insights.
- Demo University bootstrap, seeded demo reservations, and reset controls. Demo tools are hidden unless enabled and only affect Demo University.
- Server-side slot rules and time-zone handling, optimistic revisions, per-user daily quota, and MemoryStore, FileStore, and DynamoDB-backed storage.

Organizers receive aggregate counts and trends only; they cannot retrieve resident identities, booking PINs, or per-student activity.

## Run locally without Docker

Prerequisites: Node.js, npm, and Python 3.12 or newer.

```bash
npm ci

# Terminal 1 — persistent local API data in backend/.data/store.json
npm run api:py

# Terminal 2 — frontend at http://localhost:5173
npm run dev
```

The local API uses FileStore by default and preserves organizer, hostel, and booking data across restarts. Set `THERMOSYNC_DEMO_TOOLS=true` before starting the API to enable demo setup and controls:

```bash
THERMOSYNC_DEMO_TOOLS=true npm run api:py
curl -X POST http://localhost:3001/api/demo/bootstrap
```

The bootstrap endpoint creates Demo University, Block A (3 floors, 6 bath areas, 18 bathrooms), and its demo organizer account. Demo-only sign-in is `demo@thermosync.local` / `ThermoSyncDemo2026!`. Do not enable the demo tools or use these credentials for a real deployment.

## Run locally with SAM and DynamoDB Local

Prerequisites: AWS SAM CLI and Docker.

```bash
# Terminal 1 — starts DynamoDB Local, builds the function, and starts SAM
npm run api

# Terminal 2 — frontend at http://localhost:5173
npm run dev
```

Docker Desktop must be running, and `docker compose` and the AWS SAM CLI must be installed. `npm run api` starts the DynamoDB Local container and attaches SAM's function containers to the `thermosync` network; merely opening Docker Desktop does not start the database container. The SAM function connects using `DYNAMODB_ENDPOINT`; the table and GSI are created automatically when the local store initializes. The SAM local function container is recycled between requests, so in-memory state is not suitable for this mode. To validate the template, run `cd backend && sam validate --lint`.

For deployment, set a unique `AuthSecret` (at least 32 characters) and the exact production `AllowedOrigin`, then run `sam deploy --guided`. The deployment template defaults `DemoTools` to false. Set `VITE_API_BASE` to the deployed API base URL when building the static frontend.

## API overview

- Public: `GET /api/status`, `GET /api/health`, `GET /api/colleges?q=`, `GET /api/colleges/{id}/hostels`, `GET /api/hostels/{id}/structure`.
- User: `POST /api/users`, `GET|PUT /api/me`, `GET /api/me/stats`, `GET /api/me/reservations`, `GET /api/hostels/{id}/availability`, `GET /api/bathrooms/{id}/slots`, `POST /api/bathrooms/{id}/slots/{slotId}/{book|waitlist|check-in|cancel}`, and `GET /api/areas/{id}/insights`.
- Organizer: `POST /api/org/signup|login`, `GET /api/org/me`, `GET|POST /api/org/hostels`, `PUT /api/org/hostels/{id}`, `POST /api/org/hostels/{id}/{publish|archive}`, and `GET /api/org/overview`.
- Demo-only: `POST /api/demo/bootstrap`, `POST /api/demo/seed`, and `POST /api/demo/reset`.

User and organizer routes require a bearer credential. User tokens are random and stored hashed; organizer tokens are signed and expire after 12 hours. Passwords are hashed with PBKDF2-HMAC-SHA256. Request bodies are limited to 10 KB.

## Data model and rules

The single-table DynamoDB model uses `pk`/`sk`, an optional college-search GSI, and a 30-day TTL for bathroom-day records. Each bathroom has an independently generated local-time schedule and optimistic revision. The local FileStore is appropriate for development only; DynamoDB is required for shared multi-instance production use.

A session lasts 20 minutes, with a 2-minute reheating gap, two bookings per user per hostel-local day, check-in within 3 minutes, and a 2-minute waitlist offer. Quiet hours are 1:00–5:00 AM. Two 30-minute cleaning breaks begin at the nearest generated session end to 10:00 AM and 3:00 PM.

## Tests and build

```bash
npm test
npm run build
```

`npm test` runs the JavaScript schedule/API/session tests and Python unit tests. When SAM CLI is installed, also run `sam validate --lint` and `sam build` from `backend/`.

## Project map

| Path | Purpose |
| --- | --- |
| `src/App.jsx` | Role selection and hash-route shell |
| `src/UserApp.jsx`, `src/OrganizerApp.jsx` | Role-specific session state and navigation |
| `src/screens/` | Role chooser, onboarding, organizer setup/dashboard, user insights, and demo lab |
| `src/ResidentApp.jsx` | User booking, bathroom tabs, polling, reservations, and actions |
| `src/api.js`, `src/session.js` | API transport, server-clock offset, and browser sessions |
| `backend/src/v3_api.py` | Multi-college API, identity, booking, and analytics |
| `backend/src/scheduling.py` | Canonical time-zone-aware bathroom slot generation |
| `backend/src/store.py` | MemoryStore, FileStore, and DynamoStore |
| `backend/local_server.py` | Docker-free local API server |
| `backend/template.yaml` | AWS SAM function, API, and DynamoDB table |
| `docker-compose.yml` | DynamoDB Local |

## Decisions and known limitations

- Schedule dates, quiet hours, and cleaning-break targets use the college's IANA time zone; API timestamps use UTC.
- Slot IDs are deterministic per bathroom and hostel-local date/time. Structure IDs are immutable and labels can change independently.
- Clearing browser storage creates a new user profile; registered profiles, not devices or verified identities, are counted as users.
- Organizer email is not verified, password reset is out of scope, and the demo organizer is intentionally shared test access.
- Use DynamoDB for production concurrency and persistence. FileStore is a local development option, not a distributed database.
- The browser acceptance flow has been manually verified against the local API; no automated Playwright test suite is included yet.
