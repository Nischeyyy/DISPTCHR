"use client";
import LoadingState from "./loading-state";

import { Component, lazy, Suspense, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, Map as MapIcon, Scan } from "lucide-react";
import "./schedule-map.css";

const MapCanvas = lazy(() => import("./schedule-map-canvas"));

type Location = {
  id: string;
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

export type Pin = {
  key: string;
  coordinates: [number, number];
  label: string;
  kind: "site" | "project";
};

function pinsFor(records: Location[], kind: Pin["kind"]) {
  return records.flatMap((record): (Pin & { record: Location })[] => {
    const { latitude, longitude } = record;
    if (typeof latitude !== "number" || typeof longitude !== "number" ||
        !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return [];
    return [{
      key: kind + ":" + record.id, coordinates: [longitude, latitude], kind, record,
      label: record.name + (kind === "site" ? " · Site" : " · Assignment"),
    }];
  });
}

class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <p role="status">Map unavailable. Choose a location from the list below.</p>
      : this.props.children;
  }
}

export function ScheduleMap({ sites, projects, onChoose, actionLabel }: {
  sites: Location[];
  projects: Location[];
  onChoose?: (id: string, kind: Pin["kind"]) => void;
  actionLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const [reset, setReset] = useState(0);
  const pins = [...pinsFor(sites, "site"), ...pinsFor(projects, "project")];
  const total = sites.length + projects.length;
  const selected = pins.find(pin => pin.key === selection);
  if (!total) return null;

  return <section className="schedule-map" aria-label="Work locations">
    <button type="button" className="schedule-map-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <MapIcon size={17} aria-hidden />
      {open ? "Hide map" : "Show map"}
      <span>{pins.length === total ? total : pins.length + " of " + total} {total === 1 ? "location" : "locations"}</span>
      <ChevronDown size={15} aria-hidden />
    </button>
    {open && (pins.length ? <>
      <div className="schedule-map-canvas">
        <MapBoundary>
          <Suspense fallback={<LoadingState title="Loading map" detail="Locating sites and assignments." compact />}>
            <MapCanvas pins={pins} selected={selected} choose={setSelection} reset={reset} />
          </Suspense>
        </MapBoundary>
      </div>
      <div className="schedule-map-tools">
        <button type="button" aria-label="Fit all locations" title="Fit all locations"
          onClick={() => { setSelection(""); setReset(value => value + 1); }}><Scan size={17} /></button>
        <div>
          <select aria-label="Map location" value={selected?.key ?? ""} onChange={e => setSelection(e.target.value)}>
            <option value="">All mapped locations</option>
            {pins.map(pin => <option key={pin.key} value={pin.key}>{pin.label}</option>)}
          </select>
          {selected && <small>{selected.record.address}</small>}
        </div>
        {selected && onChoose && <button type="button" className="schedule-map-action"
          onClick={() => onChoose(selected.record.id, selected.kind)}>{actionLabel}<ArrowUpRight size={15} /></button>}
      </div>
    </> : <p role="status">These locations have no saved coordinates.</p>)}
  </section>;
}
