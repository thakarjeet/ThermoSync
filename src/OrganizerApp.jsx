import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeftRight, BarChart3, Building2, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen,
  ShieldCheck, Sun, ThermometerSnowflake
} from "lucide-react";
import { apiRequest } from "./api.js";
import OrgAuth from "./screens/org/OrgAuth.jsx";
import OrgDashboard from "./screens/org/OrgDashboard.jsx";
import OrgSetup from "./screens/org/OrgSetup.jsx";
import {
  clearOrganizerSession, getOrganizerSession, saveOrganizerSession, sessionCredential
} from "./session.js";

function safeGet(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

export default function OrganizerApp({ route, onSwitchRole }) {
  const [session, setSession] = useState(getOrganizerSession);
  const [profile, setProfile] = useState(null);
  const [hostels, setHostels] = useState([]);
  const [view, setView] = useState(() =>
    window.location.hash.endsWith("/setup") ? "setup" : "insights"
  );
  const [collapsed, setCollapsed] = useState(() => safeGet("thermosync-sidebar", "") === "collapsed");
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useState(() => safeGet("thermosync-theme", "dark"));
  const [error, setError] = useState("");

  useEffect(() => {
    setView(route === "organizer-setup" ? "setup" : "insights");
  }, [route]);

  const signOut = useCallback(() => {
    clearOrganizerSession();
    setSession(null);
    setProfile(null);
    setHostels([]);
  }, []);

  const refresh = useCallback(async (activeSession) => {
    const currentSession = activeSession || getOrganizerSession();
    if (!currentSession?.token) return;
    try {
      const [me, result] = await Promise.all([
        apiRequest("/api/org/me", { token: sessionCredential(currentSession) }),
        apiRequest("/api/org/hostels", { token: sessionCredential(currentSession) })
      ]);
      const next = { ...currentSession, college: me.college, organizer: me.organizer };
      saveOrganizerSession(next);
      setSession(next);
      setProfile(me);
      setHostels(result.hostels || []);
      setError("");
    } catch (requestError) {
      if (requestError.status === 401) signOut();
      else setError(requestError.message || "Couldn't load organizer data.");
    }
  }, [signOut]);
  useEffect(() => { refresh(session); }, [session?.token, refresh]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("thermosync-theme", theme); } catch { /* theme storage is optional */ }
  }, [theme]);
  useEffect(() => {
    try { localStorage.setItem("thermosync-sidebar", collapsed ? "collapsed" : "open"); } catch { /* collapse storage is optional */ }
  }, [collapsed]);
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function navigate(next) {
    setView(next);
    window.location.hash = `#/organizer/${next}`;
    setDrawer(false);
  }

  async function saveHostel({ hostelId, name, structure, published }) {
    const result = hostelId
      ? await apiRequest(`/api/org/hostels/${hostelId}`, {
        method: "PUT",
        token: sessionCredential(session),
        body: { name, structure }
      })
      : await apiRequest("/api/org/hostels", {
        method: "POST",
        token: sessionCredential(session),
        body: { name, structure }
      });
    const id = result.hostel.id;
    if (!published) {
      await apiRequest(`/api/org/hostels/${id}/publish`, {
        method: "POST",
        token: sessionCredential(session)
      });
    }
    await refresh();
  }

  async function archiveHostel(hostelId) {
    const hostel = hostels.find((item) => item.id === hostelId);
    if (!hostel || !window.confirm(`Archive ${hostel.name}? Residents will no longer be able to book there.`)) {
      return;
    }
    try {
      await apiRequest(`/api/org/hostels/${hostelId}/archive`, {
        method: "POST",
        token: sessionCredential(session)
      });
      await refresh();
    } catch (requestError) {
      setError(requestError.message || "Couldn't archive this hostel.");
    }
  }

  if (!session) {
    return (
      <OrgAuth
        onAuthenticated={(next) => {
          setSession(next);
          setProfile(null);
        }}
        onSwitchRole={onSwitchRole}
      />
    );
  }

  const college = profile?.college || session.college;
  const credential = sessionCredential(session);
  const title = view === "setup" ? "Hostel setup" : "Insights";

  return (
    <div className={`app org-app ${collapsed ? "collapsed" : ""}`}>
      <div className="snowfall" aria-hidden="true" />
      <aside className={`sidebar org-sidebar ${drawer ? "open" : ""}`} aria-label="Organizer navigation">
        <div className="sb-head">
          <div className="brand-mark"><ThermometerSnowflake size={20} /></div>
          <div className="brand-name label">Thermo<span>Sync</span></div>
          <button className="icon-btn collapse-btn" onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed}>
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          <button className="icon-btn close-btn" onClick={() => setDrawer(false)} aria-label="Close menu">×</button>
        </div>
        <div className="org-place-card">
          <span className="org-place-icon"><Building2 size={17} /></span>
          <span className="label"><b>{college?.name || "Your college"}</b><small>Organizer workspace</small></span>
        </div>
        <nav className="sb-block" aria-label="Organizer">
          <p className="sb-title">Workspace</p>
          <div className="nav">
            {[["insights", "Insights", BarChart3], ["setup", "Hostel setup", Building2]].map(([id, label, Icon]) => (
              <button key={id} className={`nav-item ${view === id ? "active" : ""}`}
                aria-current={view === id ? "page" : undefined} data-tip={label}
                onClick={() => navigate(id)}>
                <Icon size={18} /><span className="label">{label}</span>
              </button>
            ))}
          </div>
        </nav>
        <div className="org-sidebar-spacer" />
        <div className="sb-foot">
          <button className="org-switch-role" onClick={onSwitchRole}>
            <ArrowLeftRight size={15} /><span className="label">Switch role</span>
          </button>
          <button className="org-logout" onClick={signOut}><LogOut size={16} /><span className="label">Log out</span></button>
          <div className="foot-row">
            <button className="icon-btn" onClick={() => setTheme((value) => value === "dark" ? "light" : "dark")}
              aria-label="Toggle light and dark theme" data-tip={theme === "dark" ? "Light theme" : "Dark theme"}>
              {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <span className="org-account label"><ShieldCheck size={14} /> {profile?.organizer?.email || ""}</span>
          </div>
        </div>
      </aside>
      <div className={`scrim ${drawer ? "show" : ""}`} onClick={() => setDrawer(false)} aria-hidden="true" />
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Open menu"><Menu size={20} /></button>
          <div><h1>{title}</h1><p>{college?.city ? `${college.city} · ` : ""}{college?.timeZone}</p></div>
          <div className="top-spacer" />
          <span className="chip free"><i /> Organizer</span>
        </header>
        {error && <div className="org-global-error" role="alert">{error}</div>}
        <main className="page org-page" key={view}>
          {view === "setup" ? (
            <OrgSetup
              college={college || { id: "", name: "", city: "", timeZone: "UTC" }}
              hostels={hostels}
              onSave={saveHostel}
              onArchive={archiveHostel}
            />
          ) : (
            <OrgDashboard
              token={credential}
              college={college || { id: "", name: "", inviteCode: "" }}
              hostels={hostels}
              onEditSetup={() => navigate("setup")}
            />
          )}
        </main>
      </div>
    </div>
  );
}
