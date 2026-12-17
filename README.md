# ThermoSync

ThermoSync helps hostel residents reserve hot-water sessions instead of waiting in a queue. The demo has two sample geysers, 20-minute sessions with a 2-minute cooldown, a two-booking daily limit, booking codes, check-in, per-slot waitlists, and automatic no-show expiry. Sessions are generated for the whole local calendar day from midnight to 1 AM and from 5 AM to midnight; there are no bookings during 1–5 AM quiet hours. The interface shows the next 10 sessions for the selected geyser, with the window advancing as sessions end.

## What this version does

- Shows upcoming sample sessions for two geysers.
- Generates the full daily schedule automatically, leaving the 1–5 AM quiet-hours window empty.
- Schedules 20-minute sessions at 22-minute intervals to leave a 2-minute cooldown.
- Limits the visible list to the next 10 sessions and brings the 11th into view when the first session ends.
- Limits each browser resident ID to two bookings per day.
- Lets a resident join an occupied session's waitlist; if the booked resident misses the three-minute check-in grace, the first eligible waitlisted resident gets a two-minute check-in offer. The session closes if that offer expires.
- Filters the schedule by all sessions, available sessions, and reservations made in this browser.
- Sends booking, check-in, cancellation, and expiry actions through an AWS SAM local Lambda API.
- Blocks a slot that is already reserved in the current browser's saved schedule.
- Allows the current browser to cancel its upcoming reservation and check in once the session starts.
- Expires a reservation when its check-in window passes.
- Saves the demo schedule in this browser's `localStorage`.
- Shows API connection state, last refresh time, empty states, and a manual refresh control.

This is a hackathon prototype, not a production booking system. Each browser uses a persistent locally generated resident ID; this is not authentication, and a user can bypass the limit by clearing browser storage or changing the client. The browser holds a saved copy of the demo schedule, while the local SAM process serializes booking mutations with a process-level lock. Separate processes or deployed Lambda instances do not share that in-memory state, and no DynamoDB table is currently configured. Do not use it to coordinate a real hostel geyser. The project is not deployed to AWS and does not control physical equipment.

## Run locally

Prerequisites: Node.js/npm, AWS SAM CLI, and Docker Desktop running. No AWS account, AWS CLI credentials, or payment method is needed for local SAM commands.

Open two PowerShell terminals in the repo folder.

**Terminal 1 — start the Lambda API using SAM:**

```powershell
sam build --template-file backend\template.yaml --region ap-south-1
sam local start-api --template-file backend\template.yaml --port 3001 --region ap-south-1
```

Leave this terminal open. SAM uses Docker to run the Lambda function locally.

**Terminal 2 — start the website:**

```powershell
npm install
npm run dev
```

Open the localhost URL Vite prints (usually `http://localhost:5173`). The Vite development server forwards `/api` requests to SAM on port 3001.

If you see **Local API offline**, check that Docker Desktop is running and that Terminal 1 still shows SAM listening on port 3001. Do not run `sam deploy`; that is not part of this local setup.

## Local backend tests

With Python 3 installed:

```powershell
python -m unittest discover -s backend\tests
```

Run the client-side schedule tests with Node.js:

```powershell
node --test src\schedule.test.js
```

## Team workflow

- UI: work on `src\App.jsx` and `src\styles.css`.
- Backend: work on `backend\src\app.py` and `backend\template.yaml`.
- QA/demo: run the checklist below, maintain sample data, README, writeup, and demo.

Create a feature branch for each change and merge it into `main` after review. Never add AWS keys, passwords, real student data, or `.env` secrets to Git.

## Demo checklist

1. Select a geyser, filter available sessions, and reserve one.
2. Show the generated check-in code.
3. Open **My reservations** and show the saved reservation.
4. Cancel a future reservation and show that the slot becomes available again.
5. Explain that check-in becomes available at the reserved session time; then demonstrate check-in with a session whose time has arrived.
6. Try to reserve the same slot again and show that the API rejects it.
7. Demonstrate the two-booking daily cap and waitlist promotion after the three-minute check-in grace, including the waitlisted resident's two-minute offer.
8. Explain the 20-minute session duration and two-minute cooldown.
9. Show SAM running the Lambda locally and say clearly that this build is not deployed.

For the event submission, list the coding assistants used, credit outside code/assets, publish the repository, and provide a YouTube demo under three minutes. Confirm the final deadline and submission form on the event page.

After changing backend configuration, rebuild and restart the local SAM API so it uses the updated settings.
