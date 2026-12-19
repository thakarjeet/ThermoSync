const ROLE_KEY = "thermosync-role-v3";
const ORGANIZER_KEY = "thermosync-organizer-v3";
const USER_KEY = "thermosync-user-v3";
const LEGACY_USER_KEYS = [
  "thermosync-slots-v2",
  "thermosync-my-bookings-v2",
  "thermosync-resident-id-v1",
  "thermosync-personal-activity-v1",
  "thermasync-slots-v2",
  "thermasync-my-bookings-v2",
  "thermasync-resident-id-v1",
  "thermasync-personal-activity-v1"
];

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    return false;
  }
  return true;
}

function readSession(key) {
  try {
    const value = read(key);
    if (!value) return null;
    const session = JSON.parse(value);
    return session && typeof session === "object" ? session : null;
  } catch {
    write(key, null);
    return null;
  }
}

export function getRole() {
  const role = read(ROLE_KEY);
  return role === "organizer" || role === "user" ? role : null;
}

export function setRole(role) {
  if (role !== "organizer" && role !== "user") {
    write(ROLE_KEY, null);
    return;
  }
  write(ROLE_KEY, role);
}

export function getOrganizerSession() {
  const session = readSession(ORGANIZER_KEY);
  return session?.organizerId && session?.token ? session : null;
}

export function sessionCredential(session) {
  const principalId = session?.organizerId || session?.userId;
  return principalId && session?.token ? `${principalId}.${session.token}` : "";
}

export function saveOrganizerSession(session) {
  return write(ORGANIZER_KEY, JSON.stringify(session));
}

export function clearOrganizerSession() {
  write(ORGANIZER_KEY, null);
}

export function getUserSession() {
  const session = readSession(USER_KEY);
  return session?.userId && session?.token ? session : null;
}

export function saveUserSession(session) {
  return write(USER_KEY, JSON.stringify(session));
}

export function clearUserSession() {
  write(USER_KEY, null);
}

export function clearLegacyResidentData() {
  try {
    for (const key of LEGACY_USER_KEYS) localStorage.removeItem(key);
  } catch {
    return false;
  }
  return true;
}
