import { ArrowRight, ShieldCheck, UsersRound, Waves } from "lucide-react";

export default function RoleChooser({ onChoose }) {
  return (
    <main className="role-screen">
      <div className="role-glow" aria-hidden="true" />
      <section className="role-content">
        <div className="role-brand">
          <span className="brand-mark"><Waves size={21} /></span>
          <span>Thermo<b>Sync</b></span>
        </div>
        <p className="eyebrow">Shared hot water, without the queue</p>
        <h1>How will you use ThermoSync?</h1>
        <p className="sub role-intro">Choose the space that fits you. You can switch roles whenever you need.</p>
        <div className="role-cards">
          <button className="role-card" onClick={() => onChoose("organizer")}>
            <span className="role-icon"><ShieldCheck size={24} /></span>
            <span className="role-card-copy">
              <b>I'm an organizer</b>
              <small>I run a hostel as a warden or administrator.</small>
            </span>
            <ArrowRight size={19} className="role-arrow" />
          </button>
          <button className="role-card" onClick={() => onChoose("user")}>
            <span className="role-icon"><UsersRound size={24} /></span>
            <span className="role-card-copy">
              <b>I'm a resident</b>
              <small>I stay in a hostel and want to plan my hot water.</small>
            </span>
            <ArrowRight size={19} className="role-arrow" />
          </button>
        </div>
        <p className="role-footnote">Your college's live schedule stays private to its residents.</p>
      </section>
    </main>
  );
}
