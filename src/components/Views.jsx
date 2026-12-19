import { CalendarDays, CalendarPlus, Clock3, Droplets, Hourglass, Sparkles, Target, Ticket, Trash2, UserRound, Users } from "lucide-react";
import {
  CHECK_IN_GRACE_MINUTES, MAX_BOOKINGS_PER_DAY, WAITLIST_CHECK_IN_MINUTES, REHEAT_COOLDOWN_MINUTES_VALUE,
  dailyBookingCount, demandByHour, formatCountdown, formatTime, bathroomStats, isOwned, localDateKey, quietestSlot, relativeTime, waitlistPosition
} from "../engine.js";
import { Pin } from "./BookView.jsx";

function Empty({ Icon, title, text, action }) {
  return (
    <div className="empty">
      <div className="ico"><Icon size={24} /></div>
      <h3>{title}</h3>
      <p className="sub" style={{ maxWidth: 380 }}>{text}</p>
      {action}
    </div>
  );
}

export function Reservations({ slots, ownedBookings, residentId, now, bathrooms, busy, onCancel, onCheckIn, onCalendar, onCopy, onBook }) {
  const gname = (id) => bathrooms.find((g) => g.id === id);
  const sorted = [...slots].sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  const active = sorted.filter((s) => isOwned(s, ownedBookings) && new Date(s.endAt) > now);
  const waiting = sorted.filter((s) => waitlistPosition(s, residentId) >= 0 && s.status === "booked" && new Date(s.endAt) > now);
  const past = sorted.filter((s) => ownedBookings[s.id] && ownedBookings[s.id] === s.bookingCode && ["completed", "missed"].includes(s.status));

  if (!active.length && !waiting.length && !past.length) {
    return <Empty Icon={Ticket} title="No reservations yet" text="Reserve a session and it appears here with its check-in PIN, a live countdown and a calendar reminder."
      action={<button className="btn primary" onClick={onBook}>Find a session</button>} />;
  }
  return (
    <>
      {active.length > 0 && (
        <section>
          <div className="card-head"><div><p className="eyebrow">Active</p><h2 className="h2">Upcoming and in progress</h2></div></div>
          <div className="res-grid">
            {active.map((s) => {
              const g = gname(s.bathroomId);
              const start = new Date(s.startAt).getTime();
              const started = start <= now;
              const deadline = new Date(s.checkInDeadline).getTime();
              const canCheckIn = s.status === "booked" && started && now <= deadline;
              return (
                <article key={s.id} className="card res-card">
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                    <span className="chip mine">{g?.name}</span>
                    <span className={`chip ${s.status === "checked_in" ? "free" : "ember"}`}>{s.status === "checked_in" ? "Checked in" : started ? "Check in now" : "Reserved"}</span>
                  </div>
                  <div><div className="big">{formatTime(s.startAt)}</div><p className="sub">to {formatTime(s.endAt)} · {g?.location}</p></div>
                  <p className="sub" style={{ margin: 0 }}><Hourglass size={13} className="inl" />
                    {s.status === "checked_in" ? `Session ends in ${formatCountdown(new Date(s.endAt) - now)}`
                      : !started ? `Starts in ${relativeTime(start - now)}`
                      : now <= deadline ? `Check-in closes in ${formatCountdown(deadline - now)}` : "Check-in window closed"}</p>
                  {s.status === "booked" && <div><Pin code={s.bookingCode} onCopy={onCopy} /></div>}
                  <div className="row">
                    {s.status === "booked" && <button className="btn primary sm" disabled={!canCheckIn || busy === s.id} onClick={() => onCheckIn(s)}>{canCheckIn ? "Check in now" : `Opens ${formatTime(s.startAt)}`}</button>}
                    <button className="btn sm" onClick={() => onCalendar(s, g)}><CalendarPlus size={15} /> Calendar</button>
                    {s.status === "booked" && !started && <button className="btn danger sm" disabled={busy === s.id} onClick={() => onCancel(s)}>Cancel</button>}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
      {waiting.length > 0 && (
        <section>
          <div className="card-head"><div><p className="eyebrow">Waitlist</p><h2 className="h2">You're in the queue</h2></div></div>
          <div className="res-grid">
            {waiting.map((s) => (
              <article key={s.id} className="card res-card">
                <div className="row" style={{ justifyContent: "space-between" }}><span className="chip mine">{gname(s.bathroomId)?.name}</span><span className="chip ember">Position #{waitlistPosition(s, residentId) + 1}</span></div>
                <div className="big">{formatTime(s.startAt)}</div>
                <p className="sub" style={{ margin: 0 }}>If the holder misses the {CHECK_IN_GRACE_MINUTES}-minute check-in you get a {WAITLIST_CHECK_IN_MINUTES}-minute offer automatically.</p>
              </article>
            ))}
          </div>
        </section>
      )}
      {past.length > 0 && (
        <section>
          <div className="card-head"><div><p className="eyebrow">Earlier today</p><h2 className="h2">History</h2></div></div>
          <div className="res-grid">
            {past.map((s) => (
              <article key={s.id} className="card res-card" style={{ opacity: .75 }}>
                <div className="row" style={{ justifyContent: "space-between" }}><span className="chip">{gname(s.bathroomId)?.name}</span><span className={`chip ${s.status === "missed" ? "danger" : "free"}`}>{s.status === "missed" ? "Missed" : "Completed"}</span></div>
                <div className="big">{formatTime(s.startAt)}</div>
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

export function Insights({ slots, bathrooms, selected, now, health, residentId, ownedBookings, personalActivity = [] }) {
  const g = bathrooms.find((x) => x.id === selected);
  const stats = bathroomStats(slots, selected, now);
  const hours = demandByHour(slots, selected);
  const smart = quietestSlot(slots, selected, now, 24 * 3600000);
  const nowHour = new Date(now).getHours();
  const rules = health?.rules;
  const personalActive = slots
    .filter((slot) => new Date(slot.endAt).getTime() > now && isOwned(slot, ownedBookings))
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  const personalWaiting = slots
    .filter((slot) => slot.status === "booked" && new Date(slot.endAt).getTime() > now && waitlistPosition(slot, residentId) >= 0)
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  const personalCompleted = slots.filter((slot) =>
    slot.status === "completed" &&
    (slot.bookingHistory || []).some((booking) => booking.studentId === residentId)
  ).length;
  const personalMissed = slots.filter((slot) =>
    slot.status === "missed" &&
    (slot.bookingHistory || []).some((booking) => booking.studentId === residentId)
  ).length;
  const usedToday = dailyBookingCount(slots, residentId, new Date(now));
  const remainingToday = Math.max(0, MAX_BOOKINGS_PER_DAY - usedToday);
  const nextPersonal = personalActive[0] || personalWaiting[0];
  const personalStatus = remainingToday === 0
    ? "Your daily booking allowance is complete."
    : remainingToday === 1
      ? "You have one session remaining today."
      : "You have two sessions available today.";
  const personalMessage = personalMissed > 0
    ? `${personalMissed} missed ${personalMissed === 1 ? "check-in" : "check-ins"}; check in within 3 minutes to protect your next reservation.`
    : nextPersonal
      ? `Your next ${personalWaiting.includes(nextPersonal) ? "waitlist offer" : "session"} is at ${formatTime(nextPersonal.startAt)}.`
      : "No reservations yet. A smart pick is ready when you are.";
  const todayKey = localDateKey(new Date(now));
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = localDateKey(yesterday);
  const yesterdayActivity = personalActivity.filter((entry) => entry.sessionDate === yesterdayKey);
  const todayActivity = personalActivity.filter((entry) => entry.sessionDate === todayKey);
  const allActivity = personalActivity.length ? personalActivity : todayActivity;
  const hourlyBookings = new Map();
  const sessionHourlyBookings = new Map();
  for (const entry of allActivity) {
    if (!entry.bookedAt) continue;
    const bookingHour = new Date(entry.bookedAt).getHours();
    hourlyBookings.set(bookingHour, (hourlyBookings.get(bookingHour) || 0) + 1);
    if (entry.slotStartAt) {
      const sessionHour = new Date(entry.slotStartAt).getHours();
      sessionHourlyBookings.set(sessionHour, (sessionHourlyBookings.get(sessionHour) || 0) + 1);
    }
  }
  const topHour = (map) => [...map.entries()].sort((a, b) =>
    b[1] - a[1] || Math.abs(a[0] - 12) - Math.abs(b[0] - 12)
  )[0];
  const preferredBooking = topHour(hourlyBookings);
  const preferredSession = topHour(sessionHourlyBookings);
  const formatHour = (hour) => {
    const date = new Date(now);
    date.setHours(hour, 0, 0, 0);
    return formatTime(date);
  };
  const yesterdayLabel = yesterday.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const previousDayCompleted = yesterdayActivity.filter((entry) =>
    slots.some((slot) =>
      slot.startAt === entry.slotStartAt &&
      slot.status === "completed"
    )
  ).length;
  const previousDayMissed = yesterdayActivity.filter((entry) =>
    slots.some((slot) =>
      slot.startAt === entry.slotStartAt &&
      slot.status === "missed"
    )
  ).length;
  const previousDayCount = yesterdayActivity.length;
  return (
    <>
      <section className="card personal-insights" aria-labelledby="personal-insights-title">
        <div className="card-head">
          <div>
            <p className="eyebrow"><UserRound size={12} className="inl" /> Personal insights</p>
            <h2 className="h2" id="personal-insights-title">Your hot-water plan</h2>
          </div>
          <span className="chip mine">Resident {residentId.slice(0, 6).toUpperCase()}</span>
        </div>
        <div className="personal-grid">
          <article className="personal-primary">
            <div className="personal-icon"><Sparkles size={18} /></div>
            <div>
              <small>Right now</small>
              <h3>{personalStatus}</h3>
              <p>{personalMessage}</p>
            </div>
          </article>
          <article className="personal-metric">
            <Clock3 size={16} />
            <div><small>Booked today</small><b>{usedToday}/{MAX_BOOKINGS_PER_DAY}</b></div>
          </article>
          <article className="personal-metric">
            <Ticket size={16} />
            <div><small>Upcoming</small><b>{personalActive.length}</b></div>
          </article>
          <article className="personal-metric">
            <Hourglass size={16} />
            <div><small>Waitlist</small><b>{personalWaiting.length}</b></div>
          </article>
          <article className="personal-metric">
            <Droplets size={16} />
            <div><small>Completed</small><b>{personalCompleted}</b></div>
          </article>
        </div>
        {smart && (
          <div className="personal-recommendation">
            <Target size={16} />
            <span><b>Best next choice:</b> {formatTime(smart.slot.startAt)} on {bathrooms.find((x) => x.id === smart.slot.bathroomId)?.name} — this is the quietest nearby option.</span>
          </div>
        )}
        <div className="personal-analysis-grid">
          <article className="personal-analysis-card">
            <div className="analysis-icon"><CalendarDays size={17} /></div>
            <div>
              <small>Previous day · {yesterdayLabel}</small>
              <h3>{previousDayCount ? `${previousDayCount} session${previousDayCount === 1 ? "" : "s"} booked` : "No sessions recorded"}</h3>
              <p>
                {previousDayCount
                  ? `${previousDayCompleted} completed · ${previousDayMissed} missed${previousDayMissed ? " · a check-in reminder can help next time" : " · steady booking history"}`
                  : "Yesterday’s activity is clear. Start a plan for today."}
              </p>
            </div>
          </article>
          <article className="personal-analysis-card">
            <div className="analysis-icon"><Clock3 size={17} /></div>
            <div>
              <small>Timing analysis</small>
              <h3>{preferredBooking ? `You usually book around ${formatHour(preferredBooking[0])}` : "Timing pattern building"}</h3>
              <p>
                {preferredSession
                  ? `Your preferred session time is ${formatHour(preferredSession[0])}, across ${preferredSession[1]} recorded ${preferredSession[1] === 1 ? "booking" : "bookings"}.`
                  : "Reserve a session to build a personal timing pattern."}
              </p>
            </div>
          </article>
        </div>
      </section>
      <div className="stats">
        {[
          ["Open sessions", stats.open, "still bookable today"],
          ["Utilisation", `${stats.utilisation}%`, "of today's sessions reserved"],
          ["Waitlisted", stats.waiting, "residents queueing"],
          ["No-show rate", `${stats.noShowRate}%`, "of started reservations"]
        ].map(([label, value, note]) => (
          <div className="card stat" key={label}><small>{label}</small><b>{value}</b><span>{note}</span></div>
        ))}
      </div>
      <section className="card">
        <div className="card-head">
          <div><p className="eyebrow">Demand by hour · {g.name}</p><h2 className="h2">When the queue builds up</h2>
            <p className="sub">Share of each hour's sessions that are already reserved. Shorter bars are easier to book.</p></div>
          {smart && <span className="chip mine"><Sparkles size={11} /> Quietest: {formatTime(smart.slot.startAt)}</span>}
        </div>
        <div className="bars" role="img" aria-label="Reserved share of sessions for each hour of the day">
          {hours.map((h) => (
            <div key={h.hour} className={`bar-col ${h.total === 0 ? "quiet" : ""} ${h.hour === nowHour ? "now" : ""}`}
              title={h.total ? `${h.hour}:00 — ${h.taken} of ${h.total} sessions reserved` : `${h.hour}:00 — quiet hours`}>
              <div className="well"><div className="fill" style={{ height: `${h.total ? (h.taken / h.total) * 100 : 0}%` }} /></div>
              <small className={h.hour % 3 === 0 ? "show" : ""}>{h.hour}</small>
            </div>
          ))}
        </div>
      </section>
      <div className="two">
        <section className="card">
          <div className="card-head"><div><p className="eyebrow">Compare</p><h2 className="h2">Bathroom utilisation</h2></div></div>
          <div style={{ display: "grid", gap: 16 }}>
            {bathrooms.map((x) => {
              const st = bathroomStats(slots, x.id, now);
              return (
                <div key={x.id} style={{ display: "grid", gap: 6 }}>
                  <div className="quota-row"><span>{x.name}</span><b style={{ fontSize: 15 }}>{st.utilisation}%</b></div>
                  <div className="meter"><i style={{ width: `${st.utilisation}%` }} /></div>
                </div>
              );
            })}
          </div>
        </section>
        <section className="card">
          <div className="card-head"><div><p className="eyebrow">Live from the API</p><h2 className="h2">Rules in force</h2></div></div>
          <dl className="kv">
            <dt>Reheat gap</dt><dd>{rules?.reheatGapMinutes ?? REHEAT_COOLDOWN_MINUTES_VALUE} min</dd>
            <dt>Check-in grace</dt><dd>{rules?.checkInGraceMinutes ?? CHECK_IN_GRACE_MINUTES} min</dd>
            <dt>Waitlist offer</dt><dd>{rules?.waitlistOfferMinutes ?? WAITLIST_CHECK_IN_MINUTES} min</dd>
            <dt>Daily limit</dt><dd>{rules?.maxBookingsPerDay ?? MAX_BOOKINGS_PER_DAY} sessions</dd>
          </dl>
        </section>
      </div>
    </>
  );
}

export function DemoLab({ health, online, busy, onSeed, onReset }) {
  const disabled = busy || (online && health?.demoTools === false);
  return (
    <>
      <div className="two">
        <section className="card">
          <p className="eyebrow">Hackathon toolkit</p>
          <h2 className="h2">Stage a busy hostel in one click</h2>
          <p className="sub">Seeds reservations and waitlist entries from other residents through the Lambda API, so every flow — reserve, waitlist, check-in, cancel — has something to show. Their PINs stay private.</p>
          <div className="lab-actions">
            <button className="btn primary" disabled={disabled} onClick={onSeed}><Users size={16} /> Simulate a busy evening</button>
            <button className="btn danger" disabled={disabled} onClick={onReset}><Trash2 size={16} /> Reset demo data</button>
          </div>
          {online && health?.demoTools === false && <p className="sub" style={{ color: "var(--warn)" }}>Demo tools are switched off on this deployment (DemoTools=false).</p>}
        </section>
        <section className="card">
          <p className="eyebrow">Backend</p>
          <h2 className="h2">{online ? "AWS SAM Lambda API" : "Browser demo mode"}</h2>
          <dl className="kv" style={{ marginTop: 14 }}>
            <dt>Status</dt><dd>{online === null ? "connecting" : online ? "connected" : "offline (local fallback)"}</dd>
            <dt>Service</dt><dd>{health?.service ?? "—"}</dd>
            <dt>Version</dt><dd>{health?.version ?? "—"}</dd>
            <dt>State store</dt><dd>{health?.persistence ?? "browser"}</dd>
            <dt>Demo tools</dt><dd>{health ? String(health.demoTools) : "local"}</dd>
          </dl>
        </section>
      </div>
      <section className="card">
        <p className="eyebrow">3-minute demo script</p>
        <h2 className="h2" style={{ marginBottom: 14 }}>Show every feature in order</h2>
        <ol className="steps">
          <li><span><b>Problem.</b> One hot-water bathroom, forty residents, a freezing queue. Show the live status ring and the day-at-a-glance timeline.</span></li>
          <li><span><b>Smart pick.</b> Hit “Simulate a busy evening”, then reserve the quietest slot — note the PIN and daily quota in the sidebar.</span></li>
          <li><span><b>Fairness.</b> Try a third booking (blocked), then join the waitlist on a reserved session.</span></li>
          <li><span><b>Check-in.</b> Open My reservations, enter the PIN when the session starts, add it to your calendar.</span></li>
          <li><span><b>AWS.</b> Show SAM running the Lambda locally, the <b>/api/health</b> response, and the one-command <b>sam deploy</b> with DynamoDB.</span></li>
        </ol>
      </section>
    </>
  );
}
