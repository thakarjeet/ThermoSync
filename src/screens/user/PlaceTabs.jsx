import { useRef } from "react";

const STATE_LABELS = {
  available: "Free now",
  fully_booked: "Fully booked",
  in_use: "In use",
  held: "Reserved",
  cleaning: "Cleaning break",
  running: "Session in progress",
  idle: "Ready",
  closed: "Closed"
};

function AccessibleTabs({ label, items, selected, onSelect, renderItem }) {
  const refs = useRef([]);

  function onKeyDown(event, index) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    const item = items[next];
    onSelect(item.id);
    refs.current[next]?.focus();
  }

  if (!items.length) return null;
  const idPrefix = label.toLowerCase().replaceAll(" ", "-");
  return (
    <div className="place-tablist" role="tablist" aria-label={label}>
      {items.map((item, index) => (
        <button
          key={item.id}
          ref={(element) => { refs.current[index] = element; }}
          id={`${idPrefix}-tab-${item.id}`}
          role="tab"
          aria-selected={selected === item.id}
          aria-controls={`${idPrefix}-panel`}
          tabIndex={selected === item.id ? 0 : -1}
          className={`place-tab ${selected === item.id ? "active" : ""}`}
          onClick={() => onSelect(item.id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {renderItem(item)}
        </button>
      ))}
    </div>
  );
}

export default function PlaceTabs({
  areas,
  availability,
  selectedAreaId,
  selectedBathroomId,
  onSelectArea,
  onSelectBathroom
}) {
  const areaBathrooms = (areas.find((area) => area.id === selectedAreaId)?.bathrooms || [])
    .filter((bathroom) => !bathroom.archived);
  const availabilityById = new Map(
    availability.map((item) => [item.bathroomId, item])
  );

  const activeAreas = areas.filter((area) =>
    !area.archived && area.bathrooms.some((bathroom) => !bathroom.archived)
  );

  return (
    <section className="place-tabs" aria-label="Select a bath area and bathroom">
      <div
        className="place-tab-group"
        role="tabpanel"
        id="bath-areas-panel"
        aria-labelledby={selectedAreaId ? `bath-areas-tab-${selectedAreaId}` : undefined}
      >
        <p className="eyebrow">Bath areas</p>
        <AccessibleTabs
          label="Bath areas"
          items={activeAreas}
          selected={selectedAreaId}
          onSelect={onSelectArea}
          renderItem={(area) => {
            const areaAvailability = area.bathrooms
              .filter((bathroom) => !bathroom.archived)
              .map((bathroom) => availabilityById.get(bathroom.id));
            const free = areaAvailability.filter((item) => item?.openSessionCount > 0).length;
            return <><span>{area.name}</span><small>{free}/{areaAvailability.length} free</small></>;
          }}
        />
      </div>
      <div
        className="place-tab-group"
        role="tabpanel"
        id="bathrooms-panel"
        aria-labelledby={`bathrooms-tab-${selectedBathroomId}`}
      >
        <p className="eyebrow">Bathrooms</p>
        <AccessibleTabs
          label="Bathrooms"
          items={areaBathrooms}
          selected={selectedBathroomId}
          onSelect={onSelectBathroom}
          renderItem={(bathroom) => {
            const item = availabilityById.get(bathroom.id);
            return (
              <>
                <i className={`place-status-dot ${item?.state || "closed"}`} aria-hidden="true" />
                <span>{bathroom.label}</span>
                <small>{item?.openSessionCount ?? 0} open</small>
                <span className="sr">{STATE_LABELS[item?.state] || "Unavailable"}</span>
              </>
            );
          }}
        />
      </div>
    </section>
  );
}
