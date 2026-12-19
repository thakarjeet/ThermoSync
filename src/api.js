const API_BASE = (import.meta.env?.VITE_API_BASE || "").replace(/\/$/, "");

let serverClockOffset = 0;

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");

  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal
  });

  if (response.status === 304) {
    return { notModified: true, etag: response.headers.get("ETag") };
  }

  let payload = {};
  try {
    payload = await response.json();
  } catch (error) {
    if (response.ok) throw new Error("The server returned an invalid response.");
  }

  if (!response.ok) {
    throw new ApiError(
      payload.message || `The request failed (${response.status}).`,
      response.status,
      payload.code || "request_failed"
    );
  }

  if (payload.serverTime) {
    const serverTime = Date.parse(payload.serverTime);
    if (Number.isFinite(serverTime)) serverClockOffset = serverTime - Date.now();
  }
  const etag = response.headers.get("ETag");
  return etag ? { ...payload, etag } : payload;
}

export function getServerNow() {
  return Date.now() + serverClockOffset;
}

export function resetServerClock() {
  serverClockOffset = 0;
}
