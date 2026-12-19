import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, LoaderCircle, MapPin, School, UserRound } from "lucide-react";
import { apiRequest } from "../../api.js";
import { saveUserSession, sessionCredential } from "../../session.js";
import CollegeSearch from "./CollegeSearch.jsx";

const STEPS = ["College", "Hostel", "Floor"];

function initialStep(location) {
  if (!location) return 0;
  if (!location.college) return 0;
  if (!location.hostel || location.hostel.archived || !location.hostel.published) return 1;
  if (!location.floor || location.floor.archived) return 2;
  return 0;
}

export default function Onboarding({ session, location, onComplete, onSwitchRole }) {
  const [step, setStep] = useState(initialStep(location));
  const [college, setCollege] = useState(location?.college || null);
  const [hostels, setHostels] = useState([]);
  const [hostel, setHostel] = useState(
    location?.hostel && !location.hostel.archived && location.hostel.published
      ? location.hostel
      : null
  );
  const [structure, setStructure] = useState(null);
  const [floorId, setFloorId] = useState(
    location?.floor && !location.floor.archived ? location.floor.id : ""
  );
  const [loadingHostels, setLoadingHostels] = useState(false);
  const [loadingStructure, setLoadingStructure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!college) {
      setHostels([]);
      return undefined;
    }
    const controller = new AbortController();
    setLoadingHostels(true);
    apiRequest(`/api/colleges/${encodeURIComponent(college.id)}/hostels`, {
      signal: controller.signal
    }).then((result) => {
      setHostels(result.hostels || []);
      if (hostel && !result.hostels?.some((item) => item.id === hostel.id)) {
        setHostel(null);
        setStructure(null);
        setFloorId("");
      }
    }).catch((requestError) => {
      if (requestError.name !== "AbortError") setError(requestError.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoadingHostels(false);
    });
    return () => controller.abort();
  }, [college?.id]);

  useEffect(() => {
    if (!hostel) {
      setStructure(null);
      return undefined;
    }
    const controller = new AbortController();
    setLoadingStructure(true);
    apiRequest(`/api/hostels/${encodeURIComponent(hostel.id)}/structure`, {
      signal: controller.signal
    }).then((result) => {
      setStructure(result.structure);
      const activeFloorIds = (result.structure?.floors || []).map((floor) => floor.id);
      setFloorId((current) => activeFloorIds.includes(current) ? current : "");
    }).catch((requestError) => {
      if (requestError.name !== "AbortError") setError(requestError.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoadingStructure(false);
    });
    return () => controller.abort();
  }, [hostel?.id]);

  function chooseCollege(next) {
    setCollege(next);
    setHostel(null);
    setStructure(null);
    setHostels([]);
    setFloorId("");
    setError("");
  }

  async function finish() {
    setBusy(true);
    setError("");
    try {
      const payload = {
        collegeId: college.id,
        hostelId: hostel.id,
        floorId
      };
      let nextSession;
      if (session?.token) {
        await apiRequest("/api/me", {
          method: "PUT",
          token: sessionCredential(session),
          body: payload
        });
        nextSession = session;
      } else {
        const result = await apiRequest("/api/users", {
          method: "POST",
          body: payload
        });
        nextSession = { userId: result.userId, token: result.token };
        saveUserSession(nextSession);
      }
      await onComplete(nextSession);
    } catch (requestError) {
      setError(requestError.message || "Couldn't save your hostel profile.");
    } finally {
      setBusy(false);
    }
  }

  const floors = (structure?.floors || []).filter((floor) => !floor.archived);
  const canContinue = step === 0 ? Boolean(college)
    : step === 1 ? Boolean(hostel)
      : Boolean(floorId);

  return (
    <main className="onboarding-screen">
      <header className="onboarding-head">
        <div className="role-brand">
          <span className="brand-mark"><School size={20} /></span>
          <span>Thermo<b>Sync</b></span>
        </div>
        <button className="text-link" onClick={onSwitchRole}>Switch role</button>
      </header>
      <section className="onboarding-card">
        <p className="eyebrow">Resident onboarding</p>
        <h1>Find your place</h1>
        <p className="sub">Choose your college, hostel, and floor to see the right bathroom schedule.</p>
        <ol className="org-stepper onboarding-stepper" aria-label="Resident setup progress">
          {STEPS.map((label, index) => (
            <li key={label} className={index === step ? "current" : index < step ? "complete" : ""}>
              <span>{index < step ? <Check size={14} /> : index + 1}</span>{label}
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className="onboarding-step-content">
            <div className="onboarding-step-title"><MapPin size={18} /><div><h2>Find your college</h2><p>Search begins after two characters. Only colleges with published hostels appear.</p></div></div>
            <CollegeSearch value={college} onSelect={chooseCollege} />
          </div>
        )}

        {step === 1 && (
          <div className="onboarding-step-content">
            <div className="onboarding-step-title"><School size={18} /><div><h2>Choose your hostel</h2><p>{college?.name} · Select your block, wing, or hostel name.</p></div></div>
            {loadingHostels ? (
              <p className="sub" role="status"><LoaderCircle size={15} className="inl spin" /> Loading published hostels…</p>
            ) : hostels.length ? (
              <div className="onboarding-choice-grid">
                {hostels.map((item) => (
                  <button key={item.id} className={`onboarding-choice ${hostel?.id === item.id ? "selected" : ""}`}
                    aria-pressed={hostel?.id === item.id} onClick={() => {
                      setHostel(item);
                      setFloorId("");
                      setError("");
                    }}>
                    <BuildingCard />
                    <span><b>{item.name}</b><small>{item.floors?.length || 0} floors available</small></span>
                    {hostel?.id === item.id && <Check size={17} />}
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty onboarding-empty"><h3>No published hostels found</h3><p className="sub">Ask your warden to publish the hostel setup.</p></div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="onboarding-step-content">
            <div className="onboarding-step-title"><UserRound size={18} /><div><h2>Choose your floor</h2><p>{college?.name} · {hostel?.name}</p></div></div>
            {loadingStructure ? (
              <p className="sub" role="status"><LoaderCircle size={15} className="inl spin" /> Loading floors…</p>
            ) : (
              <div className="floor-choice-grid" role="radiogroup" aria-label="Choose your floor">
                {floors.map((floor) => (
                  <button key={floor.id} role="radio" aria-checked={floorId === floor.id}
                    className={`floor-choice ${floorId === floor.id ? "selected" : ""}`}
                    onClick={() => { setFloorId(floor.id); setError(""); }}>
                    <span>{floor.label}</span>
                    <small>{floor.areas?.length || 0} bath areas</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="onboarding-actions">
          <button className="btn" onClick={() => {
            setError("");
            if (step === 0) onSwitchRole();
            else setStep((current) => current - 1);
          }}>
            <ArrowLeft size={15} /> {step === 0 ? "Switch role" : "Back"}
          </button>
          {step < 2 ? (
            <button className="btn primary" disabled={!canContinue || (step === 1 && loadingHostels)}
              onClick={() => { setError(""); setStep((current) => current + 1); }}>
              Continue <ArrowRight size={15} />
            </button>
          ) : (
            <button className="btn primary" disabled={!canContinue || loadingStructure || busy} onClick={finish}>
              {busy ? "Saving profile…" : "Finish setup"} <Check size={15} />
            </button>
          )}
        </div>
      </section>
    </main>
  );
}

function BuildingCard() {
  return <span className="onboarding-choice-icon"><School size={18} /></span>;
}
