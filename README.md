# ThermoSync

Reserve hostel hot-water sessions instead of queueing in the cold. A React + Vite app talks to a Python Lambda that runs locally with **AWS SAM CLI** and deploys to AWS with one command.

## What's in v2.2

**App**
- Full app shell with a collapsible sidebar (icon rail with tooltips, mobile drawer, bathroom switcher with live status dots, nav badges, daily-quota meter, API connection status, light/dark theme). Collapse state, theme and view survive reloads; views are deep-linkable (`#reservations`).
- **Live status** ring per bathroom with a real-time countdown, plus a **Smart pick** (quietest session in the next 4 hours) and **Next open** one-click reserve.
- **Day at a glance** timeline of every session (open / yours / reserved / live) with quiet hours and a "now" marker.
- Reserve, waitlist (also during the 3-minute grace), PIN check-in, cancel, **add to calendar (.ics)**, copy PIN, toasts.
- **My reservations**: active, waitlist position and history.
- **Insights**: demand-by-hour chart, utilisation, no-show rate, bathroom comparison, rules read live from the API.
- **Demo lab**: one-click "simulate a busy evening" and reset (served by the Lambda), backend health, and a 3-minute demo script.

**Backend (Lambda on SAM)**
- `GET /api/health`, `POST /api/{book|waitlist|check-in|cancel|expire}`, and demo-only `POST /api/{seed|reset}` (switch off with `DemoTools=false`).
- CORS headers, API throttling, rules unchanged (20-min sessions, 2-min reheat, 2 bookings/day, 3-min check-in grace, 2-min waitlist offer).
- **Optional DynamoDB persistence** (`PersistState=true`) with optimistic concurrency, so state is shared across Lambda instances once deployed.
- Falls back to in-browser logic if the API is unreachable.

This is still a hackathon prototype: the resident ID is a per-browser UUID, not authentication, and it does not control physical equipment.

## Run locally

Prerequisites: Node.js, [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) and Docker running. No AWS account or credentials are needed for local commands.

```bash
# terminal 1 – Lambda API through SAM (uses Docker)
npm run api            # = cd backend && sam build && sam local start-api   (port 3001 via samconfig.toml)

# terminal 2 – website
npm install
npm run dev            # http://localhost:5173, /api is proxied to port 3001
```

No Docker? `npm run api:py` serves the **same Lambda handler** through a tiny Python server on port 3001. If no API is running at all, the sidebar shows "Browser demo mode" and everything still works in the browser.

## Deploy to AWS (optional)

```bash
cd backend
sam validate --lint
sam build
sam deploy --guided     # defaults in samconfig.toml: StageName=prod PersistState=true DemoTools=false
```

Copy the `ApiUrl` output into `VITE_API_BASE` (e.g. `VITE_API_BASE=https://abc123.execute-api.ap-south-1.amazonaws.com/prod npm run build`) and host `dist/` anywhere static. Demo tools remain enabled by the SAM template for local demonstrations, but are disabled by the deployment profile.

Template parameters: `ReheatingGapMinutes`, `StageName`, `PersistState`, `DemoTools`.

## Tests

```bash
npm test                                           # JS schedule tests + backend tests
python -m unittest discover -s backend/tests -t .  # backend only (32 tests)
node --test src/schedule.test.js                   # schedule only
```

## Project map

| Path | Purpose |
| --- | --- |
| `src/App.jsx` | State, actions, routing between views |
| `src/engine.js` | Booking rules (offline fallback), API client, derived data, .ics export |
| `src/components/` | `Sidebar`, `BookView`, `Views` (reservations / insights / demo lab), `Dialogs` |
| `src/styles.css` | Design tokens (dark + light) and all component styles |
| `backend/src/app.py` | Lambda handler |
| `backend/src/scheduling.py` | Canonical hostel-timezone bathroom schedule and cleaning breaks |
| `backend/template.yaml`, `backend/samconfig.toml` | SAM template and defaults |
| `backend/local_server.py` | Docker-free stand-in for `sam local start-api` |

## Decisions

- Slot dates, quiet hours, and cleaning-break targets use the hostel's IANA time zone; API timestamps remain UTC.
- Slot IDs use the bathroom ID and hostel-local date/time, so refreshing a day's schedule does not change its identifiers.
- Cleaning starts at the end of the generated session nearest each target (10:00 and 15:00 local time); equal-distance ties choose the earlier session.

## Demo checklist

1. Open **Demo lab** → *Reset*, then *Simulate a busy evening*.
2. On **Book a session** show the live ring and timeline, then reserve the Smart pick; show the PIN and the sidebar quota.
3. Try a third booking (blocked by the daily limit) and join a waitlist.
4. Open **My reservations**, add to calendar, and check in with the PIN when the session starts.
5. Open **Insights**, then show SAM running the Lambda, `/api/health`, and `sam deploy`.

For the event submission: list the coding assistants used, credit outside code/assets, publish the repo, and add a YouTube demo under three minutes. Never commit AWS keys or real student data.
