import { useEffect, useMemo, useState } from "react";
import { ArrowDownToLine, Building2, Clock3, Copy, UsersRound } from "lucide-react";
import { apiRequest } from "../../api.js";

function labelFor(key, hostel, hostels) {
  if (!key) return "Unknown";
  for (const candidate of hostels) {
    if (candidate.id === key) return candidate.name;
    for (const floor of candidate.structure?.floors || []) {
      if (floor.id === key) return floor.label;
      for (const area of floor.areas || []) {
        if (area.id === key) return area.name;
      }
    }
  }
  return key;
}

function comparisonRows(data, hostelId, floorId, areaId, hostels) {
  const grouped = new Map();
  for (const bathroom of data?.bathrooms || []) {
    const key = !hostelId
      ? bathroom.hostelId
      : !floorId
        ? bathroom.floorId
        : !areaId
          ? bathroom.areaId
          : bathroom.bathroomId;
    const label = !hostelId
      ? bathroom.hostelName
      : !floorId
        ? bathroom.floorLabel
        : !areaId
          ? bathroom.areaName
          : bathroom.label;
    const current = grouped.get(key) || { key, label, open: 0, reserved: 0, total: 0 };
    current.open += bathroom.openSessions;
    current.reserved += bathroom.reservedSessions;
    current.total += bathroom.totalSessions;
    grouped.set(key, current);
  }
  return [...grouped.values()]
    .map((row) => ({
      ...row,
      label: row.label || labelFor(row.key, null, hostels),
      utilization: row.total ? Math.round((100 * row.reserved) / row.total) : 0
    }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}

function Stat({ label, value, note, Icon }) {
  return (
    <article className="card org-stat">
      <span className="org-stat-icon"><Icon size={17} /></span>
      <small>{label}</small>
      <b>{value}</b>
      <span className="sub">{note}</span>
    </article>
  );
}

export default function OrgDashboard({ token, college, hostels, onEditSetup }) {
  const activeHostels = hostels.filter((hostel) => !hostel.archived);
  const [hostelId, setHostelId] = useState("");
  const [floorId, setFloorId] = useState("");
  const [areaId, setAreaId] = useState("");
  const [range, setRange] = useState("today");
  const [overview, setOverview] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const selectedHostel = activeHostels.find((hostel) => hostel.id === hostelId);
  const floors = (selectedHostel?.structure?.floors || []).filter((floor) => !floor.archived);
  const selectedFloor = floors.find((floor) => floor.id === floorId);
  const areas = (selectedFloor?.areas || []).filter((area) => !area.archived);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ range });
    if (hostelId) query.set("hostelId", hostelId);
    if (floorId) query.set("floorId", floorId);
    if (areaId) query.set("areaId", areaId);
    setBusy(true);
    setError("");
    apiRequest(`/api/org/overview?${query}`, { token, signal: controller.signal })
      .then(setOverview)
      .catch((requestError) => {
        if (requestError.name !== "AbortError") setError(requestError.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [token, hostelId, floorId, areaId, range]);

  const comparisons = useMemo(
    () => comparisonRows(overview, hostelId, floorId, areaId, activeHostels),
    [overview, hostelId, floorId, areaId, activeHostels]
  );
  const demand = overview?.demandByHour || [];
  const maxDemand = Math.max(1, ...demand.map((item) => item.bookings));
  const breakdown = (overview?.userBreakdown || []).map((item) => ({
    ...item,
    hostelName: labelFor(item.hostelId, null, activeHostels),
    floorLabel: labelFor(item.floorId, null, activeHostels)
  }));

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(college.inviteCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Couldn't copy the invite code. Select and copy it manually.");
    }
  }

  return (
    <section className="org-content">
      <div className="org-page-head">
        <div>
          <p className="eyebrow">Organizer insights</p>
          <h2 className="h2">{college.name}</h2>
          <p className="sub">A privacy-first view of how your college uses ThermoSync.</p>
        </div>
        <button className="btn" onClick={onEditSetup}><Building2 size={16} /> Hostel setup</button>
      </div>

      <div className="org-kpi-grid">
        <Stat
          label="Total users"
          value={overview?.totalUsers ?? "—"}
          note={`+${overview?.newUsersThisWeek ?? 0} this week`}
          Icon={UsersRound}
        />
        <Stat
          label="Open sessions"
          value={overview?.openSessions ?? "—"}
          note="Available today in this scope"
          Icon={Building2}
        />
        <Stat
          label="Utilisation"
          value={overview ? `${overview.utilizationPercent}%` : "—"}
          note="Sessions reserved in this range"
          Icon={ArrowDownToLine}
        />
        <Stat
          label="No-show rate"
          value={overview ? `${overview.noShowRatePercent}%` : "—"}
          note="Of reserved sessions"
          Icon={Clock3}
        />
      </div>

      <article className="card org-invite-card">
        <div>
          <p className="eyebrow">College invite code</p>
          <h3>Invite another organizer</h3>
          <p className="sub">Share this code only with wardens or administrators at {college.name}.</p>
        </div>
        <div className="org-invite-code">
          <code>{college.inviteCode}</code>
          <button className="btn sm" onClick={copyInvite}><Copy size={14} /> {copied ? "Copied" : "Copy"}</button>
        </div>
      </article>

      <article className="card org-analytics">
        <div className="card-head">
          <div>
            <p className="eyebrow">Aggregate activity</p>
            <h3 className="h2">Schedule insights</h3>
          </div>
          <div className="seg" role="tablist" aria-label="Insights date range">
            {[["today", "Today"], ["7d", "Last 7 days"]].map(([value, label]) => (
              <button key={value} role="tab" aria-selected={range === value}
                className={range === value ? "active" : ""}
                onClick={() => setRange(value)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="org-filter-row">
          <label className="form-field">
            <span>Hostel</span>
            <select value={hostelId} onChange={(event) => {
              setHostelId(event.target.value);
              setFloorId("");
              setAreaId("");
            }}>
              <option value="">All hostels</option>
              {activeHostels.map((hostel) => <option key={hostel.id} value={hostel.id}>{hostel.name}</option>)}
            </select>
          </label>
          <label className="form-field" aria-disabled={!hostelId}>
            <span>Floor</span>
            <select value={floorId} disabled={!hostelId} onChange={(event) => {
              setFloorId(event.target.value);
              setAreaId("");
            }}>
              <option value="">All floors</option>
              {floors.map((floor) => <option key={floor.id} value={floor.id}>{floor.label}</option>)}
            </select>
          </label>
          <label className="form-field" aria-disabled={!floorId}>
            <span>Bath area</span>
            <select value={areaId} disabled={!floorId} onChange={(event) => setAreaId(event.target.value)}>
              <option value="">All bath areas</option>
              {areas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
            </select>
          </label>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {busy && <p className="sub" role="status">Loading aggregate insights…</p>}
        <div className="org-stats-strip">
          <div><small>Waitlisted</small><b>{overview?.waitlisted ?? "—"}</b></div>
          <div><small>Open sessions</small><b>{overview?.openSessions ?? "—"}</b></div>
          <div><small>No-show rate</small><b>{overview ? `${overview.noShowRatePercent}%` : "—"}</b></div>
        </div>
        <div className="org-chart-wrap">
          <h4>Demand by hour</h4>
          <div className="bars org-bars" role="img" aria-label="Aggregate bookings by hour">
            {demand.map(({ hour, bookings }) => (
              <div className="bar-col" key={hour} title={`${hour}:00 · ${bookings} bookings`}>
                <div className="well"><i className="fill" style={{ height: `${(bookings / maxDemand) * 100}%` }} /></div>
                <small className={hour % 3 === 0 ? "show" : ""}>{hour % 3 === 0 ? `${hour}` : ""}</small>
              </div>
            ))}
          </div>
          <p className="sub">
            {overview?.busiestHour === null || overview?.busiestHour === undefined
              ? "No booking activity in this range."
              : `Busiest: ${overview.busiestHour}:00 · Quietest: ${overview.quietestHour}:00`}
          </p>
        </div>
        <div className="org-comparison">
          <h4>{areaId ? "Bathrooms in this area" : floorId ? "Bath areas on this floor" : hostelId ? "Floors in this hostel" : "Hostels in this college"}</h4>
          {comparisons.length ? comparisons.map((item) => (
            <div className="org-comparison-row" key={item.key}>
              <span>{item.label}</span>
              <span>{item.open} open · {item.utilization}% used</span>
              <i className="meter"><i style={{ width: `${item.utilization}%` }} /></i>
            </div>
          )) : <p className="sub">No schedule data is available for this scope yet.</p>}
        </div>
      </article>

      <article className="card org-user-breakdown">
        <div className="card-head">
          <div><p className="eyebrow">Registered profiles</p><h3 className="h2">Users by hostel and floor</h3></div>
        </div>
        {breakdown.length ? (
          <div className="org-table-wrap">
            <table className="org-table">
              <thead><tr><th>Hostel</th><th>Floor</th><th>Users</th></tr></thead>
              <tbody>
                {breakdown.map((row) => (
                  <tr key={`${row.hostelId}:${row.floorId}`}>
                    <td>{row.hostelName}</td><td>{row.floorLabel}</td><td>{row.users}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="sub">No residents have joined yet.</p>}
      </article>
    </section>
  );
}
