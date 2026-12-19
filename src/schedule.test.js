import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getCleaningBreaks, getUpcomingWindow, UPCOMING_WINDOW_SIZE } from "./schedule.js";

const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../backend/tests/fixtures/schedule_golden.json", import.meta.url)),
    "utf8"
  )
);

test("the upcoming window advances as the server schedule ends", () => {
  const firstSlot = golden.slots[0];
  const firstTen = getUpcomingWindow(golden.slots, new Date(firstSlot.startAt).getTime());
  const afterFirstEnds = getUpcomingWindow(golden.slots, new Date(firstSlot.endAt).getTime());

  assert.equal(firstTen.length, UPCOMING_WINDOW_SIZE);
  assert.equal(firstTen[0].id, firstSlot.id);
  assert.equal(afterFirstEnds[0].id, golden.slots[1].id);
  assert.equal(afterFirstEnds.at(-1).id, golden.slots[10].id);
});

test("cleaning-break display groups server-generated slots", () => {
  const breaks = getCleaningBreaks(golden.slots, golden.bathroomId);

  assert.equal(breaks.length, 2);
  for (const breakItem of breaks) {
    assert.equal(
      (new Date(breakItem.endAt) - new Date(breakItem.startAt)) / 60_000,
      30
    );
  }
  assert.equal(getCleaningBreaks(golden.slots, "another-bathroom").length, 0);
});
