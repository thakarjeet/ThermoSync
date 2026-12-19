import { CalendarPlus, Hourglass, Ticket } from "lucide-react";
import { formatCountdown, formatTime, relativeTime } from "../../engine.js";
import { Pin } from "../../components/BookView.jsx";

export default function Reservations({
  reservations,
  loading,
  error,
  now,
  busy,
  onRefresh,
  onCancel,
  onCheckIn,
  onCalendar,
  onCopy,
  onBook
}) {
  const active = reservations.filter((slot) =>
    slot.mine && ["booked", "checked_in"].includes(slot.status) && new Date(slot.endAt) > now
  );
  const waiting = reservations.filter((slot) =>
    !slot.mine && slot.myWaitlistPosition && slot.status === "booked" && new Date(slot.endAt) > now
  );
  const past = reservations.filter((slot) =>
    slot.mine && ["completed", "missed"].includes(slot.status) && new Date(slot.endAt) <= now
  );

  if (loading && !reservations.length) {
    return <p className="sub" role="status">Loading your reservations…</p>;
  }
  if (error && !reservations.length) {
    return (
      <div className="empty">
        <h2>Reservations are unavailable</h2>
        <p className="sub">{error}</p>
        <button className="btn primary" onClick={onRefresh}>Retry</button>
      </div>
    );
  }
  if (!active.length && !waiting.length && !past.length) {
    return (
      <div className="empty">
        <div className="ico"><Ticket size={24} /></div>
        <h2>No reservations yet</h2>
        <p className="sub">Book a session and your PIN and check-in details will appear here.</p>
        <button className="btn primary" onClick={onBook}>Find a session</button>
      </div>
    );
  }

  return (
    <>
      {error && <p className="form-error" role="alert">{error}</p>}
      {active.length > 0 && (
        <section>
          <div className="card-head"><div><p className="eyebrow">Active</p><h2 className="h2">Upcoming and in progress</h2></div></div>
          <div className="res-grid">
            {active.map((slot) => {
              const start = new Date(slot.startAt).getTime();
              const deadline = new Date(slot.checkInDeadline).getTime();
              const started = start <= now;
              const canCheckIn = slot.status === "booked" && started && now <= deadline;
              return (
                <article key={slot.id} className="card res-card">
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                    <span className="chip mine">{slot.areaName} · {slot.bathroomLabel}</span>
                    <span className={`chip ${slot.status === "checked_in" ? "free" : "ember"}`}>
                      {slot.status === "checked_in" ? "Checked in" : started ? "Check in now" : "Reserved"}
                    </span>
                  </div>
                  <div><div className="big">{formatTime(slot.startAt)}</div><p className="sub">to {formatTime(slot.endAt)} · {slot.floorLabel}</p></div>
                  <p className="sub" style={{ margin: 0 }}><Hourglass size={13} className="inl" />
                    {slot.status === "checked_in" ? `Session ends in ${formatCountdown(new Date(slot.endAt) - now)}`
                      : !started ? `Starts in ${relativeTime(start - now)}`
                        : now <= deadline ? `Check-in closes in ${formatCountdown(deadline - now)}`
                          : "Check-in window closed"}</p>
                  {slot.status === "booked" && <div><Pin code={slot.bookingCode} onCopy={onCopy} /></div>}
                  <div className="row">
                    {slot.status === "booked" && <button className="btn primary sm" disabled={!canCheckIn || busy === slot.id} onClick={() => onCheckIn(slot)}>{canCheckIn ? "Check in now" : `Opens ${formatTime(slot.startAt)}`}</button>}
                    <button className="btn sm" onClick={() => onCalendar(slot)}><CalendarPlus size={15} /> Calendar</button>
                    {slot.status === "booked" && !started && <button className="btn danger sm" disabled={busy === slot.id} onClick={() => onCancel(slot)}>Cancel</button>}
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
            {waiting.map((slot) => (
              <article key={slot.id} className="card res-card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span className="chip mine">{slot.areaName} · {slot.bathroomLabel}</span>
                  <span className="chip ember">Position #{slot.myWaitlistPosition}</span>
                </div>
                <div className="big">{formatTime(slot.startAt)}</div>
                <p className="sub" style={{ margin: 0 }}>If the holder misses check-in, an offer is made automatically.</p>
              </article>
            ))}
          </div>
        </section>
      )}
      {past.length > 0 && (
        <section>
          <div className="card-head"><div><p className="eyebrow">Earlier today</p><h2 className="h2">History</h2></div></div>
          <div className="res-grid">
            {past.map((slot) => (
              <article key={slot.id} className="card res-card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span className="chip">{slot.areaName} · {slot.bathroomLabel}</span>
                  <span className={`chip ${slot.status === "missed" ? "danger" : "free"}`}>{slot.status === "missed" ? "Missed" : "Completed"}</span>
                </div>
                <div className="big">{formatTime(slot.startAt)}</div>
              </article>
            ))}
          </div>
        </section>
      )}
      {loading && <p className="sub" role="status">Refreshing reservations…</p>}
    </>
  );
}
