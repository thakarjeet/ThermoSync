import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Clock,
  MapPin,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Calendar,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Droplets,
  ThermometerSnowflake,
  Activity,
  Moon
} from "lucide-react";
import {
  generateDailySlots,
  getUpcomingWindow,
  REHEAT_COOLDOWN_MINUTES,
  SLOT_DURATION_MINUTES,
  UPCOMING_WINDOW_SIZE
} from "./schedule.js";

const STORAGE_KEY = "thermosync-slots-v2";
const OWNED_BOOKINGS_KEY = "thermosync-my-bookings-v2";
const RESIDENT_ID_KEY = "thermosync-resident-id-v1";
const LEGACY_STORAGE_KEY = "thermasync-slots-v2";
const LEGACY_OWNED_BOOKINGS_KEY = "thermasync-my-bookings-v2";
const LEGACY_RESIDENT_ID_KEY = "thermasync-resident-id-v1";
const CHECK_IN_GRACE_MINUTES = 3;
const WAITLIST_CHECK_IN_MINUTES = 2;
const MAX_BOOKINGS_PER_DAY = 2;

const GEYSERS = [
  { id: "wing-a", name: "North Wing", location: "Block A · Ground floor", temp: "68°C" },
  { id: "wing-b", name: "South Wing", location: "Block B · Ground floor", temp: "72°C" }
];

function getMigratedStorageValue(key, legacyKey) {
  const currentValue = localStorage.getItem(key);
  const legacyValue = localStorage.getItem(legacyKey);
  if (currentValue !== null) {
    if (legacyValue !== null) localStorage.removeItem(legacyKey);
    return currentValue;
  }
  if (legacyValue !== null) {
    localStorage.setItem(key, legacyValue);
    localStorage.removeItem(legacyKey);
    return legacyValue;
  }
  return null;
}

function loadSlots() {
  let savedSlots = [];
  try {
    const saved = JSON.parse(getMigratedStorageValue(STORAGE_KEY, LEGACY_STORAGE_KEY));
    if (Array.isArray(saved)) savedSlots = saved;
  } catch (error) {
    console.warn("Could not read the saved demo schedule; generating today's schedule.", error);
  }
  return generateDailySlots(new Date(), GEYSERS, savedSlots);
}

function loadOwnedBookings() {
  try {
    const saved = JSON.parse(
      getMigratedStorageValue(OWNED_BOOKINGS_KEY, LEGACY_OWNED_BOOKINGS_KEY)
    );
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved;
  } catch (error) {
    console.warn("Could not read saved bookings.", error);
  }
  return {};
}

function loadResidentId() {
  let residentId = getMigratedStorageValue(RESIDENT_ID_KEY, LEGACY_RESIDENT_ID_KEY);
  if (!residentId) {
    residentId = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : generateBookingCode() + Date.now().toString(36);
    localStorage.setItem(RESIDENT_ID_KEY, residentId);
  }
  return residentId;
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

function formatTodayDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric"
  }).format(value);
}

function generateBookingCode() {
  const bytes = new Uint8Array(3);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function dailyBookingCount(slots, residentId, sessionDate) {
  let count = 0;
  const sessionDateKey = localDateKey(sessionDate);
  for (const slot of slots) {
    const history = slot.bookingHistory || [];
    count += history.filter(
      (booking) =>
        booking.studentId === residentId &&
        (booking.sessionDate === sessionDateKey ||
          (!booking.sessionDate &&
            localDateKey(booking.bookedAt) === sessionDateKey))
    ).length;
    if (
      history.length === 0 &&
      slot.studentId === residentId &&
      (slot.status === "booked" || slot.status === "checked_in") &&
      new Date(slot.startAt).toDateString() === sessionDate.toDateString()
    ) {
      count += 1;
    }
  }
  return count;
}

function recordLocalBooking(slot, residentId, now) {
  slot.bookingHistory = [
    ...(slot.bookingHistory || []),
    {
      studentId: residentId,
      bookedAt: now.toISOString(),
      sessionDate: localDateKey(slot.startAt)
    }
  ];
}

function promoteLocalWaitlist(slot, slots, now, checkInDeadline) {
  const queue = slot.waitlist || [];
  const sessionDate = new Date(slot.startAt);
  while (queue.length) {
    const candidate = queue.shift();
    if (
      dailyBookingCount(slots, candidate.studentId, sessionDate) >= MAX_BOOKINGS_PER_DAY
    ) {
      continue;
    }
    Object.assign(slot, {
      status: "booked",
      bookingCode: candidate.bookingCode,
      bookedAt: now.toISOString(),
      checkInDeadline: checkInDeadline.toISOString(),
      studentId: candidate.studentId,
      checkInAt: null,
      waitlist: [],
      waitlistClosed: true
    });
    recordLocalBooking(slot, candidate.studentId, now);
    return true;
  }
  slot.waitlist = [];
  slot.waitlistClosed = true;
  return false;
}

function expireLocalSlots(slots, nowMs) {
  const nextSlots = slots.map((slot) => ({ ...slot, waitlist: [...(slot.waitlist || [])] }));
  for (const slot of nextSlots) {
    if (slot.status === "checked_in" && nowMs >= new Date(slot.endAt).getTime()) {
      slot.status = "completed";
      continue;
    }
    if (slot.status !== "booked" || !slot.checkInDeadline) {
      continue;
    }
    const deadlineMs = new Date(slot.checkInDeadline).getTime();
    if (nowMs <= deadlineMs) {
      continue;
    }
    const offerDeadline = new Date(deadlineMs + WAITLIST_CHECK_IN_MINUTES * 60 * 1000);
    const now = new Date(nowMs);
    if (
      nowMs <= offerDeadline.getTime() &&
      nowMs < new Date(slot.endAt).getTime() &&
      promoteLocalWaitlist(slot, nextSlots, now, offerDeadline)
    ) {
      continue;
    }
    slot.status = "missed";
    slot.checkInAt = null;
    slot.waitlist = [];
    slot.waitlistClosed = true;
  }
  return nextSlots;
}

function applyLocalAction(action, currentSlots, slotId, bookingCode, residentId) {
  const nowMs = Date.now();
  const nextSlots = expireLocalSlots(currentSlots, nowMs).map((slot) => ({ ...slot }));
  const target = nextSlots.find((item) => item.id === slotId);

  if (action === "expire") {
    return { slots: nextSlots, message: "Sessions refreshed." };
  }
  if (!target) {
    throw new Error("We couldn't find that session. Refresh and try again.");
  }

  if (action === "waitlist") {
    if (target.status !== "booked" || target.waitlistClosed) {
      throw new Error("This session is no longer accepting waitlist requests.");
    }
    if (nowMs > new Date(target.checkInDeadline).getTime()) {
      throw new Error("The waitlist window for this session has closed.");
    }
    const sessionDate = new Date(target.startAt);
    if (dailyBookingCount(nextSlots, residentId, sessionDate) >= MAX_BOOKINGS_PER_DAY) {
      throw new Error("You have reached the limit of two sessions for this day.");
    }
    if (target.studentId === residentId) {
      throw new Error("You already hold this session.");
    }
    target.waitlist = target.waitlist || [];
    if (target.waitlist.some((entry) => entry.studentId === residentId)) {
      throw new Error("You are already on this session's waitlist.");
    }
    target.waitlist.push({
      studentId: residentId,
      bookingCode: generateBookingCode(),
      joinedAt: new Date(nowMs).toISOString()
    });
    target.waitlistClosed = false;
    return { slots: nextSlots, message: "You joined the waitlist." };
  }

  if (action === "book") {
    if (target.status !== "available") {
      throw new Error("That session was just reserved. Join its waitlist instead.");
    }
    const startMs = new Date(target.startAt).getTime();
    const endMs = new Date(target.endAt).getTime();
    if (startMs <= nowMs) {
      throw new Error("That session has already started. Choose a future time.");
    }
    if (dailyBookingCount(nextSlots, residentId, new Date(target.startAt)) >= MAX_BOOKINGS_PER_DAY) {
      throw new Error("You have reached the limit of two sessions for this day.");
    }
    const gapMs = REHEAT_COOLDOWN_MINUTES * 60 * 1000;
    const conflict = nextSlots.some((other) => {
      if (other.id === slotId || other.geyserId !== target.geyserId) return false;
      if (other.status !== "booked" && other.status !== "checked_in") return false;
      const otherStart = new Date(other.startAt).getTime();
      const otherEnd = new Date(other.endAt).getTime();
      return startMs < otherEnd + gapMs && endMs + gapMs > otherStart;
    });
    if (conflict) {
      throw new Error(
        `That time is too close to another reservation. Leave a ${REHEAT_COOLDOWN_MINUTES}-minute reheating gap before and after each session.`
      );
    }
    target.status = "booked";
    target.bookingCode = generateBookingCode();
    target.bookedAt = new Date(nowMs).toISOString();
    target.checkInDeadline = new Date(
      startMs + CHECK_IN_GRACE_MINUTES * 60 * 1000
    ).toISOString();
    target.checkInAt = null;
    target.waitlist = [];
    target.waitlistClosed = false;
    recordLocalBooking(target, residentId, new Date(nowMs));
    return {
      slots: nextSlots,
      message: "Session reserved (local mode). Keep your check-in PIN handy."
    };
  }

  if (action === "check-in") {
    if (target.status !== "booked") {
      throw new Error("This reservation is no longer waiting for check-in.");
    }
    if (!bookingCode || target.bookingCode !== bookingCode) {
      throw new Error("The check-in code doesn't match this reservation.");
    }
    if (target.studentId && target.studentId !== residentId) {
      throw new Error("This reservation belongs to another resident.");
    }
    if (nowMs < new Date(target.startAt).getTime()) {
      throw new Error("Check-in is not available before the session starts.");
    }
    if (target.checkInDeadline && nowMs > new Date(target.checkInDeadline).getTime()) {
      throw new Error("The check-in window has passed; this session was released.");
    }
    target.status = "checked_in";
    target.checkInAt = new Date(nowMs).toISOString();
    target.waitlist = [];
    target.waitlistClosed = true;
    return { slots: nextSlots, message: "You're checked in. Enjoy your session!" };
  }

  if (action === "cancel") {
    if (target.status !== "booked" || target.bookingCode !== bookingCode) {
      throw new Error("This reservation can't be cancelled.");
    }
    if (target.studentId && target.studentId !== residentId) {
      throw new Error("This reservation belongs to another resident.");
    }
    if (nowMs >= new Date(target.startAt).getTime()) {
      throw new Error("A session can't be cancelled once it has started.");
    }
    if (
      target.waitlist?.length &&
      promoteLocalWaitlist(
        target,
        nextSlots,
        new Date(nowMs),
        new Date(Math.max(nowMs, new Date(target.startAt).getTime()) + WAITLIST_CHECK_IN_MINUTES * 60 * 1000)
      )
    ) {
      return { slots: nextSlots, message: "Reservation cancelled. The first waitlisted resident has been offered the session." };
    }
    target.status = "available";
    target.bookingCode = null;
    target.bookedAt = null;
    target.checkInDeadline = null;
    target.studentId = null;
    target.checkInAt = null;
    target.waitlist = [];
    target.waitlistClosed = true;
    return {
      slots: nextSlots,
      message: "Reservation cancelled. The session is available again."
    };
  }

  throw new Error("Unknown action.");
}

async function postAction(action, slots, slotId, bookingCode, studentId) {
  let response;
  try {
    response = await fetch(`/api/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slots, slotId, bookingCode, studentId })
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
  const [residentId] = useState(loadResidentId);
  const [ownedBookings, setOwnedBookings] = useState(loadOwnedBookings);
  const [selectedGeyser, setSelectedGeyser] = useState(GEYSERS[0].id);
  const [slotFilter, setSlotFilter] = useState("all");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [notice, setNotice] = useState(null);
  const [busySlot, setBusySlot] = useState(null);
  const [checkInSlotId, setCheckInSlotId] = useState(null);
  const [checkInPin, setCheckInPin] = useState("");
  const [backendOnline, setBackendOnline] = useState(null);
  const [clock, setClock] = useState(Date.now());
  const [lastUpdated, setLastUpdated] = useState(null);

  const saveSlots = useCallback((nextSlots) => {
    slotsRef.current = nextSlots;
    setSlots(nextSlots);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextSlots));
  }, []);

  const refreshExpiry = useCallback(async () => {
    const schedule = generateDailySlots(new Date(), GEYSERS, slotsRef.current);
    try {
      const result = await postAction("expire", schedule, null, null, residentId);
      saveSlots(result.slots);
      setBackendOnline(true);
      setLastUpdated(new Date());
    } catch {
      const localResult = applyLocalAction("expire", schedule, null, null, residentId);
      saveSlots(localResult.slots);
      setBackendOnline(false);
      setLastUpdated(new Date());
    }
  }, [residentId, saveSlots]);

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

  const userBookingsToday = useMemo(
    () => dailyBookingCount(slots, residentId, new Date(clock)),
    [clock, residentId, slots]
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
    ).length + upcomingWindow.filter(
      (slot) => slot.waitlist?.some((entry) => entry.studentId === residentId)
    ).length;
    return { available, booked, mine };
  }, [clock, ownedBookings, residentId, upcomingWindow]);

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
          (
            ownedBookings[slot.id] &&
            ownedBookings[slot.id] === slot.bookingCode &&
            (slot.status === "booked" || slot.status === "checked_in")
          ) ||
          slot.waitlist?.some((entry) => entry.studentId === residentId)
      );
    }
    return upcomingWindow;
  }, [clock, ownedBookings, residentId, slotFilter, upcomingWindow]);

  async function handleAction(action, slot, submittedBookingCode = slot.bookingCode) {
    setBusySlot(slot.id);
    setNotice(null);
    try {
      let result;
      if (backendOnline === false) {
        result = applyLocalAction(action, slots, slot.id, submittedBookingCode, residentId);
      } else {
        try {
          result = await postAction(action, slots, slot.id, submittedBookingCode, residentId);
          setBackendOnline(true);
        } catch (apiError) {
          if (apiError.status && apiError.status < 500) {
            throw apiError;
          }
          setBackendOnline(false);
          result = applyLocalAction(action, slots, slot.id, submittedBookingCode, residentId);
        }
      }
      saveSlots(result.slots);
      setLastUpdated(new Date());
      if (action === "book" || action === "waitlist") {
        const updatedSlot = result.slots.find((item) => item.id === slot.id);
        const ownWaitlistEntry = updatedSlot?.waitlist?.find(
          (entry) => entry.studentId === residentId
        );
        const bookingCode = action === "book"
          ? updatedSlot?.bookingCode
          : ownWaitlistEntry?.bookingCode;
        if (bookingCode) {
          setOwnedBookings((current) => {
            const next = { ...current, [slot.id]: bookingCode };
            localStorage.setItem(OWNED_BOOKINGS_KEY, JSON.stringify(next));
            return next;
          });
        }
        if (action === "book") setSlotFilter("mine");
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
      return true;
    } catch (error) {
      if (error.status === 409) {
        await refreshExpiry();
      }
      setNotice({ kind: "error", text: error.message });
      return false;
    } finally {
      setBusySlot(null);
    }
  }

  async function submitCheckIn(event) {
    event.preventDefault();
    const slot = slots.find((item) => item.id === checkInSlotId);
    if (!slot) {
      setNotice({ kind: "error", text: "We couldn't find that reservation. Refresh and try again." });
      setCheckInSlotId(null);
      setCheckInPin("");
      return;
    }
    const checkedIn = await handleAction("check-in", slot, checkInPin.trim().toUpperCase());
    if (checkedIn) {
      setCheckInSlotId(null);
      setCheckInPin("");
    }
  }

  const currentGeyser = GEYSERS.find((geyser) => geyser.id === selectedGeyser);
  const quietHours = new Date(clock).getHours() >= 1 && new Date(clock).getHours() < 5;
  const sessionFilters = [
    { id: "all", label: "Next sessions", count: upcomingWindow.length, Icon: Calendar },
    { id: "available", label: "Available", count: summary.available, Icon: CheckCircle2 },
    { id: "mine", label: "My reservations", count: summary.mine, Icon: ShieldCheck }
  ];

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
          className="min-h-24 py-3 flex flex-wrap items-center justify-between gap-y-3 border-b border-white/10"
        >
          <a className="brand group" href="/" aria-label="ThermoSync home">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-ice-blue to-slate-blue flex items-center justify-center shadow-lg shadow-ice-blue/20 group-hover:scale-105 transition-transform">
              <ThermometerSnowflake className="w-5 h-5 text-deep-navy" />
            </div>
            <span>Thermo<span className="text-ice-blue">Sync</span></span>
          </a>

          <div className="flex items-center gap-2 sm:gap-4">
            <div className="glass rounded-xl px-2.5 py-2 sm:px-3.5 flex items-center gap-2 sm:gap-3">
              <Calendar className="w-4 h-4 text-ice-blue flex-shrink-0" />
              <div className="leading-tight">
                <span className="block text-[9px] font-bold uppercase tracking-widest text-ice-blue/80">
                  Today
                </span>
                <span className="block text-[11px] sm:text-xs font-semibold text-frost">
                  {formatTodayDate(new Date(clock))}
                </span>
              </div>
              <span className="h-7 w-px bg-white/10" />
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-ice-blue/80" />
                <time
                  className="text-[11px] sm:text-xs font-semibold tabular-nums text-frost/80"
                  dateTime={new Date(clock).toISOString()}
                >
                  {formatTime(new Date(clock))}
                </time>
              </div>
            </div>
            <div
              className={`glass px-2.5 sm:px-4 py-2 rounded-full flex items-center gap-2.5 text-xs font-medium ${
                backendOnline === false ? "border-amber-400/30 text-amber-200" : "text-frost/80"
              }`}
              title={
                backendOnline === false
                  ? "AWS SAM API not detected on port 3001; running in browser demo mode"
                  : "Connected to local AWS SAM API"
              }
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  backendOnline === false
                    ? "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.5)]"
                    : "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)]"
                }`}
              />
              <span className="hidden sm:inline">
                {backendOnline === null
                  ? "Connecting..."
                  : backendOnline
                    ? "API Connected"
                    : "Local Demo Mode"}
              </span>
              <button
                className="w-6 h-6 ml-1 rounded-full flex items-center justify-center hover:bg-white/10 transition-colors text-frost/60 hover:text-frost"
                onClick={refreshExpiry}
                title="Refresh schedule & check API"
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

            <p className="text-base sm:text-lg text-frost/70 max-w-xl leading-relaxed">
              Reserve your hostel hot-water slot in advance, check in with your PIN when your turn arrives, and skip the morning line.
            </p>

            <div className="flex flex-wrap items-center gap-6 text-sm text-frost/80 pt-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg glass flex items-center justify-center text-ice-blue">
                  <Clock className="w-4 h-4" />
                </div>
                <span><b>{SLOT_DURATION_MINUTES} min</b> sessions</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg glass flex items-center justify-center text-sky-400">
                  <Droplets className="w-4 h-4" />
                </div>
                <span><b>{REHEAT_COOLDOWN_MINUTES} min</b> reheating gap</span>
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
                  <span className="text-[10px] tracking-widest uppercase font-mono text-cyan-300">ThermoSync Pro</span>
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

          <div className={`grid grid-cols-1 items-start gap-4 lg:gap-5 ${
            sidebarCollapsed
              ? "lg:grid-cols-[4.5rem_minmax(0,1fr)]"
              : "lg:grid-cols-[15rem_minmax(0,1fr)]"
          }`}>
            <aside className="glass h-fit rounded-2xl p-3 transition-all duration-300">
              <div className={`flex items-center ${sidebarCollapsed ? "justify-center" : "justify-between px-1"}`}>
                {!sidebarCollapsed && (
                  <span className="text-xs font-semibold uppercase tracking-wider text-frost/50">
                    Sessions
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
                  aria-label={sidebarCollapsed ? "Expand session sidebar" : "Collapse session sidebar"}
                  title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-frost/60 transition-colors hover:bg-white/10 hover:text-frost"
                >
                  {sidebarCollapsed
                    ? <ChevronRight className="h-4 w-4" />
                    : <ChevronLeft className="h-4 w-4" />}
                </button>
              </div>

              <nav aria-label="Session filters" className="mt-3 flex flex-wrap gap-2 lg:flex-col">
                {sessionFilters.map(({ id, label, count, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSlotFilter(id)}
                    aria-label={label}
                    aria-current={slotFilter === id ? "page" : undefined}
                    title={sidebarCollapsed ? label : undefined}
                    className={`flex min-h-11 items-center gap-3 rounded-xl border text-left text-xs font-semibold transition-all ${
                      sidebarCollapsed
                        ? "w-11 justify-center px-2"
                        : "w-full justify-between px-3"
                    } ${
                      slotFilter === id
                        ? "border-ice-blue bg-ice-blue text-deep-navy shadow-lg shadow-ice-blue/15"
                        : "border-white/10 bg-white/5 text-frost/70 hover:bg-white/10 hover:text-frost"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <Icon className="h-4 w-4 shrink-0" />
                      {!sidebarCollapsed && <span className="truncate">{label}</span>}
                    </span>
                    {!sidebarCollapsed && (
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        slotFilter === id
                          ? "bg-deep-navy/15 text-deep-navy"
                          : "bg-white/10 text-frost/90"
                      }`}>
                        {count}
                      </span>
                    )}
                  </button>
                ))}
              </nav>
            </aside>

            <div className="min-w-0">
              {/* Slots Header & Summary */}
              <div className="glass mb-6 rounded-2xl p-6">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="text-lg font-display font-bold">Available sessions</h3>
                    <p className="text-xs text-frost/60 mt-0.5">
                      <span className="text-ice-blue font-semibold">{summary.available} open</span> · {summary.booked} reserved · {summary.mine} mine
                    </p>
                    <p className="text-[11px] text-frost/50 mt-1">
                      {userBookingsToday}/{MAX_BOOKINGS_PER_DAY} daily bookings used
                    </p>
                  </div>

                  <div className="flex items-center gap-2 text-xs text-frost/60 bg-white/5 px-3.5 py-1.5 rounded-full border border-white/10 w-fit">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                    <span>{lastUpdated ? `Updated ${formatTime(lastUpdated)}` : "Syncing schedule..."}</span>
                  </div>
                </div>

                <p className="text-[11px] text-frost/50 mt-4">
                  {upcomingSlots.length > 0
                    ? `Showing the next ${Math.min(UPCOMING_WINDOW_SIZE, upcomingSlots.length)} of ${upcomingSlots.length} upcoming sessions for ${currentGeyser?.location}. A new session appears when one ends.`
                    : `No upcoming sessions remain today for ${currentGeyser?.location}.`}
                </p>
              </div>

          {quietHours && (
            <div
              role="status"
              className="mb-6 p-4 rounded-2xl flex items-center gap-3 border border-amber-400/30 bg-amber-500/10 text-amber-100 text-xs"
            >
              <Moon className="w-4 h-4 text-amber-300 flex-shrink-0" />
              <span>
                <strong className="text-amber-200">Quiet hours are active.</strong> Geyser sessions pause from 1:00 AM to 5:00 AM; bookings reopen at 5:00 AM.
              </span>
            </div>
          )}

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

          {checkInSlotId && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-deep-navy/80 p-4 backdrop-blur-sm">
              <form
                role="dialog"
                aria-modal="true"
                aria-labelledby="check-in-dialog-title"
                onSubmit={submitCheckIn}
                className="glass w-full max-w-sm rounded-2xl border border-white/15 p-6 shadow-2xl"
              >
                <h3 id="check-in-dialog-title" className="font-display text-lg font-bold">
                  Confirm your check-in
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-frost/60">
                  Enter the 6-character PIN provided with your reservation to check in.
                </p>
                <label htmlFor="check-in-pin" className="mt-5 block text-xs font-semibold text-frost/80">
                  Check-in PIN
                </label>
                <input
                  id="check-in-pin"
                  name="checkInPin"
                  type="text"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  spellCheck="false"
                  maxLength={6}
                  required
                  autoFocus
                  value={checkInPin}
                  onChange={(event) => {
                    setCheckInPin(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6));
                    if (notice?.kind === "error") setNotice(null);
                  }}
                  placeholder="ABC123"
                  className="mt-2 w-full rounded-xl border border-white/15 bg-deep-navy/70 px-4 py-3 text-center font-mono text-lg font-bold tracking-[0.3em] text-ice-blue outline-none transition focus:border-ice-blue"
                />
                {notice?.kind === "error" && (
                  <p role="alert" className="mt-3 text-xs text-red-200">
                    {notice.text}
                  </p>
                )}
                <div className="mt-5 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setCheckInSlotId(null);
                      setCheckInPin("");
                    }}
                    disabled={busySlot === checkInSlotId}
                    className="btn-secondary text-xs disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={checkInPin.trim().length !== 6 || busySlot === checkInSlotId}
                    className="btn-primary text-xs disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busySlot === checkInSlotId ? "Verifying..." : "Verify PIN"}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Slot List */}
          <div className="space-y-3">
            {filteredSlots.map((slot) => {
              const start = new Date(slot.startAt);
              const isAvailable = slot.status === "available" && start > new Date(clock);
              const isStarted = start.getTime() <= clock;
              const waitlistIndex = (slot.waitlist || []).findIndex(
                (entry) => entry.studentId === residentId
              );
              const isWaitlisted = waitlistIndex >= 0;
              const isMine =
                ownedBookings[slot.id] === slot.bookingCode &&
                (slot.status === "booked" || slot.status === "checked_in");
              const isInProgress =
                isStarted &&
                (slot.status === "available" ||
                  slot.status === "booked" ||
                  slot.status === "checked_in");
              const isMissed = slot.status === "missed";
              const isPassiveSession =
                isMissed ||
                slot.status === "completed" ||
                (isInProgress && !(slot.status === "booked" && isMine));
              let statusLabel = "Session closed";
              if (isInProgress) statusLabel = slot.status === "checked_in" ? "In use" : "Session in progress";
              else if (isMissed) statusLabel = "Session missed";
              else if (slot.status === "completed") statusLabel = "Session ended";
              else if (isAvailable) statusLabel = "Available";
              else if (isWaitlisted) statusLabel = `Waitlist #${waitlistIndex + 1}`;
              else if (isMine) statusLabel = slot.status === "checked_in" ? "In Use" : "Your Slot";
              else if (slot.status === "booked") statusLabel = "Reserved";
              const deadline = slot.checkInDeadline ? new Date(slot.checkInDeadline) : null;
              const checkInExpired = Boolean(deadline && clock > deadline.getTime());
              const canCheckIn =
                slot.status === "booked" &&
                isMine &&
                start.getTime() <= clock &&
                deadline &&
                !checkInExpired;

              return (
                <motion.div
                  key={slot.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3 }}
                  className={`glass rounded-2xl border p-5 transition-all duration-300 ${
                    isPassiveSession
                      ? "flex flex-col items-center justify-center gap-3 text-center border-white/10"
                      : "flex flex-col justify-between gap-4 border-white/10 hover:border-white/20 sm:flex-row sm:items-center"
                  } ${
                    !isPassiveSession && isMine
                      ? "border-ice-blue/40 bg-gradient-to-r from-ice-blue/10 via-transparent to-transparent"
                      : ""
                  }`}
                >
                  <div className={`flex items-center gap-4 ${isPassiveSession ? "flex-col justify-center" : ""}`}>
                    <div className="w-24 min-h-14 shrink-0 rounded-xl bg-white/5 border border-white/10 flex flex-col items-center justify-center gap-1 px-2 py-2 font-mono">
                      <span className="whitespace-nowrap text-xs leading-none font-bold text-ice-blue">{formatTime(slot.startAt)}</span>
                      <span className="whitespace-nowrap text-[10px] leading-none text-frost/50">{formatTime(slot.endAt)}</span>
                    </div>

                    <div className={isPassiveSession ? "grid justify-items-center text-center" : ""}>
                      <div className={`mb-1 flex items-center gap-2 ${isPassiveSession ? "justify-center" : ""}`}>
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          isAvailable
                            ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/20"
                            : isPassiveSession
                              ? "bg-white/5 text-frost/70 border border-white/10"
                            : isMine
                              ? "bg-ice-blue/15 text-ice-blue border border-ice-blue/30"
                              : "bg-white/5 text-frost/50 border border-white/10"
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${isAvailable ? "bg-emerald-400" : isPassiveSession ? "bg-frost/50" : isMine ? "bg-ice-blue" : "bg-frost/40"}`} />
                          {statusLabel}
                        </span>
                        <span className="text-xs text-frost/50">· {SLOT_DURATION_MINUTES} mins</span>
                      </div>

                      {!isPassiveSession && isMine && slot.status === "booked" && (
                        <div className="text-xs text-frost/80 font-mono mt-1">
                          Check-in PIN: <span className="text-ice-blue font-bold tracking-widest bg-white/5 px-2 py-0.5 rounded border border-white/10">{slot.bookingCode}</span>
                        </div>
                      )}
                      {!isPassiveSession && slot.waitlist?.length > 0 && (
                        <div className="text-[11px] text-frost/50 mt-1">
                          {slot.waitlist.length} {slot.waitlist.length === 1 ? "resident" : "residents"} waiting
                          {isWaitlisted ? ` · your position is ${waitlistIndex + 1}` : ""}
                        </div>
                      )}
                    </div>
                  </div>

                  {!isPassiveSession && <div className="flex items-center justify-end gap-3">
                    {isAvailable ? (
                      <button
                        onClick={() => handleAction("book", slot)}
                        disabled={
                          busySlot === slot.id ||
                          userBookingsToday >= MAX_BOOKINGS_PER_DAY
                        }
                        className="btn-primary text-xs flex items-center gap-2 py-2.5 px-5 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {busySlot === slot.id
                          ? "Reserving..."
                          : userBookingsToday >= MAX_BOOKINGS_PER_DAY
                            ? "Daily limit reached"
                            : "Reserve Slot"}
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    ) : isMine && slot.status === "booked" ? (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            setCheckInSlotId(slot.id);
                            setCheckInPin("");
                          }}
                          disabled={!canCheckIn || busySlot === slot.id}
                          className="btn-primary text-xs py-2.5 px-4 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {busySlot === slot.id
                            ? "Checking in..."
                            : canCheckIn
                              ? "Check In Now"
                              : checkInExpired
                                ? "Check-in expired"
                                : `Opens at ${formatTime(slot.startAt)}`}
                        </button>
                        {start.getTime() > clock && (
                          <button
                            onClick={() => handleAction("cancel", slot)}
                            disabled={busySlot === slot.id}
                            className="btn-secondary text-xs py-2.5 px-4 text-red-300 border-red-500/20 hover:bg-red-500/10 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    ) : isMine && slot.status === "checked_in" ? (
                      <span className="text-xs font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3.5 py-2 rounded-lg">
                        Checked In Successfully ✓
                      </span>
                    ) : slot.status === "booked" && !isMine && !slot.waitlistClosed ? (
                      <button
                        onClick={() => handleAction("waitlist", slot)}
                        disabled={
                          isWaitlisted ||
                          userBookingsToday >= MAX_BOOKINGS_PER_DAY ||
                          busySlot === slot.id
                        }
                        className="btn-secondary text-xs py-2.5 px-4 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {busySlot === slot.id
                          ? "Joining..."
                          : isWaitlisted
                            ? `Waitlist #${waitlistIndex + 1}`
                            : userBookingsToday >= MAX_BOOKINGS_PER_DAY
                              ? "Daily limit reached"
                              : "Join waitlist"}
                      </button>
                    ) : (
                      <span className="px-3 py-2 text-xs font-medium text-frost/40">
                        {slot.status === "booked" ? "Waitlist closed" : "Session closed"}
                      </span>
                    )}
                  </div>}
                </motion.div>
              );
            })}

            {filteredSlots.length === 0 && (
              <div className="glass rounded-2xl p-12 text-center border border-white/10 space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center mx-auto text-ice-blue">
                  <Calendar className="w-6 h-6" />
                </div>
                <h4 className="font-display font-bold text-base text-frost">
                  {slotFilter === "mine"
                    ? "No reservations yet"
                    : slotFilter === "available"
                      ? "No open sessions in this window"
                      : "No sessions scheduled"}
                </h4>
                <p className="text-xs text-frost/60 max-w-sm mx-auto">
                  {slotFilter === "mine"
                    ? "Reserve a session and it will appear here with your check-in PIN."
                    : "Try switching geyser blocks or check back in a moment."}
                </p>
                {slotFilter === "mine" && (
                  <button
                    onClick={() => setSlotFilter("available")}
                    className="btn-secondary text-xs py-2 px-4 inline-flex items-center gap-1.5 mt-2"
                  >
                    Find an available session <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Guidelines Banner */}
          <div className="mt-8 glass rounded-2xl p-5 border border-white/10 flex items-start gap-4 text-xs text-frost/70">
            <div className="w-9 h-9 rounded-xl bg-ice-blue/10 border border-ice-blue/20 flex items-center justify-center text-ice-blue flex-shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <div className="font-bold text-frost">Important Residence Guidelines</div>
              <p className="leading-relaxed">
                Each resident can reserve up to {MAX_BOOKINGS_PER_DAY} sessions per day. Check in within {CHECK_IN_GRACE_MINUTES} minutes or the first waitlisted resident gets a {WAITLIST_CHECK_IN_MINUTES}-minute check-in offer; after that, the session closes. Keep the {REHEAT_COOLDOWN_MINUTES}-minute reheating gap between sessions.
              </p>
              <p className="text-[11px] text-frost/50 pt-1">
                {currentGeyser?.location} · Schedule refreshes automatically every 15 seconds
              </p>
            </div>
          </div>
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer className="pt-12 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-6 text-xs text-frost/60">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-lg bg-ice-blue flex items-center justify-center text-deep-navy font-bold">
              TS
            </div>
            <span className="font-display font-bold text-frost">ThermoSync</span>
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
