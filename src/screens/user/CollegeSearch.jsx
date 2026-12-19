import { useEffect, useRef, useState } from "react";
import { Building2, Check, ChevronDown, LoaderCircle, RotateCw, Search, X } from "lucide-react";
import { apiRequest } from "../../api.js";

function Highlight({ text, query }) {
  const index = text.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase());
  if (index < 0 || !query.trim()) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.trim().length)}</mark>
      {text.slice(index + query.trim().length)}
    </>
  );
}

export default function CollegeSearch({ value, onSelect }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [retry, setRetry] = useState(0);
  const inputRef = useRef(null);
  const normalizedLength = query.trim().length;

  useEffect(() => {
    if (value || normalizedLength < 2) {
      setResults([]);
      setLoading(false);
      setError("");
      setOpen(false);
      return undefined;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      apiRequest(`/api/colleges?q=${encodeURIComponent(query.trim())}`, {
        signal: controller.signal
      }).then((result) => {
        setResults(result.colleges || []);
        setOpen(true);
        setActiveIndex(-1);
      }).catch((requestError) => {
        if (requestError.name !== "AbortError") {
          setResults([]);
          setError(requestError.message || "Couldn't search colleges.");
          setOpen(true);
        }
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, retry, value, normalizedLength]);

  function choose(college) {
    onSelect(college);
    setQuery("");
    setResults([]);
    setOpen(false);
    setActiveIndex(-1);
  }

  function onKeyDown(event) {
    if (event.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (event.key === "ArrowDown" && open && results.length) {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp" && open && results.length) {
      event.preventDefault();
      setActiveIndex((index) => index <= 0 ? results.length - 1 : index - 1);
    } else if (event.key === "Enter" && open && activeIndex >= 0) {
      event.preventDefault();
      choose(results[activeIndex]);
    }
  }

  if (value) {
    return (
      <div className="college-selected">
        <span className="college-selected-icon"><Building2 size={17} /></span>
        <span><b>{value.name}</b><small>{value.city || "City not specified"}</small></span>
        <Check size={16} className="college-selected-check" />
        <button className="text-link" onClick={() => {
          onSelect(null);
          setQuery("");
          window.setTimeout(() => inputRef.current?.focus(), 0);
        }}>Change</button>
      </div>
    );
  }

  return (
    <div className="college-search">
      <label className="form-field" htmlFor="college-search-input">
        <span>Find your college</span>
        <span className="college-search-input-wrap">
          <Search size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            id="college-search-input"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls="college-search-listbox"
            aria-activedescendant={activeIndex >= 0 ? `college-option-${activeIndex}` : undefined}
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(event.target.value.trim().length >= 2);
              setActiveIndex(-1);
            }}
            onFocus={() => {
              if (query.trim().length >= 2) setOpen(true);
            }}
            onKeyDown={onKeyDown}
            placeholder="Type at least 2 characters"
          />
          {loading && <LoaderCircle size={17} className="spin" aria-label="Searching" />}
          {!loading && query && <button type="button" className="college-clear" aria-label="Clear search"
            onClick={() => { setQuery(""); setResults([]); setOpen(false); }}>
            <X size={15} />
          </button>}
        </span>
      </label>
      {open && normalizedLength >= 2 && (
        <ul className="college-popover" id="college-search-listbox" role="listbox" aria-label="College search results">
          {loading ? (
            <li className="college-state" role="status"><span className="skeleton-line" /> Searching colleges…</li>
          ) : error ? (
            <li className="college-state college-error" role="option" aria-selected="false">
              <span>{error}</span>
              <button className="btn sm" onClick={() => setRetry((current) => current + 1)}>
                <RotateCw size={14} /> Retry
              </button>
            </li>
          ) : results.length ? results.map((college, index) => (
            <li key={college.id} id={`college-option-${index}`} role="option"
              aria-selected={activeIndex === index} className={activeIndex === index ? "active" : ""}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(college)}>
              <span className="college-option-icon"><Building2 size={17} /></span>
              <span className="college-option-copy">
                <b><Highlight text={college.name} query={query} /></b>
                <small>{college.city || "City not specified"} · {college.hostelCount} {college.hostelCount === 1 ? "hostel" : "hostels"}</small>
              </span>
              <ChevronDown size={15} className="college-option-arrow" />
            </li>
          )) : (
            <li className="college-state" role="option" aria-selected="false">
              Your College May not be using this app
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
