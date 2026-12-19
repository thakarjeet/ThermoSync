import { CircleAlert, CircleCheck } from "lucide-react";
import { formatTime } from "../engine.js";

export function CheckInDialog({ slot, bathroom, pin, onPin, error, busy, onSubmit, onClose }) {
  return (
    <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="ci-title" onSubmit={onSubmit}>
        <h3 id="ci-title">Confirm your check-in</h3>
        <p className="sub">{bathroom?.name} · {formatTime(slot.startAt)} – {formatTime(slot.endAt)}. Enter the 6-character PIN from your reservation.</p>
        <input className="pin-input" value={pin} onChange={(e) => onPin(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
          placeholder="ABC123" maxLength={6} autoFocus autoComplete="one-time-code" spellCheck="false" aria-label="Check-in PIN" />
        {error && <p className="err" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={pin.length !== 6 || busy}>{busy ? "Verifying…" : "Verify PIN"}</button>
        </div>
      </form>
    </div>
  );
}

export function Toasts({ toasts, onDismiss }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind === "error" ? "err" : "ok"}`} role={t.kind === "error" ? "alert" : "status"}>
          {t.kind === "error" ? <CircleAlert size={18} /> : <CircleCheck size={18} />}
          <span>{t.text}</span>
          <button onClick={() => onDismiss(t.id)} aria-label="Dismiss">×</button>
        </div>
      ))}
    </div>
  );
}
