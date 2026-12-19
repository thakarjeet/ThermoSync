import { useState } from "react";
import { RotateCcw, Sparkles } from "lucide-react";
import { apiRequest } from "../../api.js";

export default function DemoLab({ token, onRefresh }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function run(action) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const result = await apiRequest(`/api/demo/${action}`, {
        method: "POST",
        token
      });
      setMessage(result.message);
      await onRefresh();
    } catch (requestError) {
      setError(requestError.message || "The demo action couldn't be completed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="demo-lab-view">
      <article className="card">
        <p className="eyebrow"><Sparkles size={13} className="inl" /> Demo tools</p>
        <h2 className="h2">A safe place to explore</h2>
        <p className="sub">
          These controls affect only Demo University. They never change another college's schedules or reservations.
        </p>
        <div className="row demo-lab-actions">
          <button className="btn primary" disabled={busy} onClick={() => run("seed")}>
            <Sparkles size={15} /> {busy ? "Working…" : "Simulate a busy day"}
          </button>
          <button className="btn danger" disabled={busy} onClick={() => run("reset")}>
            <RotateCcw size={15} /> Reset demo reservations
          </button>
        </div>
        {message && <p className="demo-lab-message" role="status">{message}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </article>
    </section>
  );
}
