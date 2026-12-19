import {
  ArrowLeftRight, Building2, LogOut, Moon, PanelLeftClose, PanelLeftOpen,
  Sun, ThermometerSnowflake, X
} from "lucide-react";

export default function Sidebar({
  collapsed,
  open,
  onToggleCollapse,
  onClose,
  view,
  onView,
  navItems = [],
  contextCard,
  reservationCount = 0,
  used = 0,
  max = 2,
  online,
  theme,
  onTheme,
  onSwitchRole,
  onLogout,
  accountLabel
}) {
  const connLabel = online === null ? "Connecting…" : online ? "ThermoSync API" : "API unavailable";
  const connSub = online === null
    ? "Checking the service"
    : online ? "Server-backed schedule" : "Retrying automatically";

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

      {contextCard && (
        <section className="sb-place-card" aria-label={contextCard.title || "Your place"} data-tip={contextCard.primary}>
          <Building2 size={17} />
          <span className="label">
            <b>{contextCard.primary || "Your college"}</b>
            <small>{contextCard.secondary}</small>
          </span>
          {contextCard.onChange && <button className="text-link label" onClick={contextCard.onChange}>Change</button>}
        </section>
      )}

      <nav className="sb-block" aria-label="Main">
        <p className="sb-title">Navigate</p>
        <div className="nav">
          {navItems.map(({ id, label, Icon }) => (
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
          {Array.from({ length: max }, (_, index) => <i key={index} className={`pip ${index < used ? "on" : ""}`} />)}
        </div>
      </div>

      <div className="sb-foot">
        <div className={`conn ${online === null ? "" : online ? "online" : "offline"}`} data-tip={connLabel}>
          <i className="dot" /><span><b>{connLabel}</b>{connSub}</span>
        </div>
        {onSwitchRole && (
          <button className="switch-role" onClick={onSwitchRole} data-tip="Switch role">
            <ArrowLeftRight size={15} /><span className="label">Switch role</span>
          </button>
        )}
        {onLogout && (
          <button className="switch-role" onClick={onLogout} data-tip="Log out">
            <LogOut size={15} /><span className="label">Log out</span>
          </button>
        )}
        <div className="foot-row">
          <button className="icon-btn" onClick={onTheme} aria-label="Toggle light and dark theme"
            data-tip={theme === "dark" ? "Light theme" : "Dark theme"}>
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          {accountLabel && <span className="id label" title={accountLabel}><small>Account</small><b>{accountLabel}</b></span>}
        </div>
      </div>
    </aside>
  );
}
