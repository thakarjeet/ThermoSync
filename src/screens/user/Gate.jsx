import { ArrowLeftRight, RotateCw, ThermometerSnowflake } from "lucide-react";

export default function Gate({ error, onRetry, onSwitchRole }) {
  return (
    <main className="role-screen">
      <section className="gate-card">
        <div className="role-brand">
          <span className="brand-mark"><ThermometerSnowflake size={21} /></span>
          <span>Thermo<b>Sync</b></span>
        </div>
        <span className="role-icon"><ThermometerSnowflake size={24} /></span>
        <p className="eyebrow">Resident access</p>
        <h1>{error ? "ThermoSync couldn't connect." : "No college has set up ThermoSync yet."}</h1>
        <p className="sub">
          {error
            ? "Check your connection or start the API, then try again."
            : "Ask your hostel warden to register it. Once a hostel is published, you'll be able to find your college and book sessions here."}
        </p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row gate-actions">
          <button className="btn primary" onClick={onRetry}><RotateCw size={15} /> Retry</button>
          <button className="btn" onClick={onSwitchRole}><ArrowLeftRight size={15} /> Switch role</button>
        </div>
      </section>
    </main>
  );
}
