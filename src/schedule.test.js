import assert from "node:assert/strict";
import test from "node:test";
import {
  generateDailySlots,
  getUpcomingWindow,
  REHEAT_COOLDOWN_MINUTES,
  SLOT_DURATION_MINUTES,
  UPCOMING_WINDOW_SIZE
} from "./schedule.js";
import { getCleaningBreaks } from "./schedule.js";

const geysers = [
  { id: "wing-a" },
  { id: "wing-b" }
];

test("generates 53 sessions per geyser with 20-minute sessions and a 2-minute cooldown", () => {
  const slots = generateDailySlots(new Date(2026, 11, 17, 12), geysers);

  assert.equal(slots.length, 106);
  for (const geyser of geysers) {
    const geyserSlots = slots.filter((slot) => slot.geyserId === geyser.id);
    assert.equal(geyserSlots.length, 53);
    assert.ok(
      geyserSlots.every(
        (slot) =>
          new Date(slot.endAt).getTime() - new Date(slot.startAt).getTime() ===
          SLOT_DURATION_MINUTES * 60 * 1000
      )
    );

    for (let index = 1; index < geyserSlots.length; index += 1) {
      const previousEnd = new Date(geyserSlots[index - 1].endAt).getTime();
      const currentStart = new Date(geyserSlots[index].startAt).getTime();
      const gapMinutes = (currentStart - previousEnd) / (60 * 1000);
      assert.ok(gapMinutes >= REHEAT_COOLDOWN_MINUTES);
    }
  }
});

test("starts each active window at midnight and 5 AM and skips quiet hours", () => {
  const slots = generateDailySlots(new Date(2026, 11, 17, 12), geysers);
  const firstGeyser = slots.filter((slot) => slot.geyserId === "wing-a");
  const localStartTimes = firstGeyser.map((slot) => {
    const start = new Date(slot.startAt);
    return `${start.getHours()}:${start.getMinutes()}`;
  });

  assert.equal(localStartTimes[0], "0:0");
  assert.equal(localStartTimes[1], "0:22");
  assert.equal(localStartTimes[2], "5:0");
  assert.equal(localStartTimes.at(-1), "23:20");
  assert.ok(
    firstGeyser.every((slot) => {
      const hour = new Date(slot.startAt).getHours();
      return hour < 1 || hour >= 5;
    })
  );
});

test("preserves today's existing reservation while adding the full schedule", () => {
  const date = new Date(2026, 11, 17, 12);
  const existing = generateDailySlots(date, geysers)[0];
  const booked = {
    ...existing,
    endAt: new Date(new Date(existing.startAt).getTime() + 10 * 60 * 1000).toISOString(),
    status: "booked",
    bookingCode: "ABC123",
    checkInDeadline: "2026-12-17T00:03:00.000Z"
  };

  const refreshed = generateDailySlots(date, geysers, [booked]);
  const preserved = refreshed.find((slot) => slot.id === booked.id);

  assert.equal(refreshed.length, 106);
  assert.equal(preserved.status, "booked");
  assert.equal(preserved.bookingCode, "ABC123");
  assert.equal(
    new Date(preserved.endAt).getTime() - new Date(preserved.startAt).getTime(),
    SLOT_DURATION_MINUTES * 60 * 1000
  );
});

test("shows ten upcoming sessions and advances the window after the first ends", () => {
  const date = new Date(2026, 11, 17, 12);
  const slots = generateDailySlots(date, [geysers[0]]);
  const firstTen = getUpcomingWindow(slots, new Date(slots[0].startAt).getTime());
  const afterFirstEnds = getUpcomingWindow(slots, new Date(slots[0].endAt).getTime());

  assert.equal(firstTen.length, UPCOMING_WINDOW_SIZE);
  assert.equal(firstTen[0].id, slots[0].id);
  assert.equal(afterFirstEnds.length, UPCOMING_WINDOW_SIZE);
  assert.equal(afterFirstEnds[0].id, slots[1].id);
  assert.equal(afterFirstEnds.at(-1).id, slots[10].id);
});

test("adds two 30-minute cleaning breaks near 10 AM and 3 PM", () => {
  const date = new Date(2026, 11, 17, 12);
  const slots = generateDailySlots(date, [geysers[0]]);
  const breaks = getCleaningBreaks(slots, geysers[0].id);

  assert.equal(breaks.length, 2);

  for (const breakItem of breaks) {
    const start = new Date(breakItem.startAt);
    const end = new Date(breakItem.endAt);
    assert.equal((end - start) / 60000, 30);
  }

  const morning = breaks[0];
  const afternoon = breaks[1];
  assert.equal(new Date(morning.startAt).getHours(), 10);
  assert.equal(new Date(afternoon.startAt).getHours(), 14);
  assert.equal(
    slots.filter((slot) => slot.status === "cleaning").length,
    4
  );
});
