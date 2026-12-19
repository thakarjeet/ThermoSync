import { useEffect, useMemo, useState } from "react";
import { apiRequest } from "../../api.js";
import { sessionCredential } from "../../session.js";

function hourLabel(hour) {
  if (!Number.isInteger(hour)) return "Not enough activity yet";
  return `${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}`;
}

function timeAt(value, timeZone) {
  if (!value) return "None";
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function scopeFromValue(value) {
  const [type, id] = value.split(":", 2);
  return { type, id };
}

export default function Insights({ structure, location, stats, session }) {
  const [scope, setScope] = useState("");
  const [range, setRange] = useState("today");
  const [analytics, setAnalytics] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const credential = sessionCredential(session);

  const floors = useMemo(
    () => (structure?.floors || [])
      .filter((floor) => !floor.archived)
      .sort((a, b) => Number(b.id === location?.floor?.id) - Number(a.id === location?.floor?.id)),
    [location?.floor?.id, structure]
  );
  const scopeOptions = useMemo(() => floors.flatMap((floor) => [
    ...floor.areas
      .filter((area) => !area.archived)
      .map((area) => ({
        value: `area:${area.id}`,
        label: area.name,
        floorLabel: floor.label,
        floorId: floor.id
      }))
  ]), [floors]);
  const ownFloor = floors.find((floor) => floor.id === location?.floor?.id);

  useEffect(() => {
    if (!scopeOptions.length) {
      setScope("");
      return;
    }
    if (
      scopeOptions.some((option) => option.value === scope) ||
      scope === `floor:${ownFloor?.id}`
    ) return;
    const defaultArea = scopeOptions.find((option) => option.floorId === ownFloor?.id);
    setScope(defaultArea?.value || `floor:${ownFloor?.id || floors[0].id}`);
  }, [floors, ownFloor?.id, scope, scopeOptions]);

  useEffect(() => {
    if (!scope) return undefined;
    const controller = new AbortController();
    const selected = scopeFromValue(scope);
    const query = new URLSearchParams({ range, scope: selected.type });
    setLoading(true);
    setError("");
    apiRequest(
      `/api/areas/${encodeURIComponent(selected.id)}/insights?${query}`,
      { token: credential, signal: controller.signal }
    ).then((result) => {
      setAnalytics(result.insights);
    }).catch((requestError) => {
      if (requestError.name !== "AbortError") {
        setError(requestError.message || "Couldn't load bath area insights.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [credential, range, scope]);

  const selected = scopeOptions.find((option) => option.value === scope);
  const selectedFloor = floors.find((floor) => `floor:${floor.id}` === scope);
  const histogram = stats?.hourHistogram || [];
  const maxHourCount = Math.max(0, ...histogram);
  const peakHour = maxHourCount
    ? histogram.findIndex((count) => count === maxHourCount)
    : null;
  const maxDemand = Math.max(1, ...(analytics?.demandByHour || []).map((item) => item.bookings));
  const comparisons = useMemo(() => {
    const groups = new Map();
    for (const bathroom of analytics?.bathrooms || []) {
      const key = scope.startsWith("floor:")
        ? bathroom.areaId
        : bathroom.bathroomId;
      const label = scope.startsWith("floor:")
        ? bathroom.areaName
        : bathroom.label;
      const row = groups.get(key) || { key, label, open: 0, reserved: 0, total: 0 };
      row.open += bathroom.openSessions;
      row.reserved += bathroom.reservedSessions;
      row.total += bathroom.totalSessions;
      groups.set(key, row);
    }
    return [...groups.values()].map((row) => ({
      ...row,
      utilization: row.total ? Math.round(100 * row.reserved / row.total) : 0
    }));
  }, [analytics, scope]);

  return (
    <div className="user-insights">
      <section className="card personal-insights" aria-labelledby="personal-insights-title">
        <div className="card-head">
          <div>
            <p className="eyebrow">Personal insights</p>
            <h2 className="h2" id="personal-insights-title">Your hot-water plan</h2>
          </div>
          <span className="chip mine">Private to you</span>
        </div>
        <div className="stats">
          <article className="card stat">
            <small>Sessions left today</small>
            <b>{stats?.quotaRemainingToday ?? "—"}</b>
            <span>Across all bathrooms</span>
          </article>
          <article className="card stat">
            <small>Next session</small>
            <b>{timeAt(stats?.nextSession?.startAt, location?.college?.timeZone)}</b>
            <span>{stats?.nextSession?.areaName || "No upcoming reservation"}</span>
          </article>
          <article className="card stat">
            <small>Sessions attended</small>
            <b>{stats?.checkedIn ?? "—"}</b>
            <span>{stats?.checkInRatePercent ?? 0}% check-in rate</span>
          </article>
          <article className="card stat">
            <small>Missed · cancelled</small>
            <b>{stats ? `${stats.missed} · ${stats.cancelled}` : "—"}</b>
            <span>Lifetime sessions</span>
          </article>
          <article className="card stat">
            <small>Favourite session time</small>
            <b>{hourLabel(peakHour)}</b>
            <span>Based on your booking history</span>
          </article>
          <article className="card stat">
            <small>Yesterday</small>
            <b>{stats?.yesterdayActivity?.total ?? "—"} sessions</b>
            <span>
              {stats
                ? `${stats.yesterdayActivity.attended} attended · ${stats.yesterdayActivity.missed} missed`
                : "Activity summary"}
            </span>
          </article>
        </div>
      </section>

      <section className="card area-insights" aria-labelledby="area-insights-title">
        <div className="card-head">
          <div>
            <p className="eyebrow">Bath area insights</p>
            <h2 className="h2" id="area-insights-title">
              {selected?.label || (selectedFloor ? `${selectedFloor.label} · all areas` : "Schedule activity")}
            </h2>
          </div>
          <div className="insights-controls">
            <label className="form-field insights-select-wrap">
              <span>Bath area</span>
              <select
                value={scope}
                disabled={!scopeOptions.length}
                onChange={(event) => setScope(event.target.value)}
              >
                {ownFloor && <option value={`floor:${ownFloor.id}`}>My floor (all areas)</option>}
                {floors.map((floor) => (
                  <optgroup key={floor.id} label={floor.label}>
                    {floor.areas.filter((area) => !area.archived).map((area) => (
                      <option key={area.id} value={`area:${area.id}`}>{area.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <div className="seg" role="group" aria-label="Bath area date range">
              {[
                ["today", "Today"],
                ["7d", "Last 7 days"]
              ].map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  className={range === value ? "active" : ""}
                  aria-pressed={range === value}
                  onClick={() => setRange(value)}
                >{label}</button>
              ))}
            </div>
          </div>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {loading && <p className="sub" role="status">Updating bath area insights…</p>}
        <div className="stats">
          {[
            ["Open sessions", analytics?.openSessions],
            ["Utilisation", analytics ? `${analytics.utilizationPercent}%` : undefined],
            ["Waitlisted", analytics?.waitlisted],
            ["No-show rate", analytics ? `${analytics.noShowRatePercent}%` : undefined]
          ].map(([label, value]) => (
            <article className="card stat" key={label}>
              <small>{label}</small><b>{value ?? "—"}</b><span>{range === "today" ? "Today" : "Last 7 days"}</span>
            </article>
          ))}
        </div>
        <div className="insights-data-grid">
          <div className="insights-chart">
            <h3>Demand by hour</h3>
            <div className="bars" role="img" aria-label="Bookings by hour">
              {(analytics?.demandByHour || []).map(({ hour, bookings }) => (
                <div className="bar-col" key={hour} title={`${hourLabel(hour)} · ${bookings} bookings`}>
                  <div className="well"><i className="fill" style={{ height: `${bookings / maxDemand * 100}%` }} /></div>
                  <small>{hour % 3 === 0 ? hour : ""}</small>
                </div>
              ))}
            </div>
            <p className="sub">
              {analytics?.busiestHour === null || analytics?.busiestHour === undefined
                ? "No booking activity in this range."
                : `Busiest: ${hourLabel(analytics.busiestHour)} · Quietest: ${hourLabel(analytics.quietestHour)}`}
            </p>
          </div>
          <div className="insights-comparison">
            <h3>{scope.startsWith("floor:") ? "Bath areas on this floor" : "Bathrooms in this area"}</h3>
            {comparisons.map((row) => (
              <div className="insights-comparison-row" key={row.key}>
                <span>{row.label}</span>
                <small>{row.open} open · {row.utilization}% used</small>
                <i className="meter"><i style={{ width: `${row.utilization}%` }} /></i>
              </div>
            ))}
            {!comparisons.length && <p className="sub">No schedule data is available for this selection yet.</p>}
          </div>
        </div>
        {analytics?.rules && (
          <div className="insights-rules">
            <h3>Rules in force</h3>
            <p className="sub">
              {analytics.rules.sessionMinutes}-minute sessions · {analytics.rules.reheatingGapMinutes}-minute reheating gap ·
              {" "}{analytics.rules.dailyBookingLimit} bookings per day · {analytics.rules.checkInGraceMinutes}-minute check-in window ·
              {" "}quiet hours {analytics.rules.quietHours}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
