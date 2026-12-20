"use client";

import { useEffect, useState } from "react";
import { Building2, CalendarDays } from "lucide-react";
import { Map, MapMarker, MarkerContent, useMap } from "./map";
import type { Pin } from "./schedule-map";

type Props = { pins: Pin[]; selected?: Pin; choose: (key: string) => void; reset: number };

function Locations({ pins, selected, choose, reset }: Props) {
  const { map, mapLib } = useMap();
  useEffect(() => {
    if (!map || !mapLib) return;
    const zoom = new mapLib.NavigationControl({ showCompass: false });
    map.addControl(zoom, "top-right");
    return () => { if (map.hasControl(zoom)) map.removeControl(zoom); };
  }, [map, mapLib]);

  // Preserve the user's zoom and pan on background refreshes with unchanged coordinates.
  const bounds = JSON.stringify(pins.map(pin => pin.coordinates));
  const [lng, lat] = selected?.coordinates ?? [];
  useEffect(() => {
    if (!map || !mapLib) return;
    const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 340;
    if (lng !== undefined && lat !== undefined) {
      map.easeTo({ center: [lng, lat], zoom: Math.max(15, map.getZoom()), duration });
    } else {
      const extent = new mapLib.LngLatBounds();
      for (const point of JSON.parse(bounds)) extent.extend(point);
      map.fitBounds(extent, { maxZoom: 15, padding: 56, duration: 0 });
    }
  }, [map, mapLib, bounds, lng, lat, reset]);

  return pins.map(({ key, coordinates, kind, label }) => {
    const Icon = kind === "site" ? Building2 : CalendarDays;
    return <MapMarker key={key} longitude={coordinates[0]} latitude={coordinates[1]}>
      <MarkerContent>
        <button type="button" className="schedule-map-pin" title={label} aria-label={label}
          aria-pressed={selected?.key === key} onClick={() => choose(key)}>
          <Icon size={17} aria-hidden />
        </button>
      </MarkerContent>
    </MapMarker>;
  });
}

export default function MapCanvas(props: Props) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => setFailed(true), 15000);
    return () => window.clearTimeout(timer);
  }, [ready]);
  if (failed) return <p role="status">Map unavailable. Choose a location from the list below.</p>;
  return <Map theme="light" center={props.pins[0].coordinates} zoom={14} scrollZoom={false}
    dragRotate={false} pitchWithRotate={false} onReady={() => setReady(true)}>
    <Locations {...props} />
  </Map>;
}
