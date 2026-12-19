export const CHECK_IN_GRACE_MINUTES = 3;
export const WAITLIST_CHECK_IN_MINUTES = 2;
export const MAX_BOOKINGS_PER_DAY = 2;
export const SLOT_MINUTES = 20;
export const REHEAT_COOLDOWN_MINUTES_VALUE = 2;

export const STATE_LABEL = {
  in_use: "In use now",
  held: "Awaiting check-in",
  running: "Session in progress",
  cleaning: "Cleaning break",
  idle: "Ready",
  closed: "Closed for today"
};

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

export function formatCountdown(milliseconds) {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

export function relativeTime(milliseconds) {
  const minutes = Math.round(milliseconds / 60_000);
  if (milliseconds < 60_000) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function quietestSlot(slots, bathroomId, now, horizonMs = 4 * 3_600_000) {
  const list = slots
    .filter((slot) => slot.bathroomId === bathroomId)
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt));
  let best = null;
  list.forEach((slot, index) => {
    const start = new Date(slot.startAt).getTime();
    if (slot.status !== "available" || start <= now || start > now + horizonMs) return;
    const nearby = list.slice(Math.max(0, index - 2), index + 3).filter((item) => item !== slot);
    const busy = nearby.filter((item) => item.status !== "available").length;
    const score = busy * 10 + (slot.waitlistCount || 0);
    if (!best || score < best.score) best = { slot, busy, nearby: nearby.length, score };
  });
  return best;
}

export function nextAvailable(slots, bathroomId, now, excludeId = null) {
  return slots
    .filter((slot) =>
      slot.bathroomId === bathroomId &&
      slot.status === "available" &&
      slot.id !== excludeId &&
      new Date(slot.startAt).getTime() > now
    )
    .sort((a, b) => new Date(a.startAt) - new Date(b.startAt))[0];
}

export function downloadCalendarEvent(slot, bathroom) {
  const stamp = (value) => new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ThermoSync//EN",
    "BEGIN:VEVENT",
    `UID:${slot.id}@thermosync`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(slot.startAt)}`,
    `DTEND:${stamp(slot.endAt)}`,
    `SUMMARY:Hot water - ${bathroom?.name || "Bathroom"}`,
    `LOCATION:${bathroom?.location || ""}`,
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
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
