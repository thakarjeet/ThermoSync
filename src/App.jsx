import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Flame,
  Clock,
  MapPin,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Calendar,
  Sparkles,
  ChevronRight,
  ShieldCheck,
  Droplets,
  ThermometerSnowflake,
  Activity
} from "lucide-react";
import {
  generateDailySlots,
  getUpcomingWindow,
  REHEAT_COOLDOWN_MINUTES,
  SLOT_DURATION_MINUTES,
  UPCOMING_WINDOW_SIZE
} from "./schedule.js";

const STORAGE_KEY = "thermasync-slots-v2";
const OWNED_BOOKINGS_KEY = "thermasync-my-bookings-v2";
const CHECK_IN_GRACE_MINUTES = 3;

const GEYSERS = [
  { id: "wing-a", name: "North Wing", location: "Block A · Ground floor", temp: "68°C" },
  { id: "wing-b", name: "South Wing", location: "Block B · Ground floor", temp: "72°C" }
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
    console.warn("Could not read saved bookings.", error);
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
    throw new Error("Local API returned an invalid response.");
  }
  return payload;
}

export default function App() {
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
        text: `AWS SAM API offline. (${error.message})`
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
    <div className="min-h-screen text-frost relative overflow-x-hidden selection:bg-ice-blue selection:text-deep-navy">
      {/* Snowfall / Winter atmosphere overlay */}
      <div className="snow-overlay" />

      <main className="app-shell pb-20 relative z-10">
        {/* Top Navigation */}
        <motion.header
          initial={{ y: -20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.6 }}
          className="h-24 flex items-center justify-between border-b border-white/10"
        >
          <a className="brand group" href="/" aria-label="ThermaSync home">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-ice-blue to-slate-blue flex items-center justify-center shadow-lg shadow-ice-blue/20 group-hover:scale-105 transition-transform">
              <ThermometerSnowflake className="w-5 h-5 text-deep-navy" />
            </div>
            <span>therma<span className="text-ice-blue">sync</span></span>
          </a>

          <div className="flex items-center gap-4">
            <div className={`glass px-4 py-2 rounded-full flex items-center gap-2.5 text-xs font-medium ${backendOnline === false ? "border-red-500/30 text-red-300" : "text-frost/80"}`}>
              <span className={`w-2 h-2 rounded-full ${backendOnline === false ? "bg-red-400 shadow-[0_0_10px_rgba(248,113,113,0.5)]" : "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)]"}`} />
              <span>{backendOnline === null ? "Connecting..." : backendOnline ? "API Connected" : "API Offline"}</span>
              <button
                className="w-6 h-6 ml-1 rounded-full flex items-center justify-center hover:bg-white/10 transition-colors text-frost/60 hover:text-frost"
                onClick={refreshExpiry}
                title="Refresh status"
                disabled={backendOnline === null}
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </motion.header>

        {/* Hero Section */}
        <section className="py-12 sm:py-20 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center border-b border-white/10">
          <motion.div
            initial={{ x: -30, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={{ duration: 0.7, delay: 0.1 }}
            className="lg:col-span-7 space-y-6"
          >
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full glass text-ice-blue text-xs font-semibold tracking-wide uppercase">
              <Sparkles className="w-3.5 h-3.5 text-ice-blue" />
              <span>Winter Edition · Hostel Hot-Water Scheduling</span>
            </div>

            <h1 className="hero-title">
              Warm showers, <br />
              <span className="bg-gradient-to-r from-ice-blue via-white to-sky-300 bg-clip-text text-transparent">
                zero freezing queues.
              </span>
            </h1>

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
                <span><b>10 min</b> sessions</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg glass flex items-center justify-center text-sky-400">
                  <Droplets className="w-4 h-4" />
                </div>
                <span><b>5 min</b> reheating gap</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg glass flex items-center justify-center text-emerald-400">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <span>Smart Sync</span>
              </div>
            </div>
          </motion.div>

          {/* Premium 3D-styled Interactive Geyser Illustration */}
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.8, delay: 0.2 }}
            className="lg:col-span-5 flex justify-center relative"
          >
            {/* Ambient Winter Glow */}
            <div className="absolute w-72 h-72 bg-ice-blue/10 rounded-full blur-3xl pointer-events-none -top-10" />

            <div className="relative w-64 sm:w-72 h-[380px] bg-gradient-to-b from-slate-800/80 via-slate-900/90 to-slate-950 rounded-[3rem] p-5 border border-white/15 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.7)] backdrop-blur-xl flex flex-col justify-between animate-float">
              {/* Geyser Header */}
              <div className="flex justify-between items-center px-3 pt-2">
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full bg-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.8)] animate-pulse" />
                  <span className="text-[10px] tracking-widest uppercase font-mono text-cyan-300">ThermaSync Pro</span>
                </div>
                <span className="text-xs font-bold text-ice-blue bg-white/5 px-2.5 py-1 rounded-full border border-white/10">{currentGeyser?.temp}</span>
              </div>

              {/* Center Digital Display & Water Gauge */}
              <div className="my-auto py-6 flex flex-col items-center justify-center relative">
                <div className="absolute inset-0 bg-radial from-ice-blue/10 via-transparent to-transparent rounded-full blur-xl" />

                {/* Sleek Circular Gauge */}
                <div className="w-36 h-36 rounded-full border-2 border-white/10 bg-slate-950/80 relative flex items-center justify-center shadow-inner">
                  <div className="absolute inset-2 rounded-full border border-cyan-500/20 border-t-cyan-400 animate-spin" style={{ animationDuration: '8s' }} />
                  <div className="flex flex-col items-center text-center z-10">
                    <Droplets className="w-8 h-8 text-ice-blue mb-1 animate-bounce" />
                    <span className="text-xs font-bold text-frost">HEATING READY</span>
                    <span className="text-[10px] text-cyan-300 font-mono">OPTIMAL</span>
                  </div>
                </div>

                {/* Status Indicator Lights */}
                <div className="flex gap-2 mt-6">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
                  <span className="w-2 h-2 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.8)]" />
                  <span className="w-2 h-2 rounded-full bg-blue-500/40" />
                </div>
              </div>

              {/* Bottom Details */}
              <div className="glass rounded-2xl p-3.5 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <Activity className="w-4 h-4 text-ice-blue" />
                  <div>
                    <div className="text-xs font-semibold text-frost">Smart Tank Active</div>
                    <div className="text-[10px] text-frost/60">Auto-regulating pressure</div>
                  </div>
                </div>
                <div className="w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
              </div>
            </div>
          </motion.div>
        </section>

        {/* Booking & Schedule Section */}
        <section className="py-12">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div>
              <p className="text-ice-blue text-xs font-bold uppercase tracking-widest mb-2 flex items-center gap-2">
                <MapPin className="w-3.5 h-3.5" /> Residence Selection
              </p>
              <h2 className="text-2xl sm:text-3xl font-display font-bold tracking-tight">Choose your geyser block</h2>
            </div>
            <div className="glass px-4 py-2 rounded-xl text-xs font-medium text-frost/80 flex items-center gap-2">
              <Calendar className="w-3.5 h-3.5 text-ice-blue" />
              <span>{formatDate(new Date())}</span>
            </div>
          </div>

          {/* Geyser Tabs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-10">
            {GEYSERS.map((geyser) => {
              const isSelected = selectedGeyser === geyser.id;
              return (
                <button
                  key={geyser.id}
                  onClick={() => setSelectedGeyser(geyser.id)}
                  className={`relative p-5 rounded-2xl text-left transition-all duration-300 flex items-center gap-4 border ${
                    isSelected
                      ? "bg-gradient-to-r from-ice-blue/15 to-slate-900/80 border-ice-blue/40 shadow-xl shadow-ice-blue/5"
                      : "glass glass-hover border-white/10"
                  }`}
                >
                  <div className={`w-12 h-12 rounded-xl flex items-center justify-center transition-colors ${isSelected ? "bg-ice-blue text-deep-navy shadow-md shadow-ice-blue/30" : "bg-white/5 text-ice-blue"}`}>
                    <ThermometerSnowflake className="w-6 h-6" />
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center justify-between">
                      <h3 className="font-display font-bold text-base">{geyser.name}</h3>
                      <span className="text-xs font-mono font-bold text-ice-blue px-2 py-0.5 rounded bg-white/5 border border-white/10">{geyser.temp}</span>
                    </div>
                    <p className="text-xs text-frost/60 mt-0.5">{geyser.location}</p>
                  </div>
                  <ChevronRight className={`w-5 h-5 transition-transform ${isSelected ? "text-ice-blue translate-x-1" : "text-frost/30"}`} />
                </button>
              );
            })}
          </div>

          {/* Slots Header & Summary */}
          <div className="glass rounded-2xl p-6 mb-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div>
                <h3 className="text-lg font-display font-bold">Available sessions</h3>
                <p className="text-xs text-frost/60 mt-0.5">
                  <span className="text-ice-blue font-semibold">{summary.available} open</span> · {summary.booked} reserved · {summary.mine} mine
                </p>
              </div>

              <div className="flex items-center gap-2 text-xs text-frost/60 bg-white/5 px-3.5 py-1.5 rounded-full border border-white/10 w-fit">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <span>{lastUpdated ? `Updated ${formatTime(lastUpdated)}` : "Syncing schedule..."}</span>
              </div>
            </div>

            {/* Filter Tabs */}
            <div className="flex flex-wrap gap-2">
              {[
                { id: "all", label: "All sessions", count: todaysSlots.length },
                { id: "available", label: "Available", count: summary.available },
                { id: "mine", label: "My reservations", count: summary.mine }
              ].map((filter) => (
                <button
                  key={filter.id}
                  onClick={() => setSlotFilter(filter.id)}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all duration-200 flex items-center gap-2.5 border ${
                    slotFilter === filter.id
                      ? "bg-ice-blue text-deep-navy border-ice-blue shadow-lg shadow-ice-blue/20"
                      : "bg-white/5 border-white/10 text-frost/70 hover:bg-white/10 hover:text-frost"
                  }`}
                >
                  <span>{filter.label}</span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    slotFilter === filter.id ? "bg-deep-navy/20 text-deep-navy" : "bg-white/10 text-frost/90"
                  }`}>
                    {filter.count}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Notice Banner */}
          <AnimatePresence>
            {notice && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className={`mb-6 p-4 rounded-2xl flex items-center gap-3 border backdrop-blur-md ${
                  notice.kind === "success"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                    : "bg-red-500/10 border-red-500/30 text-red-200"
                }`}
              >
                {notice.kind === "success" ? <CheckCircle2 className="w-5 h-5 flex-shrink-0 text-emerald-400" /> : <AlertCircle className="w-5 h-5 flex-shrink-0 text-red-400" />}
                <span className="text-xs font-medium flex-1">{notice.text}</span>
                <button onClick={() => setNotice(null)} className="text-lg font-bold px-2 hover:opacity-75">×</button>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Slot List */}
          <div className="space-y-3">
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
                <motion.div
                  key={slot.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3 }}
                  className={`glass p-5 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 border transition-all duration-300 ${
                    isMine ? "border-ice-blue/40 bg-gradient-to-r from-ice-blue/10 via-transparent to-transparent" : "border-white/10 hover:border-white/20"
                  }`}
                >
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex flex-col items-center justify-center font-mono">
                      <span className="text-xs font-bold text-ice-blue">{formatTime(slot.startAt)}</span>
                      <span className="text-[9px] text-frost/50">{formatTime(slot.endAt)}</span>
                    </div>

                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          isAvailable
                            ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/20"
                            : isMine
                              ? "bg-ice-blue/15 text-ice-blue border border-ice-blue/30"
                              : "bg-white/5 text-frost/50 border border-white/10"
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${isAvailable ? "bg-emerald-400" : isMine ? "bg-ice-blue" : "bg-frost/40"}`} />
                          {isAvailable ? "Available" : isMine ? "Your Slot" : slot.status === "checked_in" ? "In Use" : "Reserved"}
                        </span>
                        <span className="text-xs text-frost/50">· 10 mins</span>
                      </div>

                      {isMine && slot.status === "booked" && (
                        <div className="text-xs text-frost/80 font-mono mt-1">
                          Check-in PIN: <span className="text-ice-blue font-bold tracking-widest bg-white/5 px-2 py-0.5 rounded border border-white/10">{slot.bookingCode}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-3">
                    {isAvailable ? (
                      <button
                        onClick={() => handleAction("book", slot)}
                        disabled={busySlot === slot.id || backendOnline === false}
                        className="btn-primary text-xs flex items-center gap-2 py-2.5 px-5 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {busySlot === slot.id ? "Reserving..." : "Reserve Slot"}
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    ) : isMine && slot.status === "booked" ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleAction("check-in", slot)}
                          disabled={!canCheckIn || busySlot === slot.id}
                          className="btn-primary text-xs py-2.5 px-4 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {busySlot === slot.id ? "Checking in..." : canCheckIn ? "Check In Now" : `Opens at ${formatTime(slot.startAt)}`}
                        </button>
                        {start.getTime() > clock && (
                          <button
                            onClick={() => handleAction("cancel", slot)}
                            disabled={busySlot === slot.id}
                            className="btn-secondary text-xs py-2.5 px-4 text-red-300 border-red-500/20 hover:bg-red-500/10"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    ) : isMine && slot.status === "checked_in" ? (
                      <span className="text-xs font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3.5 py-2 rounded-lg">
                        Checked In Successfully ✓
                      </span>
                    ) : (
                      <span className="text-xs text-frost/40 font-medium px-3 py-2">
                        {slot.status === "checked_in" ? "Currently in use" : "Unavailable"}
                      </span>
                    )}
                  </div>
                </motion.div>
              );
            })}

            {filteredSlots.length === 0 && (
              <div className="glass rounded-2xl p-12 text-center border border-white/10 space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center mx-auto text-ice-blue">
                  <Calendar className="w-6 h-6" />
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
            <div className="space-y-1">
              <div className="font-bold text-frost">Important Residence Guidelines</div>
              <p className="leading-relaxed">
                Please check in within 3 minutes of your slot start to avoid forfeiture. Always respect the 5-minute reheating gap to ensure consistent water temperature for everyone.
              </p>
            </div>
          </div>
        </section>

        <div className="booking-note">
          <span className="note-icon" aria-hidden="true">i</span>
          <p><strong>Good to know</strong> Check in within 3 minutes of your slot start or it may be released for someone else. Please allow a {REHEAT_COOLDOWN_MINUTES}-minute cooldown between sessions.</p>
        </div>
        <p className="location-caption"><span aria-hidden="true">⌖</span> {currentGeyser.location} <i /> Schedule refreshes automatically</p>
      </section>

        {/* Footer */}
        <footer className="pt-12 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-6 text-xs text-frost/60">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-lg bg-ice-blue flex items-center justify-center text-deep-navy font-bold">
              TS
            </div>
            <span className="font-display font-bold text-frost">ThermaSync</span>
          </div>

          <p className="text-center sm:text-left">
            Made for warmer campus mornings <span className="text-ice-blue">·</span> Winter Hacks 2026
          </p>

          <div className="glass px-3 py-1.5 rounded-full text-[10px] font-mono tracking-wider text-ice-blue uppercase border border-white/10">
            Production Ready v2.1
          </div>
        </footer>
      </main>
    </div>
  );
}
