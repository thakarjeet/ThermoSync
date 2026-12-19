import { generateDailySlots, REHEAT_COOLDOWN_MINUTES } from "./schedule.js";

export const STORAGE_KEY = "thermosync-slots-v2";
export const OWNED_BOOKINGS_KEY = "thermosync-my-bookings-v2";
export const PERSONAL_ACTIVITY_KEY = "thermosync-personal-activity-v1";
export const RESIDENT_ID_KEY = "thermosync-resident-id-v1";
const LEGACY_STORAGE_KEY = "thermasync-slots-v2";
const LEGACY_OWNED_BOOKINGS_KEY = "thermasync-my-bookings-v2";
const LEGACY_RESIDENT_ID_KEY = "thermasync-resident-id-v1";
export const API_BASE = (import.meta.env?.VITE_API_BASE || "").replace(/\/$/, "");
export const CHECK_IN_GRACE_MINUTES = 3;
export const WAITLIST_CHECK_IN_MINUTES = 2;
export const MAX_BOOKINGS_PER_DAY = 2;

export const GEYSERS = [
  { id: "wing-a", name: "North Wing", location: "Block A · Ground floor", temp: 68 },
  { id: "wing-b", name: "South Wing", location: "Block B · Ground floor", temp: 72 }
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

export function loadSlots() {
  let savedSlots = [];
  try {
    const saved = JSON.parse(getMigratedStorageValue(STORAGE_KEY, LEGACY_STORAGE_KEY));
    if (Array.isArray(saved)) savedSlots = saved;
  } catch (error) {
    console.warn("Could not read the saved demo schedule; generating today's schedule.", error);
  }
  return generateDailySlots(new Date(), GEYSERS, savedSlots);
}

export function loadOwnedBookings() {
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

export function loadPersonalActivity() {
  try {
    const saved = JSON.parse(getMigratedStorageValue(PERSONAL_ACTIVITY_KEY, ""));
    return Array.isArray(saved) ? saved : [];
  } catch (error) {
    console.warn("Could not read personal activity.", error);
  }
  return [];
}

export function mergePersonalActivity(existing, slots, residentId) {
  const byKey = new Map(
    existing
      .filter((entry) => entry && entry.studentId === residentId)
      .map((entry) => [`${entry.sessionDate}-${entry.bookedAt}-${entry.slotStartAt}`, entry])
  );
  for (const slot of slots) {
    for (const booking of slot.bookingHistory || []) {
      if (booking.studentId !== residentId) continue;
      const entry = {
        studentId: residentId,
        sessionDate: booking.sessionDate || localDateKey(booking.bookedAt),
        bookedAt: booking.bookedAt,
        slotStartAt: slot.startAt,
        geyserId: slot.geyserId
      };
      byKey.set(
        `${entry.sessionDate}-${entry.bookedAt}-${entry.slotStartAt}`,
        entry
      );
    }
  }
  return [...byKey.values()].sort(
    (a, b) => new Date(a.bookedAt) - new Date(b.bookedAt)
  );
}

export function loadResidentId() {
  let residentId = getMigratedStorageValue(RESIDENT_ID_KEY, LEGACY_RESIDENT_ID_KEY);
  if (!residentId) {
    residentId = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : generateBookingCode() + Date.now().toString(36);
    localStorage.setItem(RESIDENT_ID_KEY, residentId);
  }
  return residentId;
}

export function formatTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

export function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric"
  }).format(value);
}

export function formatTodayDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric"
  }).format(value);
}

export function generateBookingCode() {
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

export function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function dailyBookingCount(slots, residentId, sessionDate) {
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

export function recordLocalBooking(slot, residentId, now) {
  slot.bookingHistory = [
    ...(slot.bookingHistory || []),
    {
      studentId: residentId,
      bookedAt: now.toISOString(),
      sessionDate: localDateKey(slot.startAt)
    }
  ];
}

export function promoteLocalWaitlist(slot, slots, now, checkInDeadline) {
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

export function expireLocalSlots(slots, nowMs) {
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

export function applyLocalAction(action, currentSlots, slotId, bookingCode, residentId) {
  const nowMs = Date.now();
  const nextSlots = expireLocalSlots(currentSlots, nowMs).map((slot) => ({ ...slot }));
  const target = nextSlots.find((item) => item.id === slotId);

  if (action === "expire") {
    return { slots: nextSlots, message: "Sessions refreshed." };
  }
  if (!target && action !== "seed" && action !== "reset") {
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

  if (action === "reset") {
    return { slots: generateDailySlots(new Date(), GEYSERS, []), message: "Demo data cleared. Every session is available again." };
  }
  if (action === "seed") {
    let working = nextSlots;
    let booked = 0;
    const pool = working
      .filter((s) => s.status === "available" && new Date(s.startAt).getTime() > nowMs)
      .sort((a, b) => new Date(a.startAt) - new Date(b.startAt))
      .slice(0, 26)
      .sort(() => Math.random() - 0.5);
    for (const candidate of pool) {
      if (booked >= 10) break;
      try {
        working = applyLocalAction("book", working, candidate.id, null, `demo-resident-${Math.floor(booked / 2) + 1}`).slots;
        booked += 1;
      } catch {
        /* gap or limit conflict: try the next slot */
      }
    }
    return { slots: working, message: `Seeded ${booked} reservations from other residents.` };
  }

  throw new Error("Unknown action.");
}

export async function postAction(action, slots, slotId, bookingCode, studentId) {
  let response;
  try {
    response = await fetch(`${API_BASE}/api/${action}`, {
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

export async function fetchHealth() {
  const response = await fetch(`${API_BASE}/api/health`);
  if (!response.ok) throw new Error(`Health check returned HTTP ${response.status}`);
  return response.json();
}

/* ---------- derived data used by the UI ---------- */

export function formatClock(value) {
  return formatTime(value);
}

export function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function isOwned(slot, ownedBookings) {
  return (
    Boolean(ownedBookings[slot.id]) &&
    ownedBookings[slot.id] === slot.bookingCode &&
    (slot.status === "booked" || slot.status === "checked_in")
  );
}

export function waitlistPosition(slot, residentId) {
  return (slot.waitlist || []).findIndex((entry) => entry.studentId === residentId);
}

/** What is the geyser doing right now? */
export function geyserState(slots, geyserId, now) {
  const mine = slots
    .filter((s) => s.geyserId === geyserId)
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  const current = mine.find((s) => new Date(s.startAt) <= now && now < new Date(s.endAt));
  const next = mine.find((s) => new Date(s.startAt) > now);
  if (current) {
    if (current.status === "cleaning") {
      return {
        kind: "cleaning",
        slot: current,
        next,
        until: new Date(current.endAt).getTime(),
        total: new Date(current.endAt) - new Date(current.startAt),
        elapsed: now - new Date(current.startAt)
      };
    }
    const used = current.status === "checked_in";
    const waiting = current.status === "booked";
    return {
      kind: used ? "in_use" : waiting ? "held" : "running",
      slot: current,
      next,
      until: new Date(current.endAt).getTime(),
      total: new Date(current.endAt) - new Date(current.startAt),
      elapsed: now - new Date(current.startAt)
    };
  }
  return {
    kind: next ? "idle" : "closed",
    slot: null,
    next,
    until: next ? new Date(next.startAt).getTime() : null,
    total: 0,
    elapsed: 0
  };
}

/** Booked share of sessions for each hour of the day (one geyser). */
export function demandByHour(slots, geyserId) {
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, total: 0, taken: 0 }));
  for (const slot of slots) {
    if (slot.geyserId !== geyserId) continue;
    const bucket = hours[new Date(slot.startAt).getHours()];
    bucket.total += 1;
    if (slot.status !== "available") bucket.taken += 1;
  }
  return hours;
}

export function geyserStats(slots, geyserId, now) {
  const list = slots.filter((s) => s.geyserId === geyserId);
  const future = list.filter((s) => new Date(s.startAt).getTime() > now);
  const open = future.filter((s) => s.status === "available").length;
  const reserved = list.filter((s) => ["booked", "checked_in", "completed", "missed"].includes(s.status)).length;
  const missed = list.filter((s) => s.status === "missed").length;
  const held = list.filter((s) => ["checked_in", "completed", "missed"].includes(s.status)).length;
  const waiting = list.reduce((sum, s) => sum + (s.waitlist?.length || 0), 0);
  return {
    open,
    reserved,
    waiting,
    utilisation: list.length ? Math.round((reserved / list.length) * 100) : 0,
    noShowRate: held ? Math.round((missed / held) * 100) : 0
  };
}

/** The calmest bookable session: few neighbours booked, nobody queueing. */
export function quietestSlot(slots, geyserId, now, horizonMs = 4 * 3600000) {
  const list = slots
    .filter((s) => s.geyserId === geyserId)
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  let best = null;
  list.forEach((slot, index) => {
    const startMs = new Date(slot.startAt).getTime();
    if (slot.status !== "available" || startMs <= now || startMs > now + horizonMs) return;
    const near = list.slice(Math.max(0, index - 2), index + 3).filter((s) => s !== slot);
    const busy = near.filter((s) => s.status !== "available").length;
    const score = busy * 10 + (slot.waitlist?.length || 0);
    if (!best || score < best.score) best = { slot, busy, nearby: near.length, score };
  });
  return best;
}

export function nextAvailable(slots, geyserId, now, excludeId = null) {
  return slots
    .filter((s) => s.geyserId === geyserId && s.status === "available" && s.id !== excludeId && new Date(s.startAt).getTime() > now)
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt))[0];
}

/** Download a reservation as a calendar event (.ics). */
export function downloadCalendarEvent(slot, geyser) {
  const stamp = (v) => new Date(v).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ThermoSync//EN",
    "BEGIN:VEVENT",
    `UID:${slot.id}@thermosync`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(slot.startAt)}`,
    `DTEND:${stamp(slot.endAt)}`,
    `SUMMARY:Hot water - ${geyser?.name || "Geyser"}`,
    `LOCATION:${geyser?.location || ""}`,
    `DESCRIPTION:Check-in PIN ${slot.bookingCode || ""}. Check in within ${CHECK_IN_GRACE_MINUTES} minutes of the start.`,
    "BEGIN:VALARM",
    "TRIGGER:-PT10M",
    "ACTION:DISPLAY",
    "DESCRIPTION:Hot-water session in 10 minutes",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR"
  ];
  const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/calendar" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "thermosync-session.ics";
  link.click();
  URL.revokeObjectURL(url);
}

export const STATE_LABEL = {
  in_use: "In use now",
  held: "Awaiting check-in",
  running: "Unreserved window",
  cleaning: "Cleaning break",
  idle: "Ready",
  closed: "Closed for today"
};

export function relativeTime(ms) {
  const minutes = Math.round(ms / 60000);
  if (ms < 60000) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export { SLOT_DURATION_MINUTES as SLOT_MINUTES, REHEAT_COOLDOWN_MINUTES as REHEAT_COOLDOWN_MINUTES_VALUE } from "./schedule.js";
