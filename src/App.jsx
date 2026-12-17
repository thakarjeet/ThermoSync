import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const STORAGE_KEY = "thermasync-slots-v1";
const CHECK_IN_GRACE_MINUTES = 3;
const GEYSERS = [
  { id: "wing-a", name: "North Wing", location: "Block A · Ground floor" },
  { id: "wing-b", name: "South Wing", location: "Block B · Ground floor" }
];

function makeInitialSlots() {
  const now = new Date();
  const firstStart = new Date(now);
  firstStart.setSeconds(0, 0);
  const roundedMinutes = Math.ceil((firstStart.getMinutes() + 6) / 15) * 15;
  firstStart.setMinutes(roundedMinutes);

  return GEYSERS.flatMap((geyser) =>
    Array.from({ length: 6 }, (_, index) => {
      const start = new Date(firstStart.getTime() + index * 15 * 60 * 1000);
      const end = new Date(start.getTime() + 10 * 60 * 1000);
      return {
        id: `${geyser.id}-${start.getTime()}`,
        geyserId: geyser.id,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        status: "available",
        bookingCode: null,
        bookedAt: null,
        checkInDeadline: null
      };
    })
  );
}

function loadSlots() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (
      Array.isArray(saved) &&
      saved.length > 0 &&
      saved.some((slot) => new Date(slot.endAt) > new Date())
    ) {
      return saved;
    }
  } catch (error) {
    console.warn("Could not read the saved demo schedule; starting a fresh one.", error);
  }
  return makeInitialSlots();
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
    throw new Error(
      payload.message ||
      `Local API returned HTTP ${response.status}. Check that SAM is running on port 3001.`
    );
  }
  if (!payload || !Array.isArray(payload.slots)) {
    throw new Error("Local API returned an invalid response. Check the SAM terminal.");
  }
  return payload;
}

function App() {
  const [slots, setSlots] = useState(loadSlots);
  const slotsRef = useRef(slots);
  const [selectedGeyser, setSelectedGeyser] = useState(GEYSERS[0].id);
  const [notice, setNotice] = useState(null);
  const [busySlot, setBusySlot] = useState(null);
  const [backendOnline, setBackendOnline] = useState(null);
  const [clock, setClock] = useState(Date.now());

  const saveSlots = useCallback((nextSlots) => {
    slotsRef.current = nextSlots;
    setSlots(nextSlots);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextSlots));
  }, []);

  const refreshExpiry = useCallback(async () => {
    try {
      const result = await postAction("expire", slotsRef.current);
      saveSlots(result.slots);
      setBackendOnline(true);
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

  const summary = useMemo(() => {
    const available = todaysSlots.filter(
      (slot) => slot.status === "available" && new Date(slot.startAt) > clock
    ).length;
    const booked = todaysSlots.filter((slot) => slot.status === "booked").length;
    return { available, booked };
  }, [clock, todaysSlots]);

  async function handleAction(action, slot) {
    setBusySlot(slot.id);
    setNotice(null);
    try {
      const result = await postAction(action, slots, slot.id, slot.bookingCode);
      saveSlots(result.slots);
      setBackendOnline(true);
      setNotice({ kind: "success", text: result.message });
    } catch (error) {
      setNotice({ kind: "error", text: error.message });
      if (error.message.includes("Failed to fetch")) setBackendOnline(false);
    } finally {
      setBusySlot(null);
    }
  }

  const currentGeyser = GEYSERS.find((geyser) => geyser.id === selectedGeyser);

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
            <span>10-minute sessions <i /> 5-minute reheating gap</span>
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
            <h3>Available sessions</h3>
            <p>{summary.available} open <span>·</span> {summary.booked} reserved</p>
          </div>
          <div className="legend"><span /> Available <span className="legend-booked" /> Reserved</div>
        </div>

        {notice && (
          <div className={`notice ${notice.kind}`} role="status">
            <span aria-hidden="true">{notice.kind === "success" ? "✓" : "!"}</span>
            {notice.text}
            <button aria-label="Dismiss message" onClick={() => setNotice(null)}>×</button>
          </div>
        )}

        <div className="slot-list">
          {todaysSlots.map((slot) => {
            const start = new Date(slot.startAt);
            const end = new Date(slot.endAt);
            const isPast = end <= new Date(clock);
            const isAvailable = slot.status === "available" && start > new Date(clock);
            const isMine = slot.bookingCode && slot.status === "booked";
            return (
              <article className={`slot-card ${!isAvailable ? "not-available" : ""}`} key={slot.id}>
                <div className="slot-time">
                  <strong>{formatTime(slot.startAt)}</strong>
                  <span>{formatTime(slot.endAt)} <i /> 10 min</span>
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
                  {isMine && <span className="booking-code">Your code: <b>{slot.bookingCode}</b></span>}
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
                  ) : isMine ? (
                    <button
                      className="checkin-button"
                      disabled={busySlot === slot.id}
                      onClick={() => handleAction("check-in", slot)}
                    >
                      {busySlot === slot.id ? "Checking in…" : "Check in"}
                    </button>
                  ) : (
                    <span className="unavailable-label">
                      {slot.status === "checked_in" ? "In use" : "Not available"}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>

        <div className="booking-note">
          <span className="note-icon" aria-hidden="true">i</span>
          <p><strong>Good to know</strong> Check in within 3 minutes of your slot start or it may be released for someone else. Please leave a 5-minute reheating gap between sessions.</p>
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
