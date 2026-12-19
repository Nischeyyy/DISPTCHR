"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

export interface PlanOption {
  value: string;
  name: string;
  price?: string;
  description: string;
  badge?: string;
}

export function PlanRadioCards({ options, value, onChange, label = "Choose a plan", className, name }: {
  options: PlanOption[];
  value: string;
  onChange: (value: string) => void;
  label?: string;
  className?: string;
  name?: string;
}) {
  const id = useId();
  return <fieldset className={cn("plan-options", className)}>
    <legend>{label}</legend>
    {options.map((o, index) => <label key={o.value} data-selected={o.value === value}>
      <input type="radio" name={name ?? id} value={o.value} checked={o.value === value}
        aria-label={o.name} aria-describedby={id + "-" + index} onChange={() => onChange(o.value)} />
      <span aria-hidden className="plan-dot" />
      <span><strong>{o.name}{o.badge && <span className="plan-badge">{o.badge}</span>}</strong>
        <span id={id + "-" + index}>{o.description}</span></span>
      {o.price && <b>{o.price}</b>}
    </label>)}
  </fieldset>;
}
export default PlanRadioCards;
