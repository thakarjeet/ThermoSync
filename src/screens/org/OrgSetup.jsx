import { useEffect, useMemo, useState } from "react";
import { Archive, ArrowLeft, ArrowRight, Check, Copy, Plus, Save } from "lucide-react";

const DRAFT_KEY = "thermosync-org-draft";

function letter(index) {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + value % 26) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function ordinal(value) {
  const suffix = value % 100 >= 11 && value % 100 <= 13
    ? "th"
    : ({ 1: "st", 2: "nd", 3: "rd" }[value % 10] || "th");
  return `${value}${suffix} floor`;
}

function floorLabel(index, groundIncluded) {
  if (groundIncluded && index === 0) return "Ground";
  return ordinal(groundIncluded ? index : index + 1);
}

function makeArea(index) {
  return { name: `Bath Area ${letter(index)}`, bathrooms: [{ label: "Bathroom 1" }] };
}

function makeFloor(index, groundIncluded) {
  return {
    label: floorLabel(index, groundIncluded),
    areas: [makeArea(0)]
  };
}

function newDraft(groundIncluded = true) {
  return { name: "", groundIncluded, floors: [makeFloor(0, groundIncluded)] };
}

function draftFromHostel(hostel) {
  const firstFloorLabel = hostel.structure?.floors?.[0]?.label || "";
  return {
    name: hostel.name,
    groundIncluded: /^ground(?:\s+floor)?$/i.test(firstFloorLabel),
    floors: (hostel.structure?.floors || []).map((floor) => ({
      id: floor.id,
      label: floor.label,
      archived: floor.archived,
      areas: (floor.areas || []).map((area) => ({
        id: area.id,
        name: area.name,
        archived: area.archived,
        bathrooms: (area.bathrooms || []).map((bathroom) => ({
          id: bathroom.id,
          label: bathroom.label,
          archived: bathroom.archived
        }))
      }))
    }))
  };
}

function resize(list, count, makeItem) {
  return Array.from({ length: count }, (_, index) => list[index] || makeItem(index));
}

function copyFloorShape(source, target) {
  return {
    ...target,
    areas: source.areas.map((area, areaIndex) => {
      const current = target.areas[areaIndex];
      return {
        ...area,
        id: current?.id,
        bathrooms: area.bathrooms.map((bathroom, bathroomIndex) => ({
          ...bathroom,
          id: current?.bathrooms[bathroomIndex]?.id
        }))
      };
    })
  };
}

export default function OrgSetup({ college, hostels, onSave, onArchive }) {
  const [editing, setEditing] = useState(null);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(() => newDraft());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
      if (!saved || saved.collegeId !== college.id || !saved.draft?.floors?.length) return;
      const savedHostel = saved.draft.hostelId
        ? hostels.find((hostel) => hostel.id === saved.draft.hostelId)
        : null;
      setDraft(saved.draft);
      setStep(Math.max(0, Math.min(3, Number(saved.draft.step) || 0)));
      setEditing({
        id: savedHostel?.id || null,
        published: Boolean(savedHostel?.published)
      });
    } catch {
      try { localStorage.removeItem(DRAFT_KEY); } catch { /* browser storage is optional */ }
    }
  }, [college.id, hostels]);

  useEffect(() => {
    if (!editing) return;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        collegeId: college.id,
        draft: { ...draft, hostelId: editing.id || null, step }
      }));
    } catch {
      setError("This browser couldn't save your draft. Keep this page open while editing.");
    }
  }, [college.id, draft, editing, step]);

  const totalAreas = useMemo(
    () => draft.floors.reduce((sum, floor) => sum + floor.areas.length, 0),
    [draft.floors]
  );
  const totalBathrooms = useMemo(
    () => draft.floors.reduce(
      (sum, floor) => sum + floor.areas.reduce((floorSum, area) => floorSum + area.bathrooms.length, 0),
      0
    ),
    [draft.floors]
  );

  function startNew() {
    setDraft(newDraft());
    setStep(0);
    setError("");
    setEditing({ id: null, published: false });
  }

  function startEdit(hostel) {
    setDraft(draftFromHostel(hostel));
    setStep(0);
    setError("");
    setEditing({ id: hostel.id, published: hostel.published });
  }

  function closeEditor() {
    setEditing(null);
    setError("");
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* browser storage is optional */ }
  }

  function changeFloorCount(value) {
    const count = Math.max(1, Math.min(30, Number.parseInt(value, 10) || 1));
    setDraft((current) => ({
      ...current,
      floors: resize(current.floors, count, (index) => makeFloor(index, current.groundIncluded))
        .map((floor, index) => index < current.floors.length
          ? floor
          : { ...floor, label: floorLabel(index, current.groundIncluded) })
    }));
  }

  function changeGroundIncluded(groundIncluded) {
    setDraft((current) => ({
      ...current,
      groundIncluded,
      floors: current.floors.map((floor, index) => ({
        ...floor,
        label: floorLabel(index, groundIncluded)
      }))
    }));
  }

  function updateFloor(floorIndex, update) {
    setDraft((current) => ({
      ...current,
      floors: current.floors.map((floor, index) =>
        index === floorIndex ? update(floor) : floor
      )
    }));
  }

  function updateArea(floorIndex, areaIndex, update) {
    updateFloor(floorIndex, (floor) => ({
      ...floor,
      areas: floor.areas.map((area, index) =>
        index === areaIndex ? update(area) : area
      )
    }));
  }

  function copyPreviousFloor(index) {
    setDraft((current) => ({
      ...current,
      floors: current.floors.map((floor, floorIndex) =>
        floorIndex === index
          ? copyFloorShape(current.floors[index - 1], floor)
          : floor
      )
    }));
  }

  function copyToAllFloors(index) {
    setDraft((current) => ({
      ...current,
      floors: current.floors.map((floor, floorIndex) =>
        floorIndex === index
          ? floor
          : copyFloorShape(current.floors[index], floor)
      )
    }));
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      await onSave({
        hostelId: editing.id,
        name: draft.name,
        structure: {
          floors: draft.floors.map((floor) => ({
            ...(floor.id ? { id: floor.id } : {}),
            label: floor.label,
            areas: floor.areas.map((area) => ({
              ...(area.id ? { id: area.id } : {}),
              name: area.name,
              bathrooms: area.bathrooms.map((bathroom) => ({
                ...(bathroom.id ? { id: bathroom.id } : {}),
                label: bathroom.label
              }))
            }))
          }))
        },
        published: editing.published
      });
      closeEditor();
    } catch (saveError) {
      setError(saveError.message || "We couldn't save this hostel.");
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <section className="org-content">
        <div className="org-page-head">
          <div>
            <p className="eyebrow">Hostel setup</p>
            <h2 className="h2">Your college's places</h2>
            <p className="sub">Create and maintain the floors, bath areas, and bathrooms residents can book.</p>
          </div>
          <button className="btn primary" onClick={startNew}><Plus size={16} /> Add another hostel</button>
        </div>
        {hostels.length ? (
          <div className="org-hostel-list">
            {hostels.map((hostel) => (
              <article className="card org-hostel-card" key={hostel.id}>
                <div>
                  <div className="org-row">
                    <h3>{hostel.name}</h3>
                    <span className={`chip ${hostel.archived ? "danger" : hostel.published ? "free" : "ember"}`}>
                      {hostel.archived ? "Archived" : hostel.published ? "Published" : "Draft"}
                    </span>
                  </div>
                  <p className="sub">
                    {(hostel.structure?.floors || []).filter((floor) => !floor.archived).length} active floors
                    {" · "}{(hostel.structure?.floors || []).reduce((count, floor) =>
                      count + (floor.areas || []).filter((area) => !area.archived).length, 0)} bath areas
                  </p>
                </div>
                <div className="row">
                  {!hostel.archived && <button className="btn sm" onClick={() => startEdit(hostel)}>Edit structure</button>}
                  {!hostel.archived && <button className="btn sm danger" onClick={() => onArchive(hostel.id)}>
                    <Archive size={14} /> Archive
                  </button>}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty">
            <h3>No hostels set up yet</h3>
            <p className="sub">Add a hostel and publish its structure before residents can join.</p>
            <button className="btn primary" onClick={startNew}><Plus size={16} /> Start setup</button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="org-content">
      <div className="org-page-head">
        <div>
          <button className="text-link" onClick={closeEditor}><ArrowLeft size={15} /> All hostels</button>
          <p className="eyebrow">{editing.id ? "Edit hostel" : "New hostel"} · {college.name}</p>
          <h2 className="h2">Build your hostel structure</h2>
        </div>
      </div>
      <ol className="org-stepper" aria-label="Hostel setup progress">
        {["College", "Hostel", "Floors", "Review"].map((label, index) => (
          <li key={label} className={index === step ? "current" : index < step ? "complete" : ""}>
            <span>{index < step ? <Check size={14} /> : index + 1}</span>{label}
          </li>
        ))}
      </ol>
      {step === 0 && (
        <article className="card org-form-card">
          <p className="eyebrow">Step 1</p>
          <h3>College details</h3>
          <p className="sub">Organizer identity is tied to this college. To correct it, switch roles and contact your college organizer.</p>
          <dl className="org-college-details">
            <div><dt>College</dt><dd>{college.name}</dd></div>
            <div><dt>City</dt><dd>{college.city || "Not specified"}</dd></div>
            <div><dt>Time zone</dt><dd>{college.timeZone}</dd></div>
          </dl>
        </article>
      )}
      {step === 1 && (
        <article className="card org-form-card">
          <p className="eyebrow">Step 2</p>
          <h3>Name your hostel</h3>
          <p className="sub">Use the block, wing, or hostel name your college residents recognize.</p>
          <label className="form-field">
            <span>Hostel or block name</span>
            <input required maxLength={80} value={draft.name}
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
          </label>
          <label className="form-field">
            <span>Number of floors</span>
            <input type="number" min={1} max={30} value={draft.floors.length}
              onChange={(event) => changeFloorCount(event.target.value)} />
          </label>
          <label className="org-toggle">
            <input type="checkbox" checked={draft.groundIncluded}
              onChange={(event) => changeGroundIncluded(event.target.checked)} />
            <span><b>Ground floor is included</b><small>Otherwise numbering starts at 1st floor.</small></span>
          </label>
        </article>
      )}
      {step === 2 && (
        <div className="org-floor-list">
          <div className="org-summary">
            <b>{draft.floors.length} floors · {totalAreas} bath areas · {totalBathrooms} bathrooms</b>
            <span>About {totalBathrooms * 53} sessions per day</span>
          </div>
          {draft.floors.map((floor, floorIndex) => (
            <article className="card org-floor-card" key={floor.id || floorIndex}>
              <div className="org-row org-floor-title">
                <h3>{floor.label || `Floor ${floorIndex + 1}`}</h3>
                <label className="form-field org-count-field">
                  <span>Bath areas</span>
                  <input type="number" min={1} max={12} value={floor.areas.length}
                    onChange={(event) => {
                      const count = Math.max(1, Math.min(12, Number.parseInt(event.target.value, 10) || 1));
                      updateFloor(floorIndex, (current) => ({
                        ...current,
                        areas: resize(current.areas, count, makeArea)
                      }));
                    }} />
                </label>
                <div className="row">
                  {floorIndex > 0 && <button className="btn sm" onClick={() => copyPreviousFloor(floorIndex)}>
                    <Copy size={14} /> Copy previous floor
                  </button>}
                  <button className="btn sm" onClick={() => copyToAllFloors(floorIndex)}>
                    <Copy size={14} /> Copy to all floors
                  </button>
                </div>
              </div>
              <div className="org-area-grid">
                {floor.areas.map((area, areaIndex) => (
                  <div className="org-area-card" key={area.id || areaIndex}>
                    <label className="form-field">
                      <span>Bath area name</span>
                      <input maxLength={80} value={area.name}
                        onChange={(event) => updateArea(floorIndex, areaIndex, (current) => ({
                          ...current, name: event.target.value
                        }))} />
                    </label>
                    <label className="form-field">
                      <span>Bathrooms</span>
                      <input type="number" min={1} max={20} value={area.bathrooms.length}
                        onChange={(event) => {
                        const count = Math.max(1, Math.min(20, Number.parseInt(event.target.value, 10) || 1));
                          updateArea(floorIndex, areaIndex, (current) => ({
                            ...current,
                            bathrooms: resize(current.bathrooms, count, (index) => ({
                              label: `Bathroom ${index + 1}`
                            }))
                          }));
                        }} />
                    </label>
                    {area.bathrooms.map((bathroom, bathroomIndex) => (
                      <label className="form-field" key={bathroom.id || bathroomIndex}>
                        <span>Bathroom {bathroomIndex + 1} label</span>
                        <input maxLength={80} value={bathroom.label}
                          onChange={(event) => updateArea(floorIndex, areaIndex, (current) => ({
                            ...current,
                            bathrooms: current.bathrooms.map((item, index) =>
                              index === bathroomIndex ? { ...item, label: event.target.value } : item
                            )
                          }))} />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
      {step === 3 && (
        <article className="card org-form-card">
          <p className="eyebrow">Step 4</p>
          <h3>Review and publish</h3>
          <p className="sub">{draft.name || "Unnamed hostel"} · {draft.floors.length} floors · {totalAreas} bath areas · {totalBathrooms} bathrooms</p>
          <div className="org-review-list">
            {draft.floors.map((floor) => (
              <div key={floor.id || floor.label}>
                <b>{floor.label}</b>
                <span>{floor.areas.map((area) => `${area.name} (${area.bathrooms.length})`).join(" · ")}</span>
              </div>
            ))}
          </div>
          <p className="org-callout">Publishing makes this hostel available to residents of {college.name}. You can edit or archive it later.</p>
        </article>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="org-step-actions">
        <button className="btn" onClick={() => step === 0 ? closeEditor() : setStep((current) => current - 1)}>
          <ArrowLeft size={15} /> {step === 0 ? "Cancel" : "Back"}
        </button>
        {step < 3 ? (
          <button className="btn primary" onClick={() => {
            if (step === 1 && draft.name.trim().length < 1) {
              setError("Enter a hostel or block name to continue.");
              return;
            }
            if (step === 2 && draft.floors.some((floor) =>
              floor.areas.some((area) => !area.name.trim() || area.bathrooms.some((bathroom) => !bathroom.label.trim()))
            )) {
              setError("Add a name for every bath area and bathroom.");
              return;
            }
            setError("");
            setStep((current) => current + 1);
          }}>
            Continue <ArrowRight size={15} />
          </button>
        ) : (
          <button className="btn primary" onClick={save} disabled={busy}>
            <Save size={15} /> {busy ? "Saving…" : editing.published ? "Save changes" : "Save and publish"}
          </button>
        )}
      </div>
    </section>
  );
}
