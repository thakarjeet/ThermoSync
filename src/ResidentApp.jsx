import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Clock, Menu, Moon, RefreshCw, Ticket, UserRound } from "lucide-react";
import { apiRequest, getServerNow } from "./api.js";
import { getUserSession, sessionCredential } from "./session.js";
import {
  MAX_BOOKINGS_PER_DAY, SLOT_MINUTES, downloadCalendarEvent,
  formatDate, formatTime, quietestSlot, nextAvailable
} from "./engine.js";
import { getCleaningBreaks, getUpcomingWindow, UPCOMING_WINDOW_SIZE } from "./schedule.js";
import { LiveCard, Rules, SlotRow, Timeline } from "./components/BookView.jsx";
import Sidebar from "./components/Sidebar.jsx";
import { CheckInDialog, Toasts } from "./components/Dialogs.jsx";
import PlaceTabs from "./screens/user/PlaceTabs.jsx";
import Reservations from "./screens/user/Reservations.jsx";

const VIEWS = ["book", "reservations", "insights"];
const MAX_DAILY_BOOKINGS = MAX_BOOKINGS_PER_DAY;

function safeGet(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* selection and theme persistence are optional */ }
}

function initialView() {
  const view = window.location.hash.split("/").pop();
  return VIEWS.includes(view) ? view : "book";
}

function readableTimeZoneHour(timestamp, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date(timestamp));
  return Number(parts.find((part) => part.type === "hour")?.value);
}

function bathroomState(slots, now, availability) {
  const ordered = [...slots].sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  const current = ordered.find((slot) =>
    new Date(slot.startAt) <= now && now < new Date(slot.endAt)
  );
  const next = ordered.find((slot) => new Date(slot.startAt) > now);
  if (current) {
    const kind = {
      cleaning: "cleaning",
      checked_in: "in_use",
      booked: "held",
      available: "running"
    }[current.status] || "running";
    return {
      kind,
      slot: current,
      next,
      until: new Date(current.endAt).getTime(),
      total: new Date(current.endAt) - new Date(current.startAt),
      elapsed: now - new Date(current.startAt)
    };
  }
  if (next) {
    return {
      kind: "idle",
      next,
      until: new Date(next.startAt).getTime(),
      total: SLOT_MINUTES * 60_000,
      elapsed: 0
    };
  }
  return { kind: availability?.state === "fully_booked" ? "closed" : "closed", until: null, total: 0, elapsed: 0 };
}

function ToastMessage({ kind, text }) {
  return { id: `${Date.now()}-${Math.random()}`, kind, text };
}

export default function ResidentApp({ session: activeSession, location, onSwitchRole }) {
  const session = activeSession || getUserSession();
  const token = sessionCredential(session);
  const hostel = location?.hostel;
  const floor = location?.floor;
  const selectionKey = `thermosync-selection-v3:${session?.userId || "resident"}`;
  const [theme, setTheme] = useState(() => safeGet("thermosync-theme", "dark"));
  const [collapsed, setCollapsed] = useState(() => safeGet("thermosync-sidebar", "") === "collapsed");
  const [drawer, setDrawer] = useState(false);
  const [view, setView] = useState(initialView);
  const [slotFilter, setSlotFilter] = useState("all");
  const [structure, setStructure] = useState(null);
  const [availability, setAvailability] = useState([]);
  const [stats, setStats] = useState(null);
  const [selectedAreaId, setSelectedAreaId] = useState("");
  const [selectedBathroomId, setSelectedBathroomId] = useState("");
  const [slots, setSlots] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [reservationsLoading, setReservationsLoading] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [reservationsError, setReservationsError] = useState("");
  const [online, setOnline] = useState(null);
  const [busySlot, setBusySlot] = useState(null);
  const [checkInSlot, setCheckInSlot] = useState(null);
  const [checkInPin, setCheckInPin] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [toasts, setToasts] = useState([]);
  const [clock, setClock] = useState(getServerNow());
  const [selectionReady, setSelectionReady] = useState(false);
  const slotCache = useRef(new Map());
  const selectedBathroomRef = useRef("");
  const initializedSelection = useRef(false);

  const activeFloor = useMemo(
    () => structure?.floors?.find((item) => item.id === floor?.id && !item.archived),
    [structure, floor?.id]
  );
  const areas = useMemo(
    () => (activeFloor?.areas || []).filter((area) => !area.archived),
    [activeFloor]
  );
  const selectedArea = areas.find((area) => area.id === selectedAreaId);
  const selectedBathroom = selectedArea?.bathrooms?.find((bathroom) => bathroom.id === selectedBathroomId);
  const selectedAvailability = availability.find((item) => item.bathroomId === selectedBathroomId);
  const usedToday = Math.max(0, MAX_DAILY_BOOKINGS - (stats?.quotaRemainingToday ?? MAX_DAILY_BOOKINGS));
  const limitReached = usedToday >= MAX_DAILY_BOOKINGS;
  const credentialOptions = useMemo(() => ({ token }), [token]);

  const notify = useCallback((kind, text) => {
    const toast = ToastMessage({ kind, text });
    setToasts((items) => [...items.slice(-2), toast]);
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== toast.id)), kind === "error" ? 7000 : 4500);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((items) => items.filter((item) => item.id !== id));
  }, []);

  const refreshAvailability = useCallback(async () => {
    if (!hostel?.id || !floor?.id || !token) return;
    setAvailabilityLoading(true);
    try {
      const result = await apiRequest(
        `/api/hostels/${encodeURIComponent(hostel.id)}/availability?floorId=${encodeURIComponent(floor.id)}`,
        credentialOptions
      );
      setAvailability(result.bathrooms || []);
      setOnline(true);
      setConnectionError("");
      return result.bathrooms || [];
    } catch (error) {
      setOnline(false);
      setConnectionError(error.message || "ThermoSync couldn't be reached.");
      throw error;
    } finally {
      setAvailabilityLoading(false);
    }
  }, [credentialOptions, floor?.id, hostel?.id, token]);

  const refreshStats = useCallback(async () => {
    if (!token) return;
    const result = await apiRequest("/api/me/stats", credentialOptions);
    setStats(result.stats || null);
    setOnline(true);
    setConnectionError("");
    setClock(getServerNow());
  }, [credentialOptions, token]);

  const refreshSlots = useCallback(async (bathroomId = selectedBathroomRef.current, force = false) => {
    if (!bathroomId || !token) return;
    const cached = slotCache.current.get(bathroomId);
    const headers = !force && cached?.etag ? { "If-None-Match": cached.etag } : {};
    try {
      const result = await apiRequest(
        `/api/bathrooms/${encodeURIComponent(bathroomId)}/slots`,
        { ...credentialOptions, headers }
      );
      if (result.notModified) {
        if (cached && selectedBathroomRef.current === bathroomId) setSlots(cached.slots);
      } else {
        const next = { slots: result.slots || [], etag: result.etag || null };
        slotCache.current.set(bathroomId, next);
        if (selectedBathroomRef.current === bathroomId) setSlots(next.slots);
      }
      setOnline(true);
      setConnectionError("");
      setClock(getServerNow());
    } catch (error) {
      setOnline(false);
      setConnectionError(error.message || "ThermoSync couldn't be reached.");
    }
  }, [credentialOptions, token]);

  const refreshReservations = useCallback(async () => {
    if (!token) return;
    setReservationsLoading(true);
    setReservationsError("");
    try {
      const result = await apiRequest("/api/me/reservations", credentialOptions);
      setReservations(result.reservations || []);
      setOnline(true);
      setConnectionError("");
      setClock(getServerNow());
    } catch (error) {
      setReservationsError(error.message || "Couldn't load your reservations.");
      setOnline(false);
      setConnectionError(error.message || "ThermoSync couldn't be reached.");
    } finally {
      setReservationsLoading(false);
    }
  }, [credentialOptions, token]);

  const refreshPageData = useCallback(async () => {
    const results = await Promise.allSettled([refreshAvailability(), refreshStats()]);
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected) throw rejected.reason;
    await refreshSlots(selectedBathroomRef.current, true);
    if (view === "reservations") await refreshReservations();
  }, [refreshAvailability, refreshReservations, refreshSlots, refreshStats, view]);

  useEffect(() => {
    if (!hostel?.id || !floor?.id || !token) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setConnectionError("");
    Promise.all([
      apiRequest(`/api/hostels/${encodeURIComponent(hostel.id)}/structure`, { signal: controller.signal }),
      apiRequest(
        `/api/hostels/${encodeURIComponent(hostel.id)}/availability?floorId=${encodeURIComponent(floor.id)}`,
        { ...credentialOptions, signal: controller.signal }
      ),
      apiRequest("/api/me/stats", { ...credentialOptions, signal: controller.signal })
    ]).then(([structureResult, availabilityResult, statsResult]) => {
      setStructure(structureResult.structure);
      setAvailability(availabilityResult.bathrooms || []);
      setStats(statsResult.stats || null);
      setOnline(true);
      setClock(getServerNow());
    }).catch((error) => {
      if (error.name !== "AbortError") {
        setOnline(false);
        setConnectionError(error.message || "ThermoSync couldn't be reached.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [credentialOptions, floor?.id, hostel?.id, token]);

  useEffect(() => {
    if (initializedSelection.current || !structure || !activeFloor) return;
    let remembered = null;
    try { remembered = JSON.parse(localStorage.getItem(selectionKey) || "null"); } catch { remembered = null; }
    const activeAreas = (activeFloor.areas || []).filter((area) =>
      !area.archived && area.bathrooms.some((bathroom) => !bathroom.archived)
    );
    const matchingArea = activeAreas.find((area) =>
      area.id === remembered?.areaId &&
      area.bathrooms.some((bathroom) => bathroom.id === remembered?.bathroomId && !bathroom.archived)
    );
    const area = matchingArea || activeAreas[0];
    if (!area) {
      initializedSelection.current = true;
      setSelectionReady(true);
      return;
    }
    const areaBathrooms = area.bathrooms.filter((bathroom) => !bathroom.archived);
    const selected = matchingArea
      ? areaBathrooms.find((bathroom) => bathroom.id === remembered.bathroomId)
      : [...areaBathrooms].sort((a, b) =>
        (availability.find((item) => item.bathroomId === b.id)?.openSessionCount || 0)
        - (availability.find((item) => item.bathroomId === a.id)?.openSessionCount || 0)
      )[0];
    setSelectedAreaId(area.id);
    setSelectedBathroomId(selected?.id || "");
    selectedBathroomRef.current = selected?.id || "";
    initializedSelection.current = true;
    setSelectionReady(true);
  }, [activeFloor, availability, selectionKey, structure]);

  useEffect(() => {
    selectedBathroomRef.current = selectedBathroomId;
    if (selectionReady && selectedAreaId && selectedBathroomId) {
      safeSet(selectionKey, JSON.stringify({ areaId: selectedAreaId, bathroomId: selectedBathroomId }));
    }
  }, [selectedAreaId, selectedBathroomId, selectionKey, selectionReady]);

  useEffect(() => {
    if (!selectionReady || !selectedBathroomId) return undefined;
    refreshSlots(selectedBathroomId);
    const poll = () => {
      if (document.visibilityState === "visible") refreshSlots(selectedBathroomId);
    };
    const interval = window.setInterval(poll, 10_000);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refreshSlots, selectedBathroomId, selectionReady]);

  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === "visible") refreshAvailability().catch(() => {});
    };
    const interval = window.setInterval(poll, 20_000);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refreshAvailability]);

  useEffect(() => {
    if (view !== "reservations") return undefined;
    refreshReservations();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshReservations();
    }, 20_000);
    return () => window.clearInterval(interval);
  }, [refreshReservations, view]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(getServerNow()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    safeSet("thermosync-theme", theme);
  }, [theme]);

  useEffect(() => {
    safeSet("thermosync-sidebar", collapsed ? "collapsed" : "open");
  }, [collapsed]);

  useEffect(() => {
    const sync = () => {
      const next = initialView();
      if (next !== view) setView(next);
    };
    const closeDrawer = (event) => {
      if (event.key === "Escape") setDrawer(false);
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("keydown", closeDrawer);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("keydown", closeDrawer);
    };
  }, [view]);

  const navigate = useCallback((next) => {
    setView(next);
    window.location.hash = `#/user/${next}`;
    setDrawer(false);
  }, []);

  function chooseArea(areaId) {
    const area = areas.find((item) => item.id === areaId);
    if (!area) return;
    const bathrooms = area.bathrooms.filter((bathroom) => !bathroom.archived);
    const best = [...bathrooms].sort((a, b) =>
      (availability.find((item) => item.bathroomId === b.id)?.openSessionCount || 0)
      - (availability.find((item) => item.bathroomId === a.id)?.openSessionCount || 0)
    )[0];
    setSelectedAreaId(area.id);
    setSelectedBathroomId(best?.id || "");
  }

  async function performAction(action, slot, pin = slot.bookingCode) {
    const bathroomId = slot?.bathroomId || selectedBathroomId;
    if (!bathroomId || !slot?.id) return false;
    setBusySlot(slot.id);
    try {
      const body = ["check-in", "cancel"].includes(action) ? { bookingCode: pin } : undefined;
      const result = await apiRequest(
        `/api/bathrooms/${encodeURIComponent(bathroomId)}/slots/${encodeURIComponent(slot.id)}/${action}`,
        { method: "POST", ...credentialOptions, ...(body ? { body } : {}) }
      );
      if (result.slots) {
        slotCache.current.set(bathroomId, { slots: result.slots, etag: null });
        if (selectedBathroomRef.current === bathroomId) setSlots(result.slots);
      }
      notify("success", result.message || "Your request is complete.");
      await Promise.allSettled([refreshAvailability(), refreshStats(), refreshReservations()]);
      await refreshSlots(bathroomId, true);
      return true;
    } catch (error) {
      if (error.status === 409) {
        await Promise.allSettled([refreshSlots(bathroomId, true), refreshStats()]);
      }
      if (action === "check-in") setDialogError(error.message);
      else notify("error", error.message || "The action couldn't be completed.");
      return false;
    } finally {
      setBusySlot(null);
    }
  }

  async function submitCheckIn(event) {
    event.preventDefault();
    if (!checkInSlot) return setCheckInSlot(null);
    if (await performAction("check-in", checkInSlot, checkInPin.trim().toUpperCase())) {
      setCheckInSlot(null);
      setCheckInPin("");
      setDialogError("");
    }
  }

  const openCheckIn = (slot) => {
    setCheckInSlot(slot);
    setCheckInPin("");
    setDialogError("");
  };
  const copyPin = (code) => {
    navigator.clipboard?.writeText(code).then(
      () => notify("success", "PIN copied to clipboard."),
      () => notify("error", "Couldn't copy — select the PIN manually.")
    );
  };
  const downloadEvent = (slot) => downloadCalendarEvent(slot, {
    name: `${slot.areaName || selectedArea?.name || ""} · ${slot.bathroomLabel || selectedBathroom?.label || "Bathroom"}`,
    location: `${hostel?.name || ""} · ${floor?.label || ""}`
  });

  const context = useMemo(() => ({ now: clock }), [clock]);
  const upcoming = useMemo(() => getUpcomingWindow(slots, clock), [slots, clock]);
  const availableSlots = upcoming.filter((slot) =>
    slot.status === "available" && new Date(slot.startAt).getTime() > clock
  );
  const mineSlots = upcoming.filter((slot) => slot.mine || slot.myWaitlistPosition);
  const filteredSlots = view === "book" ? upcoming : [];
  const smart = quietestSlot(slots, selectedBathroomId, clock);
  const nextOpen = nextAvailable(slots, selectedBathroomId, clock, smart?.slot.id);
  const liveState = bathroomState(slots, clock, selectedAvailability);
  const cleaningBreaks = useMemo(() => getCleaningBreaks(slots, selectedBathroomId), [slots, selectedBathroomId]);
  const cleaningNotice = cleaningBreaks.find((breakItem) =>
    clock >= new Date(breakItem.startAt).getTime() && clock < new Date(breakItem.endAt).getTime()
  ) || cleaningBreaks.find((breakItem) => clock < new Date(breakItem.startAt).getTime());
  const quietHour = readableTimeZoneHour(clock, structure?.timeZone || "UTC");
  const hour = new Date(clock).getHours();
  const greeting = hour >= 5 && hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const titles = {
    book: [greeting, `Book a session · ${formatDate(new Date(clock))}`],
    reservations: ["My reservations", "Your sessions across this floor"],
    insights: ["Insights", "Your hot-water plan"]
  };
  const title = titles[view] || titles.book;
  const reservationsCount = reservations.filter((slot) =>
    slot.mine && ["booked", "checked_in"].includes(slot.status) && new Date(slot.endAt) > clock
  ).length;
  const navItems = [
    { id: "book", label: "Book a session", Icon: CalendarClock },
    { id: "reservations", label: "My reservations", Icon: Ticket },
    { id: "insights", label: "Insights", Icon: UserRound }
  ];

  return (
    <div className={`app ${collapsed ? "collapsed" : ""}`}>
      <div className="snowfall" aria-hidden="true" />
      <Sidebar
        collapsed={collapsed}
        open={drawer}
        onToggleCollapse={() => setCollapsed((value) => !value)}
        onClose={() => setDrawer(false)}
        view={view}
        onView={navigate}
        navItems={navItems}
        contextCard={{
          title: "Your place",
          primary: location?.college?.name,
          secondary: `${hostel?.name || ""} · ${floor?.label || ""}`,
          onChange: () => { window.location.hash = "#/user/onboarding"; }
        }}
        reservationCount={reservationsCount}
        used={usedToday}
        max={MAX_DAILY_BOOKINGS}
        online={online}
        theme={theme}
        onTheme={() => setTheme((value) => value === "dark" ? "light" : "dark")}
        onSwitchRole={onSwitchRole}
      />
      <div className={`scrim ${drawer ? "show" : ""}`} onClick={() => setDrawer(false)} aria-hidden="true" />
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Open menu" aria-controls="sidebar" aria-expanded={drawer}><Menu size={20} /></button>
          <div><h1>{title[0]}</h1><p>{title[1]}</p></div>
          <div className="top-spacer" />
          <span className="pill hide-sm"><Clock size={14} /><b className="mono">{formatTime(clock)}</b></span>
          <button className="icon-btn" onClick={() => refreshPageData().catch(() => {})} aria-label="Refresh schedule" title="Refresh schedule"><RefreshCw size={18} /></button>
        </header>

        <main className="page" key={view}>
          {connectionError && (
            <div className="api-retry-banner" role="status">
              <span>Can't reach ThermoSync, retrying…</span>
              <button className="btn sm" onClick={() => refreshPageData().catch(() => {})}>Retry now</button>
            </div>
          )}
          {loading && <p className="sub" role="status">Loading your hostel schedule…</p>}
          {view === "book" && (
            <>
              <PlaceTabs
                areas={areas}
                availability={availability}
                selectedAreaId={selectedAreaId}
                selectedBathroomId={selectedBathroomId}
                onSelectArea={chooseArea}
                onSelectBathroom={(id) => { setSlotFilter("all"); setSelectedBathroomId(id); }}
              />
              {quietHour >= 1 && quietHour < 5 && (
                <div className="notice-quiet" role="status"><Moon size={18} /><span><b>Quiet hours are active.</b> Sessions pause from 1:00 AM to 5:00 AM.</span></div>
              )}
              {cleaningNotice && (
                <div className="notice-cleaning" role="status">
                  <Clock size={18} />
                  <span><b>Cleaning break.</b> {formatTime(cleaningNotice.startAt)} – {formatTime(cleaningNotice.endAt)}.</span>
                </div>
              )}
              {selectedBathroom && (
                <>
                  <LiveCard
                    bathroom={{ ...selectedBathroom, name: selectedBathroom.label, location: selectedArea?.name || "" }}
                    state={liveState}
                    now={clock}
                    smart={smart}
                    nextOpen={nextOpen}
                    onBook={(slot) => performAction("book", slot)}
                    busy={busySlot}
                    limitReached={limitReached}
                    used={usedToday}
                  />
                  <Timeline slots={slots} now={clock} ctx={context} />
                  <section aria-label="Upcoming sessions">
                    <div className="card-head">
                      <div>
                        <p className="eyebrow"><CalendarClock size={12} className="inl" /> Next {Math.min(UPCOMING_WINDOW_SIZE, upcoming.length)} sessions</p>
                        <h2 className="h2">{availableSlots.length} open · {upcoming.filter((slot) => ["booked", "checked_in"].includes(slot.status)).length} reserved · {mineSlots.length} yours</h2>
                      </div>
                      <div className="seg" role="tablist" aria-label="Session filter">
                        {[
                          ["all", "Next sessions", upcoming.length],
                          ["available", "Available", availableSlots.length],
                          ["mine", "Mine", mineSlots.length]
                        ].map(([id, label, count]) => (
                          <button key={id} role="tab" aria-selected={slotFilter === id} className={slotFilter === id ? "active" : ""} onClick={() => setSlotFilter(id)}>{label}<b>{count}</b></button>
                        ))}
                      </div>
                    </div>
                    <div className="slot-list">
                      {(slotFilter === "available"
                        ? upcoming.filter((slot) => slot.status === "available" && new Date(slot.startAt) > clock)
                        : slotFilter === "mine" ? mineSlots : filteredSlots
                      ).map((slot) => (
                        <SlotRow
                          key={slot.id}
                          slot={slot}
                          ctx={context}
                          bathroom={{ name: selectedBathroom.label, location: `${hostel?.name || ""} · ${floor?.label || ""}` }}
                          busy={busySlot}
                          limitReached={limitReached}
                          onBook={(item) => performAction("book", item)}
                          onWaitlist={(item) => performAction("waitlist", item)}
                          onCancel={(item) => performAction("cancel", item, item.bookingCode)}
                          onCheckIn={openCheckIn}
                          onCalendar={downloadEvent}
                          onCopy={copyPin}
                        />
                      ))}
                      {!(slotFilter === "available" ? availableSlots : slotFilter === "mine" ? mineSlots : upcoming).length && (
                        <div className="empty">
                          <h3>{slotFilter === "mine" ? "Nothing reserved yet" : slotFilter === "available" ? "No open sessions in this window" : "No sessions left today"}</h3>
                          <p className="sub">{slotFilter === "mine" ? "Reserve a session and your PIN will appear here." : "Try another bathroom or check back as sessions end."}</p>
                        </div>
                      )}
                    </div>
                    <p className="sub session-window-note">Showing the next {Math.min(UPCOMING_WINDOW_SIZE, upcoming.length)} sessions for the selected bathroom. New sessions appear as earlier ones end.</p>
                  </section>
                  <Rules />
                </>
              )}
              {!selectedBathroom && !loading && <p className="sub">No active bathrooms are configured for this floor.</p>}
              {availabilityLoading && <p className="sub" role="status">Updating bathroom availability…</p>}
            </>
          )}
          {view === "reservations" && (
            <Reservations
              reservations={reservations}
              loading={reservationsLoading}
              error={reservationsError}
              now={clock}
              busy={busySlot}
              onRefresh={refreshReservations}
              onCancel={(slot) => performAction("cancel", slot, slot.bookingCode)}
              onCheckIn={openCheckIn}
              onCalendar={downloadEvent}
              onCopy={copyPin}
              onBook={() => navigate("book")}
            />
          )}
          {view === "insights" && (
            <section className="card">
              <p className="eyebrow">Personal insights</p>
              <h2 className="h2">Your hot-water plan</h2>
              <p className="sub">Your private activity and bath-area analytics are being connected to the new server-backed insights view.</p>
              <div className="stats">
                <article className="card stat"><small>Sessions left today</small><b>{stats?.quotaRemainingToday ?? "—"}</b><span>Across all bathrooms</span></article>
                <article className="card stat"><small>Booked</small><b>{stats?.booked ?? "—"}</b><span>Lifetime reservations</span></article>
                <article className="card stat"><small>Attended</small><b>{stats?.checkedIn ?? "—"}</b><span>Successful check-ins</span></article>
                <article className="card stat"><small>Missed</small><b>{stats?.missed ?? "—"}</b><span>Missed check-ins</span></article>
              </div>
            </section>
          )}
        </main>
      </div>
      {checkInSlot && (
        <CheckInDialog
          slot={checkInSlot}
          bathroom={{ name: checkInSlot.bathroomLabel || selectedBathroom?.label }}
          pin={checkInPin}
          onPin={(value) => { setCheckInPin(value); setDialogError(""); }}
          error={dialogError}
          busy={busySlot === checkInSlot.id}
          onSubmit={submitCheckIn}
          onClose={() => setCheckInSlot(null)}
        />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
