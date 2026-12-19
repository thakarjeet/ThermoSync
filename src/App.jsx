import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clock, Menu, RefreshCw, CalendarClock } from "lucide-react";
import { generateDailySlots, getCleaningBreaks, getUpcomingWindow, UPCOMING_WINDOW_SIZE } from "./schedule.js";
import {
  GEYSERS, MAX_BOOKINGS_PER_DAY, OWNED_BOOKINGS_KEY, STORAGE_KEY, applyLocalAction, dailyBookingCount,
  PERSONAL_ACTIVITY_KEY, downloadCalendarEvent, fetchHealth, formatDate, formatTime, geyserState, isOwned, loadOwnedBookings,
  loadPersonalActivity, loadResidentId, loadSlots, mergePersonalActivity, nextAvailable, postAction, quietestSlot, waitlistPosition
} from "./engine.js";
import Sidebar from "./components/Sidebar.jsx";
import { LiveCard, Rules, SlotRow, Timeline } from "./components/BookView.jsx";
import { DemoLab, Insights, Reservations } from "./components/Views.jsx";
import { CheckInDialog, Toasts } from "./components/Dialogs.jsx";
import { Moon } from "lucide-react";

const VIEWS = ["book", "reservations", "insights", "lab"];

function safeGet(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

export default function App() {
  const [slots, setSlots] = useState(loadSlots);
  const slotsRef = useRef(slots);
  const [residentId] = useState(loadResidentId);
  const [ownedBookings, setOwnedBookings] = useState(loadOwnedBookings);
  const [personalActivity, setPersonalActivity] = useState(loadPersonalActivity);
  const [selectedGeyser, setSelectedGeyser] = useState(GEYSERS[0].id);
  const [slotFilter, setSlotFilter] = useState("all");
  const [view, setView] = useState(() => {
    const hash = window.location.hash.slice(1);
    return VIEWS.includes(hash) ? hash : "book";
  });
  const [collapsed, setCollapsed] = useState(() => safeGet("thermosync-sidebar", "") === "collapsed");
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useState(() => safeGet("thermosync-theme", "dark"));
  const [toasts, setToasts] = useState([]);
  const [busySlot, setBusySlot] = useState(null);
  const [checkIn, setCheckIn] = useState(null);
  const [checkInPin, setCheckInPin] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [backendOnline, setBackendOnline] = useState(null);
  const [health, setHealth] = useState(null);
  const [clock, setClock] = useState(Date.now());

  /* ---------- plumbing ---------- */
  const pushToast = useCallback((kind, text) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((list) => [...list.slice(-2), { id, kind, text }]);
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === "error" ? 7000 : 4500);
  }, []);
  const dismissToast = useCallback((id) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  const saveSlots = useCallback((next) => {
    slotsRef.current = next;
    setSlots(next);
    safeSet(STORAGE_KEY, JSON.stringify(next));
    setPersonalActivity((current) => {
      const nextActivity = mergePersonalActivity(current, next, residentId);
      safeSet(PERSONAL_ACTIVITY_KEY, JSON.stringify(nextActivity));
      return nextActivity;
    });
  }, [residentId]);

  const refreshExpiry = useCallback(async () => {
    const schedule = generateDailySlots(new Date(), GEYSERS, slotsRef.current);
    try {
      const result = await postAction("expire", schedule, null, null, residentId);
      saveSlots(result.slots);
      setBackendOnline(true);
      fetchHealth().then(setHealth).catch(() => {});
    } catch {
      saveSlots(applyLocalAction("expire", schedule, null, null, residentId).slots);
      setBackendOnline(false);
      setHealth(null);
    }
  }, [residentId, saveSlots]);

  useEffect(() => {
    refreshExpiry();
    const tick = window.setInterval(() => setClock(Date.now()), 1000);
    const sync = window.setInterval(refreshExpiry, 15000);
    return () => { window.clearInterval(tick); window.clearInterval(sync); };
  }, [refreshExpiry]);

  useEffect(() => { document.documentElement.dataset.theme = theme; safeSet("thermosync-theme", theme); }, [theme]);
  useEffect(() => { safeSet("thermosync-sidebar", collapsed ? "collapsed" : "open"); }, [collapsed]);
  useEffect(() => { window.history.replaceState(null, "", `#${view}`); window.scrollTo({ top: 0 }); }, [view]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      setDrawer(false);
      setCheckIn(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- actions ---------- */
  async function handleAction(action, slot, code = slot.bookingCode) {
    setBusySlot(slot.id ?? action);
    try {
      let result;
      const run = () => applyLocalAction(action, slots, slot.id, code, residentId);
      if (backendOnline === false) {
        result = run();
      } else {
        try {
          result = await postAction(action, slots, slot.id, code, residentId);
          setBackendOnline(true);
        } catch (apiError) {
          if (apiError.status && apiError.status < 500) throw apiError;
          setBackendOnline(false);
          result = run();
        }
      }
      saveSlots(result.slots);
      const rememberCode = (code2) => setOwnedBookings((cur) => {
        const next = { ...cur, [slot.id]: code2 };
        safeSet(OWNED_BOOKINGS_KEY, JSON.stringify(next));
        return next;
      });
      if (action === "book" || action === "waitlist") {
        const updated = result.slots.find((s) => s.id === slot.id);
        const own = updated?.waitlist?.find((w) => w.studentId === residentId);
        const bookingCode = action === "book" ? updated?.bookingCode : own?.bookingCode;
        if (bookingCode) rememberCode(bookingCode);
        if (action === "book") setSlotFilter("mine");
      } else if (action === "cancel") {
        setOwnedBookings((cur) => {
          const next = { ...cur };
          delete next[slot.id];
          safeSet(OWNED_BOOKINGS_KEY, JSON.stringify(next));
          return next;
        });
        setSlotFilter("all");
      } else if (action === "reset") {
        setOwnedBookings({});
        safeSet(OWNED_BOOKINGS_KEY, "{}");
        setSlotFilter("all");
      }
      pushToast("success", result.message);
      return true;
    } catch (error) {
      if (error.status === 409) await refreshExpiry();
      if (action === "check-in") setDialogError(error.message);
      else pushToast("error", error.message);
      return false;
    } finally {
      setBusySlot(null);
    }
  }

  async function submitCheckIn(event) {
    event.preventDefault();
    const slot = slots.find((s) => s.id === checkIn);
    if (!slot) return setCheckIn(null);
    if (await handleAction("check-in", slot, checkInPin.trim().toUpperCase())) {
      setCheckIn(null);
      setCheckInPin("");
    }
  }

  const openCheckIn = (slot) => { setCheckIn(slot.id); setCheckInPin(""); setDialogError(""); };
  const copyPin = (code) => {
    navigator.clipboard?.writeText(code).then(() => pushToast("success", "PIN copied to clipboard."), () => pushToast("error", "Couldn't copy — select the PIN manually."));
  };
  const goView = (next) => setView(next);

  /* ---------- derived state ---------- */
  const geyser = GEYSERS.find((g) => g.id === selectedGeyser);
  const states = useMemo(() => Object.fromEntries(GEYSERS.map((g) => [g.id, geyserState(slots, g.id, clock)])), [slots, clock]);
  const ctx = useMemo(() => ({ now: clock, residentId, ownedBookings }), [clock, residentId, ownedBookings]);
  const todaysSlots = useMemo(
    () => slots.filter((s) => s.geyserId === selectedGeyser).sort((a, b) => new Date(a.startAt) - new Date(b.startAt)),
    [slots, selectedGeyser]
  );
  const upcomingWindow = useMemo(() => getUpcomingWindow(todaysSlots, clock), [todaysSlots, clock]);
  const used = useMemo(() => dailyBookingCount(slots, residentId, new Date(clock)), [slots, residentId, clock]);
  const limitReached = used >= MAX_BOOKINGS_PER_DAY;
  const reservationCount = useMemo(
    () => slots.filter((s) => new Date(s.endAt) > clock && (isOwned(s, ownedBookings) || (s.status === "booked" && waitlistPosition(s, residentId) >= 0))).length,
    [slots, clock, ownedBookings, residentId]
  );
  const mineOf = useCallback((s) => isOwned(s, ownedBookings) || waitlistPosition(s, residentId) >= 0, [ownedBookings, residentId]);
  const mineSlots = useMemo(() => todaysSlots.filter((s) => new Date(s.endAt) > clock && mineOf(s)), [todaysSlots, clock, mineOf]);
  const counts = useMemo(() => {
    return {
      all: upcomingWindow.length,
      available: upcomingWindow.filter((s) => s.status === "available" && new Date(s.startAt) > clock).length,
      mine: mineSlots.length,
      reserved: upcomingWindow.filter((s) => s.status === "booked" || s.status === "checked_in").length
    };
  }, [upcomingWindow, mineSlots, clock]);
  const filtered = slotFilter === "available"
    ? upcomingWindow.filter((s) => s.status === "available" && new Date(s.startAt) > clock)
    : slotFilter === "mine" ? mineSlots : upcomingWindow;
  const smart = quietestSlot(slots, selectedGeyser, clock);
  const nextOpen = nextAvailable(slots, selectedGeyser, clock, smart?.slot.id);
  const quietHours = new Date(clock).getHours() >= 1 && new Date(clock).getHours() < 5;
  const hour = new Date(clock).getHours();
  const greeting = hour >= 5 && hour < 12
    ? "Good morning"
    : hour >= 12 && hour < 17
      ? "Good afternoon"
      : "Good evening";
  const cleaningBreaks = useMemo(
    () => getCleaningBreaks(todaysSlots, selectedGeyser),
    [todaysSlots, selectedGeyser]
  );
  const cleaningNotice = useMemo(() => {
    const active = cleaningBreaks.find((breakItem) =>
      clock >= new Date(breakItem.startAt).getTime() &&
      clock < new Date(breakItem.endAt).getTime()
    );
    const upcoming = cleaningBreaks.find((breakItem) =>
      clock < new Date(breakItem.startAt).getTime()
    );
    const breakItem = active || upcoming;
    if (!breakItem) return null;
    const nextSession = todaysSlots
      .filter((slot) =>
        slot.status === "available" &&
        new Date(slot.startAt).getTime() >= new Date(breakItem.endAt).getTime()
      )
      .sort((a, b) => new Date(a.startAt) - new Date(b.startAt))[0];
    return { breakItem, active: Boolean(active), nextSession };
  }, [cleaningBreaks, clock, todaysSlots]);

  const titles = {
    book: [greeting, `Book a session · ${formatDate(new Date(clock))} · ${geyser.name}`],
    reservations: ["My reservations", `${reservationCount} active or queued`],
    insights: ["Insights", `Demand and utilisation · ${geyser.name}`],
    lab: ["Demo lab", "Tools for presenting ThermoSync"]
  };
  const rowProps = {
    ctx, geyser, busy: busySlot, limitReached,
    onBook: (s) => handleAction("book", s), onWaitlist: (s) => handleAction("waitlist", s),
    onCancel: (s) => handleAction("cancel", s), onCheckIn: openCheckIn,
    onCalendar: downloadCalendarEvent, onCopy: copyPin
  };

  return (
    <div className={`app ${collapsed ? "collapsed" : ""}`}>
      <div className="snowfall" aria-hidden="true" />
      <Sidebar
        collapsed={collapsed} open={drawer} onToggleCollapse={() => setCollapsed((c) => !c)} onClose={() => setDrawer(false)}
        view={view} onView={goView} geysers={GEYSERS} selected={selectedGeyser}
        onSelect={(id) => { setSelectedGeyser(id); setDrawer(false); }} states={states}
        reservationCount={reservationCount} used={used} max={MAX_BOOKINGS_PER_DAY}
        online={backendOnline} health={health} theme={theme}
        onTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} residentId={residentId}
      />
      <div className={`scrim ${drawer ? "show" : ""}`} onClick={() => setDrawer(false)} aria-hidden="true" />

      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Open menu" aria-controls="sidebar" aria-expanded={drawer}><Menu size={20} /></button>
          <div><h1>{titles[view][0]}</h1><p>{titles[view][1]}</p></div>
          <div className="top-spacer" />
          <span className="pill hide-sm"><Clock size={14} /><b className="mono">{formatTime(clock)}</b></span>
          <button className="icon-btn" onClick={refreshExpiry} aria-label="Refresh schedule" title="Refresh schedule"><RefreshCw size={18} /></button>
        </header>

        <main className="page" key={view}>
          {view === "book" && (
            <>
              {quietHours && (
                <div className="notice-quiet" role="status"><Moon size={18} /><span><b>Quiet hours are active.</b> Sessions pause from 1:00 AM to 5:00 AM and reopen at 5:00 AM.</span></div>
              )}
              {cleaningNotice && (
                <div className={`notice-cleaning ${cleaningNotice.active ? "active" : ""}`} role="status">
                  <Clock size={18} />
                  <span>
                    <b>Cleaning Break !</b>{" "}
                    {formatTime(cleaningNotice.breakItem.startAt)} – {formatTime(cleaningNotice.breakItem.endAt)}.
                    {" "}{cleaningNotice.active ? "Washroom cleaning is in progress." : "Washroom cleaning is scheduled."}
                    {" "}Next available session: <b>{cleaningNotice.nextSession ? formatTime(cleaningNotice.nextSession.startAt) : "No more sessions today"}</b>.
                  </span>
                </div>
              )}
              <LiveCard geyser={geyser} state={states[selectedGeyser]} now={clock} smart={smart} nextOpen={nextOpen}
                onBook={rowProps.onBook} busy={busySlot} limitReached={limitReached} used={used} />
              <Timeline slots={todaysSlots} now={clock} ctx={ctx} />
              <section aria-label="Upcoming sessions">
                <div className="card-head">
                  <div>
                    <p className="eyebrow"><CalendarClock size={12} className="inl" /> Next {Math.min(UPCOMING_WINDOW_SIZE, upcomingWindow.length)} sessions</p>
                    <h2 className="h2">{counts.available} open · {counts.reserved} reserved · {counts.mine} yours</h2>
                  </div>
                  <div className="seg" role="tablist" aria-label="Session filter">
                    {[["all", "Next sessions", counts.all], ["available", "Available", counts.available], ["mine", "Mine", counts.mine]].map(([id, label, n]) => (
                      <button key={id} role="tab" aria-selected={slotFilter === id} className={slotFilter === id ? "active" : ""} onClick={() => setSlotFilter(id)}>{label}<b>{n}</b></button>
                    ))}
                  </div>
                </div>
                <div className="slot-list">
                  {filtered.map((slot) => <SlotRow key={slot.id} slot={slot} {...rowProps} />)}
                  {filtered.length === 0 && (
                    <div className="empty">
                      <h3>{slotFilter === "mine" ? "Nothing reserved yet" : slotFilter === "available" ? "No open sessions in this window" : "No sessions left today"}</h3>
                      <p className="sub">{slotFilter === "mine" ? "Reserve a session and it lands here with your PIN." : "Try the other geyser or check back as sessions end."}</p>
                      {slotFilter !== "all" && <button className="btn" onClick={() => setSlotFilter(slotFilter === "mine" ? "available" : "all")}>{slotFilter === "mine" ? "Show available sessions" : "Show all sessions"}</button>}
                    </div>
                  )}
                </div>
              </section>
              <Rules />
            </>
          )}
          {view === "reservations" && (
            <Reservations slots={slots} ownedBookings={ownedBookings} residentId={residentId} now={clock} geysers={GEYSERS}
              busy={busySlot} onCancel={rowProps.onCancel} onCheckIn={openCheckIn} onCalendar={downloadCalendarEvent}
              onCopy={copyPin} onBook={() => goView("book")} />
          )}
          {view === "insights" && <Insights slots={slots} geysers={GEYSERS} selected={selectedGeyser} now={clock} health={health}
            residentId={residentId} ownedBookings={ownedBookings} personalActivity={personalActivity} />}
          {view === "lab" && (
            <DemoLab health={health} online={backendOnline} busy={busySlot === "seed" || busySlot === "reset"}
              onSeed={() => handleAction("seed", { id: null, bookingCode: null })}
              onReset={() => handleAction("reset", { id: null, bookingCode: null })} />
          )}
        </main>
      </div>

      {checkIn && slots.find((s) => s.id === checkIn) && (
        <CheckInDialog slot={slots.find((s) => s.id === checkIn)} geyser={GEYSERS.find((g) => g.id === slots.find((s) => s.id === checkIn).geyserId)}
          pin={checkInPin} onPin={(v) => { setCheckInPin(v); setDialogError(""); }} error={dialogError} busy={busySlot === checkIn}
          onSubmit={submitCheckIn} onClose={() => setCheckIn(null)} />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
