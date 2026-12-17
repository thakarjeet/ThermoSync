import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  generateDailySlots,
  getUpcomingWindow,
  REHEAT_COOLDOWN_MINUTES,
  SLOT_DURATION_MINUTES,
  UPCOMING_WINDOW_SIZE
} from "./schedule.js";

const STORAGE_KEY = "thermasync-slots-v1";
const OWNED_BOOKINGS_KEY = "thermasync-my-bookings-v1";
const CHECK_IN_GRACE_MINUTES = 3;
const GEYSERS = [
  { id: "wing-a", name: "North Wing", location: "Block A · Ground floor" },
  { id: "wing-b", name: "South Wing", location: "Block B · Ground floor" }
];

function loadSlots() {
  let savedSlots = [];
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(saved)) savedSlots = saved;
  } catch (error) {
    console.warn("Could not read the saved demo schedule; generating today's schedule.", error);
  }
  return generateDailySlots(new Date(), GEYSERS, savedSlots);
}

function loadOwnedBookings() {
  try {
    const saved = JSON.parse(localStorage.getItem(OWNED_BOOKINGS_KEY));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
  } catch (error) {
    console.warn("Could not read this browser's saved bookings.", error);
  }
  return {};
}

function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric"
  }).format(value);
}

async function postAction(action, slots, slotId, bookingCode) {
  let response;
  try {
    response = await fetch(`/api/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slots, slotId, bookingCode })
    });
  } catch (error) {
    throw new Error(`Local API connection failed: ${error.message}`);
  }
  const responseText = await response.text();
  let payload = {};
  try {
    payload = responseText ? JSON.parse(responseText) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const error = new Error(
      payload.message ||
      `Local API returned HTTP ${response.status}. Check that SAM is running on port 3001.`
    );
    error.status = response.status;
    throw error;
  }
  if (!payload || !Array.isArray(payload.slots)) {
    throw new Error("Local API returned an invalid response. Check the SAM terminal.");
  }
  return payload;
}

function App() {
  const [slots, setSlots] = useState(loadSlots);
  const slotsRef = useRef(slots);
  const [ownedBookings, setOwnedBookings] = useState(loadOwnedBookings);
  const [selectedGeyser, setSelectedGeyser] = useState(GEYSERS[0].id);
  const [slotFilter, setSlotFilter] = useState("all");
  const [notice, setNotice] = useState(null);
  const [busySlot, setBusySlot] = useState(null);
  const [backendOnline, setBackendOnline] = useState(null);
  const [clock, setClock] = useState(Date.now());
  const [lastUpdated, setLastUpdated] = useState(null);

  const saveSlots = useCallback((nextSlots) => {
    slotsRef.current = nextSlots;
    setSlots(nextSlots);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextSlots));
  }, []);

  const refreshExpiry = useCallback(async () => {
    try {
      const schedule = generateDailySlots(new Date(), GEYSERS, slotsRef.current);
      saveSlots(schedule);
      const result = await postAction("expire", schedule);
      saveSlots(result.slots);
      setBackendOnline(true);
      setLastUpdated(new Date());
    } catch (error) {
      setBackendOnline(false);
      setNotice({
        kind: "error",
        text: `Local AWS SAM API is not responding. Start it in a second terminal. (${error.message})`
      });
    }
  }, [saveSlots]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slots));
  }, [slots]);

  useEffect(() => {
    refreshExpiry();
    const timer = window.setInterval(() => {
      setClock(Date.now());
      refreshExpiry();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [refreshExpiry]);

  const todaysSlots = useMemo(
    () =>
      slots
        .filter((slot) => slot.geyserId === selectedGeyser)
        .sort((a, b) => new Date(a.startAt) - new Date(b.startAt)),
    [selectedGeyser, slots]
  );

  const upcomingSlots = useMemo(
    () => todaysSlots.filter((slot) => new Date(slot.endAt).getTime() > clock),
    [clock, todaysSlots]
  );

  const upcomingWindow = useMemo(
    () => getUpcomingWindow(todaysSlots, clock),
    [clock, todaysSlots]
  );

  const summary = useMemo(() => {
    const available = upcomingWindow.filter(
      (slot) => slot.status === "available" && new Date(slot.startAt) > clock
    ).length;
    const booked = upcomingWindow.filter(
      (slot) => slot.status === "booked" || slot.status === "checked_in"
    ).length;
    const mine = upcomingWindow.filter(
      (slot) =>
        ownedBookings[slot.id] &&
        ownedBookings[slot.id] === slot.bookingCode &&
        (slot.status === "booked" || slot.status === "checked_in")
    ).length;
    return { available, booked, mine };
  }, [clock, ownedBookings, upcomingWindow]);

  const filteredSlots = useMemo(() => {
    if (slotFilter === "available") {
      return upcomingWindow.filter(
        (slot) =>
          slot.status === "available" &&
          new Date(slot.startAt).getTime() > clock
      );
    }
    if (slotFilter === "mine") {
      return upcomingWindow.filter(
        (slot) =>
          ownedBookings[slot.id] &&
          ownedBookings[slot.id] === slot.bookingCode &&
          (slot.status === "booked" || slot.status === "checked_in")
      );
    }
    return upcomingWindow;
  }, [clock, ownedBookings, slotFilter, upcomingWindow]);

  async function handleAction(action, slot) {
    setBusySlot(slot.id);
    setNotice(null);
    try {
      const result = await postAction(action, slots, slot.id, slot.bookingCode);
      saveSlots(result.slots);
      setBackendOnline(true);
      setLastUpdated(new Date());
      if (action === "book") {
        const bookedSlot = result.slots.find((item) => item.id === slot.id);
        if (bookedSlot?.bookingCode) {
          setOwnedBookings((current) => {
            const next = { ...current, [slot.id]: bookedSlot.bookingCode };
            localStorage.setItem(OWNED_BOOKINGS_KEY, JSON.stringify(next));
            return next;
          });
        }
        setSlotFilter("mine");
      } else if (action === "cancel") {
        setOwnedBookings((current) => {
          const next = { ...current };
          delete next[slot.id];
          localStorage.setItem(OWNED_BOOKINGS_KEY, JSON.stringify(next));
          return next;
        });
        setSlotFilter("all");
      }
      setNotice({ kind: "success", text: result.message });
    } catch (error) {
      if (error.status === 409) {
        await refreshExpiry();
      }
      setNotice({ kind: "error", text: error.message });
      if (error.message.includes("Failed to fetch")) setBackendOnline(false);
    } finally {
      setBusySlot(null);
    }
  }

  const currentGeyser = GEYSERS.find((geyser) => geyser.id === selectedGeyser);
  const quietHours = new Date(clock).getHours() >= 1 && new Date(clock).getHours() < 5;

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="ThermaSync home">
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>therma<span className="brand-highlight">sync</span></span>
        </a>
        <div className={`service-status ${backendOnline === false ? "offline" : ""}`}>
          <span className="status-dot" />
          {backendOnline === null
            ? "Connecting to local API"
            : backendOnline
              ? "Local API connected"
              : "Local API offline"}
          <button
            className="refresh-button"
            type="button"
            onClick={refreshExpiry}
            aria-label="Refresh session status"
            title="Refresh session status"
            disabled={backendOnline === null}
          >
            ↻
          </button>
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow"><span className="eyebrow-line" /> HOSTEL HOT-WATER SCHEDULING</p>
          <h1>Hot water,<br /><span>without the queue.</span></h1>
          <p className="hero-description">
            Pick a time, show up, and let everyone get on with their morning.
          </p>
          <div className="hero-footnote">
            <span className="temperature-icon" aria-hidden="true">°</span>
            <span>{SLOT_DURATION_MINUTES}-minute sessions <i /> {REHEAT_COOLDOWN_MINUTES}-minute cooldown</span>
          </div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="sun-glow" />
          <div className="steam steam-one" />
          <div className="steam steam-two" />
          <div className="steam steam-three" />
          <div className="geyser-illustration">
            <div className="geyser-top"><span /></div>
            <div className="geyser-body">
              <div className="geyser-brand">TS</div>
              <div className="geyser-display"><span /></div>
              <div className="geyser-light" />
            </div>
            <div className="geyser-pipe" />
          </div>
          <div className="art-caption">A warmer start<br />to the day.</div>
        </div>
      </section>

      <section className="booking-section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">YOUR RESIDENCE</p>
            <h2>Choose your geyser</h2>
          </div>
          <div className="date-label"><span aria-hidden="true">◷</span> {formatDate(new Date())}</div>
        </div>

        <div className="geyser-tabs" role="tablist" aria-label="Choose a geyser">
          {GEYSERS.map((geyser) => (
            <button
              className={`geyser-tab ${selectedGeyser === geyser.id ? "active" : ""}`}
              key={geyser.id}
              onClick={() => setSelectedGeyser(geyser.id)}
              role="tab"
              aria-selected={selectedGeyser === geyser.id}
            >
              <span className="tab-icon" aria-hidden="true">⌂</span>
              <span className="tab-copy">
                <strong>{geyser.name}</strong>
                <small>{geyser.location}</small>
              </span>
              <span className="tab-arrow" aria-hidden="true">↗</span>
            </button>
          ))}
        </div>

        <div className="slots-heading">
          <div>
            <h3>Next sessions</h3>
            <p>{summary.available} open <span>·</span> {summary.booked} reserved</p>
          </div>
          <div className="sync-label">
            <span className="sync-dot" />
            {lastUpdated
              ? `Updated ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(lastUpdated)}`
              : "Checking schedule"}
          </div>
        </div>

        {quietHours && (
          <div className="quiet-hours-notice" role="status">
            <span className="quiet-moon" aria-hidden="true">☾</span>
            <span><strong>Quiet hours are active.</strong> Geyser sessions pause from 1:00 AM to 5:00 AM; bookings reopen at 5:00 AM.</span>
          </div>
        )}

        <div className="slot-filters" role="tablist" aria-label="Filter sessions">
          {[
            { id: "all", label: "Next sessions", count: upcomingWindow.length },
            { id: "available", label: "Available", count: summary.available },
            { id: "mine", label: "My reservations", count: summary.mine }
          ].map((filter) => (
            <button
              className={`filter-chip ${slotFilter === filter.id ? "active" : ""}`}
              key={filter.id}
              onClick={() => setSlotFilter(filter.id)}
              role="tab"
              aria-selected={slotFilter === filter.id}
            >
              {filter.label}<span>{filter.count}</span>
            </button>
          ))}
        </div>

        {upcomingSlots.length > UPCOMING_WINDOW_SIZE && (
          <p className="window-caption">
            Showing the next {UPCOMING_WINDOW_SIZE} of {upcomingSlots.length} upcoming sessions. The 11th enters when the first session ends.
          </p>
        )}

        {notice && (
          <div className={`notice ${notice.kind}`} role="status">
            <span aria-hidden="true">{notice.kind === "success" ? "✓" : "!"}</span>
            {notice.text}
            <button aria-label="Dismiss message" onClick={() => setNotice(null)}>×</button>
          </div>
        )}

        <div className="slot-list">
          {filteredSlots.map((slot) => {
            const start = new Date(slot.startAt);
            const end = new Date(slot.endAt);
            const isPast = end <= new Date(clock);
            const isAvailable = slot.status === "available" && start > new Date(clock);
            const isMine =
              ownedBookings[slot.id] === slot.bookingCode &&
              (slot.status === "booked" || slot.status === "checked_in");
            const deadline = slot.checkInDeadline ? new Date(slot.checkInDeadline) : null;
            const canCheckIn =
              slot.status === "booked" &&
              isMine &&
              start.getTime() <= clock &&
              deadline &&
              clock <= deadline.getTime();
            return (
              <article className={`slot-card ${!isAvailable ? "not-available" : ""}`} key={slot.id}>
                <div className="slot-time">
                  <strong>{formatTime(slot.startAt)}</strong>
                  <span>{formatTime(slot.endAt)} <i /> {SLOT_DURATION_MINUTES} min</span>
                </div>
                <div className="slot-info">
                  <span className={`slot-state ${isAvailable ? "open" : slot.status}`}>
                    <span className="state-dot" />
                    {isAvailable ? "Available" :
                      slot.status === "booked" ? "Reserved" :
                        slot.status === "checked_in" ? "Checked in" :
                          slot.status === "missed" ? "Missed" :
                            slot.status === "completed" ? "Session ended" :
                            isPast ? "Session ended" : "Unavailable"}
                  </span>
                  {isMine && slot.status === "booked" && (
                    <span className="booking-code">Check-in code <b>{slot.bookingCode}</b></span>
                  )}
                </div>
                <div className="slot-action">
                  {isAvailable ? (
                    <button
                      className="book-button"
                      disabled={busySlot === slot.id || backendOnline === false}
                      onClick={() => handleAction("book", slot)}
                    >
                      {busySlot === slot.id ? "Booking…" : "Reserve slot"} <span aria-hidden="true">→</span>
                    </button>
                  ) : isMine && slot.status === "booked" ? (
                    <div className="reservation-actions">
                      <button
                        className="checkin-button"
                        disabled={!canCheckIn || busySlot === slot.id}
                        onClick={() => handleAction("check-in", slot)}
                        title={!canCheckIn ? `Check-in opens at ${formatTime(slot.startAt)}` : "Check in to your session"}
                      >
                        {busySlot === slot.id
                          ? "Checking in…"
                          : canCheckIn
                            ? "Check in"
                            : `Check-in at ${formatTime(slot.startAt)}`}
                      </button>
                      {start.getTime() > clock && (
                        <button
                          className="cancel-button"
                          disabled={busySlot === slot.id}
                          onClick={() => handleAction("cancel", slot)}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  ) : isMine && slot.status === "checked_in" ? (
                    <span className="checked-in-label">You're checked in</span>
                  ) : (
                    <span className="unavailable-label">
                      {slot.status === "checked_in" ? "In use" : "Not available"}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
          {filteredSlots.length === 0 && (
            <div className="empty-state">
              <span className="empty-icon" aria-hidden="true">
                {slotFilter === "mine" ? "⌁" : "◷"}
              </span>
              <strong>
                {slotFilter === "mine"
                  ? "No reservations yet"
                  : slotFilter === "available"
                    ? "No open sessions in this window"
                    : "No sessions scheduled"}
              </strong>
              <span>
                {slotFilter === "mine"
                  ? "Reserve a session and it will appear here."
                  : "Try another geyser or check back in a moment."}
              </span>
              {slotFilter === "mine" && (
                <button className="text-button" onClick={() => setSlotFilter("available")}>
                  Find an available session <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="booking-note">
          <span className="note-icon" aria-hidden="true">i</span>
          <p><strong>Good to know</strong> Check in within 3 minutes of your slot start or it may be released for someone else. Please allow a {REHEAT_COOLDOWN_MINUTES}-minute cooldown between sessions.</p>
        </div>
        <p className="location-caption"><span aria-hidden="true">⌖</span> {currentGeyser.location} <i /> Schedule refreshes automatically</p>
      </section>

      <footer className="footer">
        <a className="brand footer-brand" href="/">
          <span className="brand-mark" aria-hidden="true"><span /><span /><span /></span>
          <span>therma<span className="brand-highlight">sync</span></span>
        </a>
        <p>Made for warmer mornings. <span>·</span> Winter Hacks 2026</p>
        <span className="local-badge"><span /> LOCAL DEMO</span>
      </footer>
    </main>
  );
}

export default App;
