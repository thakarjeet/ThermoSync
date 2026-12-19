import { CalendarPlus, Check, ChevronRight, Clock, Copy, Droplets, Hourglass, Lightbulb, Moon, ShieldCheck, Sparkles, Timer } from "lucide-react";
import {
  CHECK_IN_GRACE_MINUTES, MAX_BOOKINGS_PER_DAY, REHEAT_COOLDOWN_MINUTES_VALUE, SLOT_MINUTES, WAITLIST_CHECK_IN_MINUTES,
  formatCountdown, formatTime, relativeTime, STATE_LABEL
} from "../engine.js";

/** One place that decides how a session looks and which actions it offers. */
export function describeSlot(slot, { now }) {
  const start = new Date(slot.startAt).getTime();
  const started = start <= now;
  const mine = Boolean(slot.mine);
  const pos = slot.myWaitlistPosition ? slot.myWaitlistPosition - 1 : -1;
  const deadline = slot.checkInDeadline ? new Date(slot.checkInDeadline).getTime() : null;
  const expired = deadline !== null && now > deadline;
  const d = { mine, pos, started, start, deadline, expired, passive: false, kind: "booked", label: "Reserved", chip: "ember" };
  const ended = new Date(slot.endAt).getTime() <= now;
  if (slot.status === "missed") return { ...d, passive: true, kind: "missed", label: "Missed", chip: "danger" };
  if (slot.status === "cleaning") return { ...d, passive: true, kind: "cleaning", label: "Cleaning break", chip: "ember" };
  if (slot.status === "completed" || ended) return { ...d, passive: true, kind: "done", label: "Ended", chip: "" };
  if (started && !mine) {
    const joinable = slot.status === "booked" && !slot.waitlistClosed && !expired;
    return { ...d, passive: !joinable, kind: "live", chip: "hot", label: slot.status === "checked_in" ? "In use" : "In progress" };
  }
  if (mine) return { ...d, kind: "mine", chip: "mine", label: slot.status === "checked_in" ? "You're in" : "Your slot" };
  if (slot.status === "available") return { ...d, kind: "free", chip: "free", label: "Open" };
  if (pos >= 0) return { ...d, kind: "booked", chip: "mine", label: `Waitlist #${pos + 1}` };
  return d;
}

export function Pin({ code, onCopy }) {
  return (
    <span className="pin" title="Your check-in PIN">
      {code}
      <button type="button" onClick={() => onCopy(code)} aria-label="Copy PIN"><Copy size={14} /></button>
    </span>
  );
}

export function LiveCard({ bathroom, state, now, smart, nextOpen, onBook, busy, limitReached, used }) {
  const left = state.until ? state.until - now : 0;
  const running = state.kind === "in_use" || state.kind === "held" || state.kind === "running" || state.kind === "cleaning";
  const progress = running
    ? Math.min(1, state.elapsed / state.total)
    : state.kind === "idle" ? 1 - Math.min(1, left / ((SLOT_MINUTES + REHEAT_COOLDOWN_MINUTES_VALUE) * 60000)) : 0;
  const R = 76;
  const C = 2 * Math.PI * R;
  const hot = state.kind === "in_use" || state.kind === "held";
  const headline = {
    in_use: "In use right now", held: "Reserved · awaiting check-in", running: "No reservation for this session",
    cleaning: "Cleaning Break !",
    idle: "Ready for the next session", closed: "Closed for today"
  }[state.kind];
  const reserve = (slot) => (
    <button className="btn primary sm" disabled={busy === slot.id || limitReached} onClick={() => onBook(slot)}>
      {limitReached ? "Daily limit reached" : busy === slot.id ? "Reserving…" : <>Reserve <ChevronRight size={15} /></>}
    </button>
  );
  return (
    <div className="hero-grid">
      <section className="card live" data-kind={state.kind} aria-label={`${bathroom.name} status`}>
        <div className="dial" role="timer" aria-label={`${formatCountdown(left)} remaining`}>
          <svg viewBox="0 0 176 176" aria-hidden="true">
            <defs>
              <linearGradient id="ringg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" style={{ stopColor: hot ? "var(--ember)" : "var(--accent)" }} />
                <stop offset="1" style={{ stopColor: hot ? "var(--hot)" : "var(--accent-2)" }} />
              </linearGradient>
            </defs>
            <circle className="track" cx="88" cy="88" r={R} fill="none" strokeWidth="11" />
            <circle className="arc" cx="88" cy="88" r={R} fill="none" strokeWidth="11" strokeLinecap="round"
              stroke="url(#ringg)" strokeDasharray={C} strokeDashoffset={C * (1 - progress)} />
          </svg>
          <div className="dial-center">
            <b>{state.until ? formatCountdown(left) : "--:--"}</b>
            <small>{running ? "left in session" : state.kind === "idle" ? "until next session" : "see you at 5 AM"}</small>
          </div>
        </div>
        <div className="live-meta">
          <div><p className="eyebrow">{bathroom.name} · {bathroom.location}</p><h2>{headline}</h2></div>
          <div className="facts">
            <span className={`chip ${hot ? "hot" : "free"} pulse`}>{STATE_LABEL[state.kind]}</span>
            <span className="chip"><Clock size={11} /> {SLOT_MINUTES} min</span>
            <span className="chip"><Droplets size={11} /> {REHEAT_COOLDOWN_MINUTES_VALUE} min reheat</span>
          </div>
          {Number.isFinite(bathroom.temp) && <span className="temp"><Droplets size={15} /> {bathroom.temp}°C · demo reading</span>}
          <div className={`bathroom-showcase ${hot ? "active" : ""}`} aria-label={`${bathroom.name} live bathroom showcase`}>
            <div className="bathroom-unit">
              <i className="bathroom-glow" />
              <i className="bathroom-tank" />
              <i className="bathroom-pipe" />
              <i className="bathroom-drop drop-1" />
              <i className="bathroom-drop drop-2" />
              <i className="bathroom-drop drop-3" />
            </div>
            <div className="bathroom-heat">
              <span />
              <span />
              <span />
            </div>
          </div>
          {state.next && <p className="sub" style={{ margin: 0 }}>Next session starts at <b className="mono">{formatTime(state.next.startAt)}</b></p>}
        </div>
      </section>

      <div className="rec-list">
        <div className="rec smart">
          <div className="rec-top"><span className="chip mine"><Sparkles size={11} /> Smart pick</span><Lightbulb size={16} className="faint" /></div>
          {smart ? (
            <>
              <div className="time">{formatTime(smart.slot.startAt)}</div>
              <p className="sub" style={{ margin: 0 }}>Quietest session in the next 4 hours — {smart.busy} of {smart.nearby} neighbouring sessions are booked.</p>
              {reserve(smart.slot)}
            </>
          ) : <p className="sub" style={{ margin: 0 }}>No open sessions remain today.</p>}
        </div>
        <div className="rec">
          <div className="rec-top"><span className="chip free"><Timer size={11} /> Next open</span><span className="muted" style={{ fontSize: 12 }}>{used}/{MAX_BOOKINGS_PER_DAY} used today</span></div>
          {nextOpen ? (
            <>
              <div className="time">{formatTime(nextOpen.startAt)}</div>
              <p className="sub" style={{ margin: 0 }}>Starts in {relativeTime(new Date(nextOpen.startAt) - now)}.</p>
              {reserve(nextOpen)}
            </>
          ) : <p className="sub" style={{ margin: 0 }}>Nothing open — try the waitlist on a reserved session.</p>}
        </div>
      </div>
    </div>
  );
}

const SEG_CLASS = { free: "", mine: "mine", booked: "booked", live: "live", cleaning: "cleaning", done: "done", missed: "missed" };

export function Timeline({ slots, now, ctx }) {
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const pct = (ms) => ((ms - dayStart.getTime()) / 864e5) * 100;
  return (
    <section className="card timeline" aria-label="Today's schedule at a glance">
      <div className="card-head">
        <div><p className="eyebrow">Day at a glance</p><h2 className="h2">Every session today</h2></div>
        <div className="legend">
          <span><i style={{ background: "color-mix(in srgb, var(--free) 55%, transparent)" }} />Open</span>
          <span><i style={{ background: "var(--accent)" }} />Yours</span>
          <span><i style={{ background: "var(--ember)" }} />Reserved</span>
          <span><i style={{ background: "var(--hot)" }} />Live</span>
        </div>
      </div>
      <div className="tl-track">
        <div className="tl-q" style={{ left: `${(1 / 24) * 100}%`, width: `${(4 / 24) * 100}%` }} title="Quiet hours 1–5 AM" />
        {slots.map((s) => {
          const info = describeSlot(s, ctx);
          return <div key={s.id} className={`tl-seg ${SEG_CLASS[info.kind]}`} title={`${formatTime(s.startAt)} · ${info.label}`}
            style={{ left: `${pct(new Date(s.startAt).getTime())}%`, width: `${(SLOT_MINUTES / 1440) * 100}%` }} />;
        })}
        <div className="tl-now" style={{ left: `${pct(now)}%` }} />
      </div>
      <div className="tl-ticks" aria-hidden="true">
        {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => <span key={h} style={{ left: `${(h / 24) * 100}%` }}>{h === 24 ? "12a" : h === 0 ? "12a" : h === 12 ? "12p" : h > 12 ? `${h - 12}p` : `${h}a`}</span>)}
      </div>
    </section>
  );
}

export function SlotRow({ slot, ctx, bathroom, busy, limitReached, onBook, onWaitlist, onCancel, onCheckIn, onCalendar, onCopy }) {
  const info = describeSlot(slot, ctx);
  const { now } = ctx;
  const canCheckIn = slot.status === "booked" && info.mine && info.started && info.deadline && !info.expired;
  const isBusy = busy === slot.id;
  const waitCount = slot.waitlistCount || 0;
  let timing = null;
  if (!info.started && !info.passive) timing = `Starts in ${relativeTime(info.start - now)}`;
  else if (info.mine && slot.status === "booked" && info.started && !info.expired) timing = `Check-in closes in ${formatCountdown(info.deadline - now)}`;
  else if (info.mine && slot.status === "checked_in") timing = `Ends in ${formatCountdown(new Date(slot.endAt) - now)}`;
  return (
    <article className={`slot k-${info.kind === "done" ? "done" : info.kind} ${info.passive ? "passive" : ""}`}>
      <div className="slot-time"><b>{formatTime(slot.startAt)}</b><small>to {formatTime(slot.endAt)}</small></div>
      <div className="slot-body">
        <span className={`chip ${info.chip}`}>{info.label}</span>
        <div className="slot-meta">
          {info.mine && slot.status === "booked" && <Pin code={slot.bookingCode} onCopy={onCopy} />}
          {timing && <span><Hourglass size={12} className="inl" />{timing}</span>}
          {waitCount > 0 && <span>{waitCount} waiting{info.pos >= 0 ? ` · you're #${info.pos + 1}` : ""}</span>}
        </div>
      </div>
      <div className="slot-actions">
        {info.passive ? null : slot.status === "available" && !info.started ? (
          <button className="btn primary sm" disabled={isBusy || limitReached} onClick={() => onBook(slot)}>
            {isBusy ? "Reserving…" : limitReached ? "Daily limit reached" : <>Reserve <ChevronRight size={15} /></>}
          </button>
        ) : info.mine && slot.status === "booked" ? (
          <>
            <button className="btn primary sm" disabled={!canCheckIn || isBusy} onClick={() => onCheckIn(slot)}>
              {canCheckIn ? "Check in now" : info.expired ? "Check-in expired" : `Opens ${formatTime(slot.startAt)}`}
            </button>
            <button className="btn sm" onClick={() => onCalendar(slot, bathroom)} aria-label="Add to calendar" title="Add to calendar"><CalendarPlus size={15} /></button>
            {!info.started && <button className="btn danger sm" disabled={isBusy} onClick={() => onCancel(slot)}>Cancel</button>}
          </>
        ) : info.mine && slot.status === "checked_in" ? (
          <span className="chip free"><Check size={11} /> Checked in</span>
        ) : slot.status === "booked" && !slot.waitlistClosed ? (
          <button className="btn sm" disabled={info.pos >= 0 || limitReached || isBusy} onClick={() => onWaitlist(slot)}>
            {isBusy ? "Joining…" : info.pos >= 0 ? `Waitlist #${info.pos + 1}` : limitReached ? "Daily limit reached" : "Join waitlist"}
          </button>
        ) : <span className="faint" style={{ fontSize: 12 }}>{slot.status === "booked" ? "Waitlist closed" : "Closed"}</span>}
      </div>
    </article>
  );
}

export function Rules() {
  const items = [
    [Timer, `${SLOT_MINUTES}-minute sessions`, `A ${REHEAT_COOLDOWN_MINUTES_VALUE}-minute reheat gap keeps every shower hot.`],
    [Sparkles, "2 cleaning breaks per day", "Washrooms pause near 10 AM and 3 PM, starting at the nearest session end for 30 minutes."],
    [ShieldCheck, `${MAX_BOOKINGS_PER_DAY} sessions per day`, "Fair for everyone; cancelled bookings still count."],
    [Clock, `${CHECK_IN_GRACE_MINUTES}-minute check-in`, `Miss it and the first waitlisted resident gets ${WAITLIST_CHECK_IN_MINUTES} minutes to claim it.`],
    [Moon, "Quiet hours 1–5 AM", "No sessions while the hostel sleeps."]
  ];
  return (
    <section className="card" aria-label="House rules">
      <div className="card-head"><div><p className="eyebrow">House rules</p><h2 className="h2">How ThermoSync works</h2></div></div>
      <div className="rules">
        {items.map(([Icon, title, text]) => (
          <div className="rule" key={title}><Icon size={18} /><div><b>{title}</b>{text}</div></div>
        ))}
      </div>
    </section>
  );
}
