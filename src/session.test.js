import assert from "node:assert/strict";
import test from "node:test";
import {
  clearOrganizerSession,
  clearLegacyResidentData,
  getOrganizerSession,
  getRole,
  saveOrganizerSession,
  sessionCredential,
  setRole
} from "./session.js";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
}

test.beforeEach(() => {
  globalThis.localStorage = memoryStorage();
});

test("role selection accepts only supported roles", () => {
  setRole("organizer");
  assert.equal(getRole(), "organizer");
  setRole("unexpected");
  assert.equal(getRole(), null);
});

test("organizer credentials persist and can be cleared", () => {
  const session = {
    organizerId: "o_123",
    token: "signed-token",
    college: { id: "c_123", name: "North College" }
  };
  assert.equal(saveOrganizerSession(session), true);
  assert.deepEqual(getOrganizerSession(), session);
  assert.equal(sessionCredential(session), "o_123.signed-token");
  clearOrganizerSession();
  assert.equal(getOrganizerSession(), null);
});

test("corrupt session data is removed without breaking app startup", () => {
  localStorage.setItem("thermosync-organizer-v3", "{");
  assert.equal(getOrganizerSession(), null);
  assert.equal(localStorage.getItem("thermosync-organizer-v3"), null);
});

test("legacy resident caches are removed when v3 starts", () => {
  localStorage.setItem("thermosync-slots-v2", "[]");
  localStorage.setItem("thermasync-resident-id-v1", "old-id");
  assert.equal(clearLegacyResidentData(), true);
  assert.equal(localStorage.getItem("thermosync-slots-v2"), null);
  assert.equal(localStorage.getItem("thermasync-resident-id-v1"), null);
});
