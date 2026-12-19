export const UPCOMING_WINDOW_SIZE = 10;

export function getCleaningBreaks(slots, bathroomId = null) {
  const breaks = new Map();
  for (const slot of slots) {
    if (bathroomId && slot.bathroomId !== bathroomId) continue;
    if (slot.status !== "cleaning" || !slot.cleaningBreakStartAt || !slot.cleaningBreakEndAt) continue;
    const key = `${slot.cleaningBreakStartAt}-${slot.cleaningBreakEndAt}`;
    if (!breaks.has(key)) {
      breaks.set(key, {
        startAt: slot.cleaningBreakStartAt,
        endAt: slot.cleaningBreakEndAt
      });
    }
  }
  return [...breaks.values()].sort(
    (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
  );
}

export function getUpcomingWindow(slots, now, limit = UPCOMING_WINDOW_SIZE) {
  return slots
    .filter((slot) => new Date(slot.endAt).getTime() > now)
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime())
    .slice(0, limit);
}
