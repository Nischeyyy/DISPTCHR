"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";

export type Range = [number, number];
export function DualRangeSlider({ min = 0, max = 100, step = 1, value, onChange,
  format = String, label = "Range", className }: {
  min?: number; max?: number; step?: number; value: Range;
  onChange: (next: Range) => void; format?: (n: number) => string; label?: string; className?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; thumb: 0 | 1 | null } | null>(null);
  if (!(max > min && step > 0)) return null;
  const pct = (v: number) => 100 * (v - min) / (max - min);
  function place(i: 0 | 1, raw: number) {
    const snapped = +(min + Math.round((raw - min) / step) * step).toFixed(9);
    const v = raw >= max ? max : Math.min(max, Math.max(min, snapped));
    onChange(i === 0 ? [Math.min(v, value[1]), value[1]] : [value[0], Math.max(v, value[0])]);
  }
  function move(e: React.PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || e.pointerId !== active.pointer) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = min + (e.clientX - rect.left) / rect.width * (max - min);
    if (active.thumb === null) {
      if (value[0] === value[1] && Math.abs(raw - value[0]) < step / 2) return;
      active.thumb = raw <= (value[0] + value[1]) / 2 ? 0 : 1;
      track.current?.querySelectorAll<HTMLElement>('[role=slider]')[active.thumb].focus({ preventScroll: true });
    }
    place(active.thumb, raw);
  }
  function onKey(i: 0 | 1, e: React.KeyboardEvent) {
    const big = Math.max(step, (max - min) / 10);
    const keys = new Map([["ArrowRight",step],["ArrowUp",step],["ArrowLeft",-step],["ArrowDown",-step],
      ["PageUp",big],["PageDown",-big],["Home",min - value[i]],["End",max - value[i]]]);
    const delta = keys.get(e.key);
    if (delta === undefined) return;
    e.preventDefault();
    place(i, value[i] + delta);
  }
  return <div className={cn("dual-range", className)} role="group" aria-label={label}>
    <div className="range-caption"><strong>{label}</strong><span>{format(value[0])} – {format(value[1])}</span></div>
    <div ref={track} className="range-track" onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { pointer: e.pointerId, thumb: null };
      move(e);
    }} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }} onPointerUp={e => { move(e); drag.current = null; }}>
      <span className="range-fill" style={{ left: pct(value[0]) + "%", width: pct(value[1]) - pct(value[0]) + "%" }} />
      {([0, 1] as const).map(i => <div key={i} role="slider" tabIndex={0}
        aria-label={label + (i ? " maximum" : " minimum")} aria-valuemin={i ? value[0] : min}
        aria-valuemax={i ? max : value[1]} aria-valuenow={value[i]} aria-valuetext={format(value[i])}
        onKeyDown={e => onKey(i, e)} style={{ left: pct(value[i]) + "%" }} />)}
    </div>
  </div>;
}

export function RangeFilter({ label, min = 0, max, step = 1, format, value, onChange }: {
  label: string; min?: number; max: number; step?: number; format: (n: number) => string;
  value: Range | null; onChange: (range: Range | null) => void;
}) {
  if (max <= min) return null;
  return <div className="range-filter">
    <DualRangeSlider {...{ label, min, max, step, format }} value={value ?? [min, max]}
      onChange={next => onChange(next[0] === min && next[1] === max ? null : next)} />
    <button type="button" disabled={!value} onClick={() => onChange(null)}>Reset</button>
  </div>;
}
export default DualRangeSlider;
