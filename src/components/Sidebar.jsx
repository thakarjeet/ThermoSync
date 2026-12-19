import {
  CalendarClock, ChartColumn, Flame, FlaskConical, Moon, PanelLeftClose, PanelLeftOpen,
  Sun, ThermometerSnowflake, Ticket, X
} from "lucide-react";
import { STATE_LABEL } from "../engine.js";

const NAV = [
  { id: "book", label: "Book a session", Icon: CalendarClock },
  { id: "reservations", label: "My reservations", Icon: Ticket },
  { id: "insights", label: "Insights", Icon: ChartColumn },
  { id: "lab", label: "Demo lab", Icon: FlaskConical }
];

export default function Sidebar({
  collapsed, open, onToggleCollapse, onClose, view, onView, geysers, selected, onSelect,
  states, reservationCount, used, max, online, health, theme, onTheme, residentId
}) {
  const connLabel = online === null ? "Connecting…" : online ? "AWS SAM API" : "Browser demo mode";
  const connSub = online === null
    ? "Checking the local API"
    : online ? `Lambda · ${health?.persistence ?? "memory"}` : "Start SAM for the live API";
  return (
    <aside id="sidebar" className={`sidebar ${open ? "open" : ""}`} aria-label="Sidebar">
      <div className="sb-head">
        <div className="brand-mark"><ThermometerSnowflake size={20} /></div>
        <div className="brand-name label">Thermo<span>Sync</span></div>
        <button className="icon-btn collapse-btn" onClick={onToggleCollapse} aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} data-tip={collapsed ? "Expand" : undefined}>
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </button>
        <button className="icon-btn close-btn" onClick={onClose} aria-label="Close menu"><X size={18} /></button>
      </div>

      <div className="sb-block">
        <p className="sb-title">Geysers</p>
        {geysers.map((g) => {
          const kind = states[g.id].kind;
          const dot = kind === "in_use" ? "busy" : kind === "held" ? "held" : kind === "idle" ? "" : "idle";
          return (
            <button key={g.id} className={`geyser-pick ${selected === g.id ? "active" : ""}`}
              onClick={() => onSelect(g.id)} aria-pressed={selected === g.id} data-tip={g.name}>
              <span className="gp-ico"><Flame size={18} /><i className={`gp-dot ${dot}`} /></span>
              <span className="gp-copy"><b>{g.name}</b><small>{STATE_LABEL[kind]} · {g.location.split(" · ")[0]}</small></span>
              <span className="gp-temp">{g.temp}°</span>
            </button>
          );
        })}
      </div>

      <nav className="sb-block" aria-label="Main">
        <p className="sb-title">Navigate</p>
        <div className="nav">
          {NAV.map(({ id, label, Icon }) => (
            <button key={id} className={`nav-item ${view === id ? "active" : ""}`}
              aria-current={view === id ? "page" : undefined} data-tip={label}
              onClick={() => { onView(id); onClose(); }}>
              <Icon size={18} /><span className="label">{label}</span>
              {id === "reservations" && reservationCount > 0 && <span className="nav-badge">{reservationCount}</span>}
            </button>
          ))}
        </div>
      </nav>

      <div className="quota" data-tip={`${used} of ${max} sessions used today`}>
        <div className="quota-row"><span>Daily sessions</span><b>{used}/{max}</b></div>
        <div className="pips" role="img" aria-label={`${used} of ${max} daily sessions used`}>
          {Array.from({ length: max }, (_, i) => <i key={i} className={`pip ${i < used ? "on" : ""}`} />)}
        </div>
      </div>

      <div className="sb-foot">
        <div className={`conn ${online === null ? "" : online ? "online" : "offline"}`} data-tip={connLabel}
          title={online ? "Requests are served by the Lambda function running under AWS SAM" : "Bookings are handled in this browser until the API is reachable"}>
          <i className="dot" /><span><b>{connLabel}</b>{connSub}</span>
        </div>
        <div className="foot-row">
          <button className="icon-btn" onClick={onTheme} aria-label="Toggle light and dark theme"
            data-tip={theme === "dark" ? "Light theme" : "Dark theme"}>
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <span className="id" title="Anonymous resident ID for this browser" data-tip={`Resident ID: ${residentId.slice(0, 8)}…`}>
            <small>ID</small><b>{residentId.slice(0, 8)}</b>
          </span>
        </div>
      </div>
    </aside>
  );
}
