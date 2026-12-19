"use client";

import * as React from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronDown, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type Action = { label: string; run: () => void };
type Part = { label: string; count: number };
export type Metric = {
  title: string; icon: LucideIcon; value: number; caption: string;
  action?: Action; chips: { label: string; value: number; action?: Action }[];
};
export type Activity = {
  title: string; unit: "months" | "days"; series: { date: string; first: number; second: number }[];
  labels: [string, string]; onSelect?: (date: string) => void; note?: string;
};
type Mix = { title: string; parts: Part[]; caption: string };
export interface AgencyDashboardProps {
  metrics: Metric[]; activity?: Activity; mix?: Mix | ((series: Activity["series"]) => Mix); children?: React.ReactNode; className?: string;
}

const fmt = (value: number) => value.toLocaleString("en-CA", { maximumFractionDigits: 2 });

function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("forest-panel rounded-[22px] bg-background text-foreground", className)}>{children}</section>;
}

function DotHistogram({ values }: { values: number[] }) {
  const max = Math.max(...values, 1);
  return <div className="forest-dots" aria-hidden>
    {values.map((value, i) => <div key={i}>
      {Array.from({ length: 6 }, (_, j) =>
        <span key={j} style={{ opacity: j < Math.ceil(6 * value / max) ? 1 - j * .09 : .12 }} />)}
    </div>)}
  </div>;
}

function Summary({ metric: m, values }: { metric: Metric; values?: number[] }) {
  return <Panel className="forest-summary">
    <div className="forest-row">
      <h2><m.icon size={18} aria-hidden />{m.title}</h2>
      {m.action && <button className="forest-jump" type="button" aria-label={m.action.label}
        title={m.action.label} onClick={m.action.run}><ArrowUpRight size={17} /></button>}
    </div>
    <div className="forest-row">
      <div><strong className="forest-value">{fmt(m.value)}</strong><p>{m.caption}</p></div>
      {values?.length ? <DotHistogram values={values} /> : null}
    </div>
    <div className="forest-chips">{m.chips.map(({ label, value, action }) => {
      const content = <>{label} <b>{fmt(value)}</b></>;
      return action ? <button type="button" key={label} title={action.label} onClick={action.run}>{content}</button>
        : <span key={label}>{content}</span>;
    })}</div>
  </Panel>;
}

function Timeline({ activity: a, points, short, setShort }: {
  activity: Activity; points: Activity["series"]; short: boolean; setShort: (value: boolean) => void;
}) {
  const [focus, setFocus] = React.useState<number | null>(null);
  const monthly = a.unit === "months";
  const max = Math.max(1, ...points.map(p => p.first + p.second));
  const dateLabel = (date: string, full = false) => new Date(date + "T12:00:00Z").toLocaleDateString("en-CA", {
    timeZone: "UTC", month: monthly || full ? "short" : undefined,
    day: monthly ? undefined : "numeric", year: full ? "numeric" : undefined,
  });
  return <Panel className="forest-chart">
    <div className="forest-row">
      <h2>{a.title}</h2>
      {!!a.series.length && <label className="forest-select">
        <select aria-label="Chart period" value={short ? "short" : "full"}
          onChange={e => { setFocus(null); setShort(e.target.value === "short"); }}>
          <option value="full">{a.series.length} {a.unit}</option>
          <option value="short">{Math.ceil(a.series.length / 2)} {a.unit}</option>
        </select><ChevronDown size={14} aria-hidden />
      </label>}
    </div>
    {points.length ? <>
      <p>{dateLabel(points[0].date, true)} – {dateLabel(points[points.length - 1].date, true)}{a.note}</p>
      <div className="forest-legend">{a.labels.map((name, i) => <span key={name}><i />{name}
        <b>{fmt(points.reduce((n, p) => n + (i ? p.second : p.first), 0))}</b></span>)}</div>
      <div className="forest-plot">
        {points.map(({ date, first, second }, i) => {
          const total = first + second;
          const description = dateLabel(date, true) + " · " + a.labels[0] + " " + fmt(first) + " · " + a.labels[1] + " " + fmt(second);
          const Bar = a.onSelect ? "button" : "div";
          return <Bar key={date} className="forest-column" tabIndex={0}
            aria-label={description} role={a.onSelect ? undefined : "img"}
            onClick={a.onSelect ? () => a.onSelect?.(date) : undefined}
            onMouseEnter={() => setFocus(i)} onMouseLeave={() => setFocus(null)}
            onFocus={() => setFocus(i)} onBlur={() => setFocus(null)}>
            <span className="forest-track">
              <span className="forest-stack" style={{ height: (100 * total / max) + "%" }}>
                <i style={{ flex: second }} /><i style={{ flex: first }} />
              </span>
            </span>
            <span className="forest-tick">{dateLabel(date)}</span>
          </Bar>;
        })}
        {focus !== null && points[focus] && <span className="forest-tooltip" aria-hidden>
          {dateLabel(points[focus].date, true)} · {a.labels[0]} {fmt(points[focus].first)} · {a.labels[1]} {fmt(points[focus].second)}
        </span>}
      </div>
    </> : <p className="forest-empty">No dated entries in the latest timesheet.</p>}
  </Panel>;
}

function Breakdown({ mix }: { mix: Mix }) {
  const total = mix.parts.reduce((n, p) => n + p.count, 0);
  const top = mix.parts[0];
  return <Panel className="forest-mix">
    <h2>{mix.title}</h2>
    {total ? <>
      <strong className="forest-value">{fmt(Math.round(1000 * top.count / total) / 10)}<small>%</small></strong>
      <p><b>{top.label}</b> · {mix.caption}</p>
      <div className="forest-ratio" aria-hidden>{mix.parts.map((part, i) =>
        <i key={i} style={{ flex: part.count }} />)}</div>
      {mix.parts.map((part, i) => <div key={i} className="forest-part">
        <i /><span title={part.label}>{part.label}</span><b>{fmt(part.count)}</b>
      </div>)}
    </> : <p className="forest-empty">No {mix.caption}.</p>}
  </Panel>;
}

type Row = { id: string; cells: React.ReactNode[]; status: string; order: number };
export function RecentRecords({ title, headings, rows, empty, action }: {
  title: string; headings: string[]; rows: Row[]; empty: string; action?: Action;
}) {
  const [filter, setFilter] = React.useState("");
  const [desc, setDesc] = React.useState(true);
  const statuses = [...new Set(rows.map(r => r.status))].sort();
  const active = statuses.includes(filter) ? filter : "";
  const shown = rows.filter(r => !active || r.status === active).sort((a, b) => desc ? b.order - a.order : a.order - b.order);
  const Sort = desc ? ArrowDown : ArrowUp;
  return <Panel className="forest-records">
    <div className="forest-row">
      <h2>{title}</h2>
      <div className="forest-options">
        {statuses.length > 1 && <label className="forest-select">
          <select aria-label={title + " status"} value={active} onChange={e => setFilter(e.target.value)}>
            <option value="">All statuses</option>
            {statuses.map(s => <option key={s}>{s}</option>)}
          </select><ChevronDown size={14} aria-hidden />
        </label>}
        {action && <button type="button" className="forest-link" onClick={action.run}>{action.label} <ArrowUpRight size={15} /></button>}
      </div>
    </div>
    {shown.length ? <div className="forest-scroll"><table><thead><tr>
      {headings.map((heading, i) => i === headings.length - 1 ?
        <th key={heading} aria-sort={desc ? "descending" : "ascending"}>
          <button type="button" onClick={() => setDesc(!desc)}>{heading}<Sort size={14} /></button>
        </th> : <th key={heading}>{heading}</th>)}
    </tr></thead><tbody>
      {shown.map(row => <tr key={row.id}>{row.cells.map((cell, i) =>
        <td key={headings[i]}>{cell}</td>)}</tr>)}
    </tbody></table></div> : <p className="forest-empty">{empty}</p>}
  </Panel>;
}

export function AgencyDashboard({ metrics, activity, mix, className, children }: AgencyDashboardProps) {
  const [short, setShort] = React.useState(false);
  const points = activity?.series.map(p => p.first + p.second);
  const series = activity?.series ?? [];
  const visible = short ? series.slice(-Math.ceil(series.length / 2)) : series;
  const breakdown = typeof mix === "function" ? mix(visible) : mix;
  return <div className={cn("forest-dashboard @container grid gap-5", className)}>
    {!!metrics.length && <div className="forest-metrics">
      {metrics.map((metric, i) => <Summary key={metric.title} metric={metric} values={i === 0 ? points : undefined} />)}
    </div>}
    {activity && <div className={cn("grid min-w-0 gap-5", mix && "@[760px]:grid-cols-[1.75fr_1fr]")}>
      <Timeline activity={activity} points={visible} short={short} setShort={setShort} />
      {breakdown && <Breakdown mix={breakdown} />}
    </div>}
    {children}
  </div>;
}

export default AgencyDashboard;
