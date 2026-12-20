# ThermoSync

**A smarter way to share hostel hot-water facilities.**

ThermoSync is a multi-college platform for coordinating shared hostel geysers. Residents can discover available bathrooms, reserve hot-water sessions, join waitlists, and check in. Organizers configure hostel facilities and schedules while viewing operational trends through privacy-conscious aggregate analytics.

The project pairs a React + Vite web application with a Python API that can run locally or deploy to AWS through the Serverless Application Model (SAM).

---

## At a glance

- **Resident experience:** college and hostel onboarding, bathroom availability, slot booking, waitlisting, check-in, cancellation, and personal/area insights.
- **Organizer experience:** account registration and login, college invite codes, hostel setup, bathroom and floor configuration, publishing, archiving, and aggregate dashboards.
- **Scheduling rules:** server-generated local-time slots, reheating gaps, quiet hours, cleaning breaks, check-in windows, waitlist offers, and daily booking limits.
- **Storage options:** in-memory and file-backed stores for local development, plus DynamoDB for persistent AWS deployments.
- **Demo environment:** optional Demo University bootstrap, sample reservations, and reset endpoints.

> **Privacy:** organizer dashboards expose aggregate counts and trends. They do not expose resident identities, booking PINs, or per-student activity.

## How it works

```mermaid
flowchart LR
    R[Residents] --> UI[React web app]
    O[Organizers] --> UI
    UI --> API[Python API]
    API --> S[Scheduling and booking rules]
    API --> DB[(Storage layer)]
    DB --> FS[Local FileStore]
    DB --> DDB[(Amazon DynamoDB)]
```

The browser communicates with the API; scheduling and booking decisions are enforced server-side. In local development, the Vite server proxies `/api` requests to the Python API on port `3001`.

## Tech stack

| Area | Technology |
| --- | --- |
| Frontend | React 18, Vite |
| Styling | Tailwind CSS 4 |
| Motion and icons | Framer Motion, Lucide React |
| Backend | Python 3.12+ |
| Local API | Python `http.server` adapter |
| Cloud deployment | AWS SAM, AWS Lambda, API Gateway |
| Database | Amazon DynamoDB |
| Local database option | DynamoDB Local with Docker Compose |
| Tests | Node.js built-in test runner, Python `unittest` |

## Getting started

### Prerequisites

- Node.js and npm
- Python 3.12 or newer
- For the AWS-style local stack only: Docker and AWS SAM CLI

### Option 1: Run locally without Docker (recommended)

This is the quickest way to run the application. The API uses a persistent JSON `FileStore` at `backend/.data/store.json` by default.

```bash
# Install frontend dependencies
npm ci

# Terminal 1: start the Python API
npm run api:py

# Terminal 2: start the frontend
npm run dev
```

Open **http://localhost:5173**.

To enable the optional demo endpoints, set `THERMOSYNC_DEMO_TOOLS=true` before starting the API:

```bash
# macOS / Linux
THERMOSYNC_DEMO_TOOLS=true npm run api:py

# PowerShell
$env:THERMOSYNC_DEMO_TOOLS = "true"
npm run api:py
```

With demo tools enabled, bootstrap the sample environment in another terminal:

```bash
curl -X POST http://localhost:3001/api/demo/bootstrap
```

This creates Demo University, Block A (3 floors, 6 bath areas, and 18 bathrooms), along with a demo organizer account. Demo-only sign-in credentials are:

- Email: `demo@thermosync.local`
- Password: `ThermoSyncDemo2026!`

These credentials are for local demonstration only. Do not enable demo tools or reuse the demo credentials in a real deployment.

### Option 2: Run with AWS SAM and DynamoDB Local

Use this mode to exercise the Lambda/API Gateway and DynamoDB integration locally.

Prerequisites: Docker Desktop, Docker Compose, and AWS SAM CLI.

```bash
# Terminal 1: start DynamoDB Local and the SAM API
npm run api

# Terminal 2: start the frontend
npm run dev
```

The `api` script starts the DynamoDB Local container, builds the SAM application, and starts the local API. The SAM function connects through `DYNAMODB_ENDPOINT`; the table and global secondary index are initialized by the local store. SAM's function container is recycled between requests, so in-memory state is not appropriate for this mode.

To validate the SAM template independently:

```bash
cd backend
sam validate --lint
```

## Core workflows

### Residents

1. Choose the resident experience.
2. Find a college and select a hostel and floor.
3. Browse bathroom availability and generated time slots.
4. Book a slot, join its waitlist, check in, or cancel a reservation.
5. Review personal reservations and available area insights.

### Organizers

1. Register or sign in.
2. Create or resume a hostel setup using the college invite code.
3. Configure floors, bath areas, and bathrooms.
4. Publish or edit the hostel configuration.
5. Monitor aggregate usage and operational insights.

## Scheduling and booking rules

The server is the source of truth for availability and booking rules. The current defaults are:

| Rule | Default |
| --- | ---: |
| Hot-water session | 20 minutes |
| Reheating gap | 2 minutes |
| Check-in grace period | 3 minutes |
| Waitlist offer window | 2 minutes |
| Maximum bookings | 2 per user, per hostel-local day |
| Quiet hours | 1:00–5:00 AM |
| Cleaning breaks | Two 30-minute breaks, targeted near 10:00 AM and 3:00 PM |

Schedules and date boundaries use each college's IANA time zone; API timestamps are represented in UTC. Each bathroom has an independently generated schedule. Slot identifiers are deterministic for a bathroom and hostel-local date/time, while structure IDs remain stable when labels change.

## API overview

All routes are served under `/api`. User and organizer routes require a bearer credential unless otherwise noted.

| Area | Routes |
| --- | --- |
| Health and discovery | `GET /api/status`, `GET /api/health`, `GET /api/colleges?q=` |
| College structure | `GET /api/colleges/{id}/hostels`, `GET /api/hostels/{id}/structure` |
| Resident identity | `POST /api/users`, `GET\|PUT /api/me` |
| Resident activity | `GET /api/me/stats`, `GET /api/me/reservations`, `GET /api/hostels/{id}/availability` |
| Bathroom slots | `GET /api/bathrooms/{id}/slots`, `POST /api/bathrooms/{id}/slots/{slotId}/{book\|waitlist\|check-in\|cancel}` |
| Area insights | `GET /api/areas/{id}/insights` |
| Organizer identity | `POST /api/org/signup`, `POST /api/org/login`, `GET /api/org/me` |
| Organizer hostels | `GET\|POST /api/org/hostels`, `PUT /api/org/hostels/{id}`, `POST /api/org/hostels/{id}/{publish\|archive}` |
| Organizer overview | `GET /api/org/overview` |
| Demo-only | `POST /api/demo/bootstrap`, `POST /api/demo/seed`, `POST /api/demo/reset` |

Demo endpoints are disabled by default in the deployment template and should remain disabled in production.

## Data and security notes

- The DynamoDB design uses a single table with `pk`/`sk`, an optional college-search GSI, and a 30-day TTL for bathroom-day records.
- DynamoDB is the recommended store for shared, multi-instance production use. `FileStore` is intended for local development and is not a distributed database.
- User tokens are randomly generated and stored hashed. Organizer tokens are signed and expire after 12 hours.
- Passwords are hashed with PBKDF2-HMAC-SHA256.
- Request bodies are limited to 10 KB.
- Optimistic revisions help prevent conflicting updates.
- Organizer insights are aggregate-only by design.

Before deploying, use a unique `AuthSecret` of at least 32 characters and set `AllowedOrigin` to the exact production frontend origin. Never commit real credentials or secrets.

## Deploy to AWS

The SAM template provisions an API Gateway REST API, a Python 3.12 Lambda function, and a DynamoDB table with a GSI and TTL.

From the `backend/` directory, deploy interactively:

```bash
sam deploy --guided
```

For a production deployment:

1. Set `StageName` to `prod`.
2. Provide a unique `AuthSecret` (at least 32 characters).
3. Set `AllowedOrigin` to the exact deployed frontend origin.
4. Keep `DemoTools` set to `false`.
5. Build the frontend with `VITE_API_BASE` set to the deployed API base URL, without a trailing slash.

The template includes throttling for organizer signup and login. Review AWS service quotas, costs, logging, and operational requirements before exposing a production deployment.

## Tests and build

```bash
# JavaScript tests and Python unit tests
npm test

# Production frontend build
npm run build
```

The JavaScript tests use Node's built-in test runner; backend tests use Python `unittest`. If using SAM, also validate and build the backend from `backend/`:

```bash
sam validate --lint
sam build
```

## Project structure

```text
ThermoSync/
├── backend/
│   ├── src/
│   │   ├── app.py             # Lambda entry point and HTTP handling
│   │   ├── v3_api.py          # API routes, identity, booking, analytics
│   │   ├── scheduling.py      # Time-zone-aware slot generation
│   │   ├── security.py        # Authentication and password utilities
│   │   └── store.py           # Memory, file, and DynamoDB stores
│   ├── tests/                 # Python unit tests
│   ├── local_server.py        # Docker-free local API server
│   └── template.yaml         # AWS SAM infrastructure
├── scripts/
│   └── dev.mjs                # Starts local API and Vite together
├── src/
│   ├── components/            # Shared booking, dialog, and navigation UI
│   ├── screens/               # Role selection and onboarding screens
│   ├── App.jsx                # Role chooser and route shell
│   ├── ResidentApp.jsx        # Resident experience
│   ├── OrganizerApp.jsx       # Organizer experience
│   ├── UserApp.jsx            # User state and navigation
│   ├── api.js                 # API client and server-clock sync
│   ├── session.js             # Browser session handling
│   └── *.test.js              # Frontend unit tests
├── docker-compose.yml         # DynamoDB Local service
├── package.json
└── vite.config.js
```

## Current limitations

- Organizer email addresses are not verified, and password reset is not currently in scope.
- The demo organizer account is shared test access and must not be used for real data.
- Clearing browser storage creates a new resident profile. Profiles, rather than verified people or devices, are counted as users.
- `FileStore` is not suitable for concurrent multi-instance production deployments.
- The repository does not currently include an automated Playwright browser-acceptance suite.

## Contributing

Issues and pull requests are welcome. For a change that affects scheduling, booking, authentication, or data access, include or update tests that cover the relevant behavior.

## License

See [LICENSE](LICENSE) for the license applicable to this project.
