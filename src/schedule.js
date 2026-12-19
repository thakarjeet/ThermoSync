export const SLOT_DURATION_MINUTES = 20;
export const REHEAT_COOLDOWN_MINUTES = 2;
export const UPCOMING_WINDOW_SIZE = 10;
export const CLEANING_BREAK_DURATION_MINUTES = 30;
export const CLEANING_BREAK_TARGETS = [
  { name: "Morning", minuteOfDay: 10 * 60 },
  { name: "Afternoon", minuteOfDay: 15 * 60 }
];

export function getCleaningBreaks(slots, geyserId = null) {
  const candidates = slots.filter((slot) => !geyserId || slot.geyserId === geyserId);
  const byBreak = new Map();

  for (const slot of candidates) {
    if (slot.status !== "cleaning") continue;
    if (!slot.cleaningBreakStartAt || !slot.cleaningBreakEndAt) continue;
    const key = `${slot.cleaningBreakStartAt}-${slot.cleaningBreakEndAt}`;
    if (!byBreak.has(key)) {
      byBreak.set(key, {
        startAt: slot.cleaningBreakStartAt,
        endAt: slot.cleaningBreakEndAt
      });
    }
  }

  return [...byBreak.values()].sort(
    (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
  );
}

function applyCleaningBreaks(slots) {
  const geyserGroups = new Map();
  for (const slot of slots) {
    if (!geyserGroups.has(slot.geyserId)) geyserGroups.set(slot.geyserId, []);
    geyserGroups.get(slot.geyserId).push(slot);
  }

  for (const geyserSlots of geyserGroups.values()) {
    const ordered = [...geyserSlots].sort(
      (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
    );

    for (const target of CLEANING_BREAK_TARGETS) {
      let nearest = null;
      for (const slot of ordered) {
        const end = new Date(slot.endAt);
        const targetTime = new Date(slot.startAt);
        targetTime.setHours(
          Math.floor(target.minuteOfDay / 60),
          target.minuteOfDay % 60,
          0,
          0
        );
        const distance = Math.abs(end.getTime() - targetTime.getTime());
        if (!nearest || distance < nearest.distance) {
          nearest = { end, distance };
        }
      }

      if (!nearest) continue;
      const startAt = nearest.end;
      const endAt = new Date(
        startAt.getTime() + CLEANING_BREAK_DURATION_MINUTES * 60 * 1000
      );

      for (const slot of ordered) {
        const slotStart = new Date(slot.startAt).getTime();
        const slotEnd = new Date(slot.endAt).getTime();
        if (slotStart < endAt.getTime() && slotEnd > startAt.getTime()) {
          slot.status = "cleaning";
          slot.cleaningBreakStartAt = startAt.toISOString();
          slot.cleaningBreakEndAt = endAt.toISOString();
        }
      }
    }
  }
}

export function generateDailySlots(date, geysers, savedSlots = []) {
  const scheduleDate = new Date(date);
  scheduleDate.setHours(0, 0, 0, 0);
  const savedById = new Map(
    savedSlots
      .filter((slot) => slot && typeof slot.id === "string")
      .map((slot) => [slot.id, slot])
  );
  const slots = [];

  const activeWindows = [
    { startMinute: 0, endMinute: 60 },
    { startMinute: 5 * 60, endMinute: 24 * 60 }
  ];

  for (const geyser of geysers) {
    for (const window of activeWindows) {
      const stepMinutes = SLOT_DURATION_MINUTES + REHEAT_COOLDOWN_MINUTES;
      for (
        let minuteOfDay = window.startMinute;
        minuteOfDay + SLOT_DURATION_MINUTES <= window.endMinute;
        minuteOfDay += stepMinutes
      ) {
        const start = new Date(scheduleDate);
        start.setHours(Math.floor(minuteOfDay / 60), minuteOfDay % 60, 0, 0);
        const end = new Date(start.getTime() + SLOT_DURATION_MINUTES * 60 * 1000);
        const id = `${geyser.id}-${start.getTime()}`;
        const freshSlot = {
          id,
          geyserId: geyser.id,
          startAt: start.toISOString(),
          endAt: end.toISOString(),
          status: "available",
          bookingCode: null,
          bookedAt: null,
          checkInDeadline: null,
          waitlist: [],
          waitlistClosed: false,
          bookingHistory: []
        };

        const savedSlot = savedById.get(id);
        slots.push(
          savedSlot
            ? {
                ...freshSlot,
                status: savedSlot.status ?? freshSlot.status,
                bookingCode: savedSlot.bookingCode ?? freshSlot.bookingCode,
                bookedAt: savedSlot.bookedAt ?? freshSlot.bookedAt,
                checkInDeadline: savedSlot.checkInDeadline ?? freshSlot.checkInDeadline,
                studentId: savedSlot.studentId,
                waitlist: savedSlot.waitlist ?? freshSlot.waitlist,
                waitlistClosed: savedSlot.waitlistClosed ?? freshSlot.waitlistClosed,
                bookingHistory: savedSlot.bookingHistory ?? freshSlot.bookingHistory
              }
            : freshSlot
        );
      }
    }
  }

  applyCleaningBreaks(slots);
  return slots;
}

export function getUpcomingWindow(slots, now, limit = UPCOMING_WINDOW_SIZE) {
  return slots
    .filter((slot) => new Date(slot.endAt).getTime() > now)
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime())
    .slice(0, limit);
}
