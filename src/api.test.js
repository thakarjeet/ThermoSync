import assert from "node:assert/strict";
import test from "node:test";
import { apiRequest, getServerNow, resetServerClock, ApiError } from "./api.js";

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  resetServerClock();
});

test("apiRequest sends JSON and bearer credentials, then tracks server time", async () => {
  const serverTime = new Date(Date.now() + 60_000).toISOString();
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      status: 200,
      ok: true,
      headers: new Headers({ ETag: '"3"' }),
      json: async () => ({ result: "ok", serverTime })
    };
  };

  const result = await apiRequest("/api/org/login", {
    method: "POST",
    token: "organizer-token",
    body: { email: "warden@example.test" }
  });

  assert.equal(result.result, "ok");
  assert.equal(result.etag, '"3"');
  assert.equal(request.url, "/api/org/login");
  assert.equal(request.options.headers.get("Authorization"), "Bearer organizer-token");
  assert.equal(request.options.headers.get("Content-Type"), "application/json");
  assert.deepEqual(JSON.parse(request.options.body), { email: "warden@example.test" });
  assert.ok(getServerNow() > Date.now() + 55_000);
});

test("apiRequest preserves cached data for 304 responses", async () => {
  globalThis.fetch = async () => ({
    status: 304,
    ok: false,
    headers: new Headers({ ETag: '"3"' }),
    json: async () => {
      throw new Error("304 has no body");
    }
  });
  assert.deepEqual(await apiRequest("/api/bathrooms/a/slots"), {
    notModified: true,
    etag: '"3"'
  });
});

test("apiRequest exposes structured server errors", async () => {
  globalThis.fetch = async () => ({
    status: 409,
    ok: false,
    headers: new Headers(),
    json: async () => ({ message: "Already booked.", code: "conflict" })
  });
  await assert.rejects(
    apiRequest("/api/bathrooms/a/slots/x/book"),
    (error) => error instanceof ApiError
      && error.status === 409
      && error.code === "conflict"
      && error.message === "Already booked."
  );
});
