import { useState } from "react";
import { ArrowLeft, ArrowRight, ShieldCheck } from "lucide-react";
import { apiRequest } from "../../api.js";
import { saveOrganizerSession } from "../../session.js";

function detectedTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export default function OrgAuth({ onAuthenticated, onSwitchRole }) {
  const [mode, setMode] = useState("signup");
  const [form, setForm] = useState({
    email: "",
    password: "",
    collegeName: "",
    city: "",
    timeZone: detectedTimeZone(),
    inviteCode: ""
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function update(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
    setError("");
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const path = mode === "signup" ? "/api/org/signup" : "/api/org/login";
      const body = mode === "signup"
        ? form
        : { email: form.email, password: form.password };
      const result = await apiRequest(path, { method: "POST", body });
      const session = {
        organizerId: result.organizerId,
        token: result.token,
        college: result.college
      };
      saveOrganizerSession(session);
      onAuthenticated(session);
    } catch (requestError) {
      setError(requestError.message || "We couldn't complete that request.");
      if (requestError.code === "invite_required") {
        setMode("signup");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-screen">
      <section className="auth-card">
        <button className="text-link" onClick={onSwitchRole}>
          <ArrowLeft size={16} /> Switch role
        </button>
        <span className="auth-icon"><ShieldCheck size={24} /></span>
        <p className="eyebrow">Organizer access</p>
        <h1>{mode === "signup" ? "Set up your college" : "Welcome back"}</h1>
        <p className="sub">
          {mode === "signup"
            ? "Create a secure organizer account to publish your hostel schedule."
            : "Sign in to manage your college's hostel setup and insights."}
        </p>
        <div className="auth-switch" role="tablist" aria-label="Organizer account action">
          <button type="button" role="tab" aria-selected={mode === "signup"}
            className={mode === "signup" ? "active" : ""}
            onClick={() => { setMode("signup"); setError(""); }}>Sign up</button>
          <button type="button" role="tab" aria-selected={mode === "login"}
            className={mode === "login" ? "active" : ""}
            onClick={() => { setMode("login"); setError(""); }}>Log in</button>
        </div>
        <form className="form-grid" onSubmit={submit}>
          <label className="form-field">
            <span>Email address</span>
            <input type="email" autoComplete="email" required maxLength={254}
              value={form.email} onChange={(event) => update("email", event.target.value)} />
          </label>
          <label className="form-field">
            <span>Password</span>
            <input type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"}
              required minLength={8} maxLength={1024} value={form.password}
              onChange={(event) => update("password", event.target.value)} />
            {mode === "signup" && <small>Use at least 8 characters.</small>}
          </label>
          {mode === "signup" && (
            <>
              <label className="form-field">
                <span>College name</span>
                <input required minLength={3} maxLength={80} value={form.collegeName}
                  onChange={(event) => update("collegeName", event.target.value)} />
              </label>
              <label className="form-field">
                <span>City <small>Optional</small></span>
                <input maxLength={80} value={form.city}
                  onChange={(event) => update("city", event.target.value)} />
              </label>
              <label className="form-field">
                <span>College time zone</span>
                <input required maxLength={80} value={form.timeZone}
                  onChange={(event) => update("timeZone", event.target.value)} />
                <small>Detected from this device. Use an IANA zone such as Asia/Kolkata.</small>
              </label>
              {(form.inviteCode || error.toLowerCase().includes("invite code")) && (
                <label className="form-field">
                  <span>College invite code</span>
                  <input autoComplete="off" maxLength={8} value={form.inviteCode}
                    onChange={(event) => update("inviteCode", event.target.value.toUpperCase())} />
                  <small>Ask an existing organizer at your college for the code.</small>
                </label>
              )}
            </>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="btn primary auth-submit" type="submit" disabled={busy}>
            {busy ? "Please wait…" : mode === "signup" ? "Create organizer account" : "Log in"}
            {!busy && <ArrowRight size={16} />}
          </button>
        </form>
        <p className="auth-note">Organizer dashboards show totals and trends only, never residents' bookings or PINs.</p>
      </section>
    </main>
  );
}
