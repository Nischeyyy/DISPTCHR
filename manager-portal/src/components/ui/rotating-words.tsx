"use client";

import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import { cn } from "@/lib/utils";

export function RotatingWords({
  before = "Build",
  words = ["faster", "cleaner", "bolder", "together"],
  after = "interfaces.",
  interval = 2200,
  className,
  wordClassName,
}: {
  before?: string;
  words?: string[];
  after?: string;
  /** Milliseconds each word stays. */
  interval?: number;
  className?: string;
  wordClassName?: string;
}) {
  const [index, setIndex] = useState(0);
  const count = words.length;
  const i = index < count ? index : 0;

  useEffect(() => {
    if (count < 2 || !Number.isFinite(interval) || interval <= 0) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: number | undefined;
    function updateTimer() {
      window.clearInterval(timer);
      if (!motion.matches) {
        timer = window.setInterval(() => setIndex((v) => (v + 1) % count), interval);
      }
    }
    updateTimer();
    motion.addEventListener("change", updateTimer);
    return () => {
      motion.removeEventListener("change", updateTimer);
      window.clearInterval(timer);
    };
  }, [count, interval]);

  return (
    <h2 className={cn("text-4xl font-semibold tracking-tight sm:text-6xl", className)}>
      <span className="sr-only">
        {before} {words.join(", ")} {after}
      </span>
      <span aria-hidden className="inline-flex flex-wrap items-baseline justify-center gap-x-[0.25em]">
        {before && <span>{before}</span>}
        {count > 0 && (
          <span className="relative inline-grid h-[1.15em] overflow-hidden align-bottom">
            {words.map((w, k) => (
              <span
                key={k}
                className={cn(
                  "col-start-1 row-start-1 bg-linear-to-r from-indigo-500 via-sky-500 to-emerald-500 bg-clip-text text-transparent transition-all duration-500 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none",
                  wordClassName,
                  k === i ? "translate-y-0 opacity-100 blur-0" : k === (i - 1 + count) % count ? "-translate-y-full opacity-0 blur-sm" : "translate-y-full opacity-0 blur-sm",
                )}
              >
                {w}
              </span>
            ))}
          </span>
        )}
        {after && <span>{after}</span>}
      </span>
    </h2>
  );
}

export default RotatingWords;

export function WorkspaceNames({ names }: { names: string[] }) {
  const [paused, setPaused] = useState(false);
  if (!names.length) return null;
  const label = paused ? "Resume workspace names" : "Pause workspace names";
  return (
    <div className="workspace-names">
      <RotatingWords
        before=""
        words={names}
        after=""
        interval={paused ? 0 : 3500}
        className="workspace-caption"
        wordClassName="bg-none text-muted-foreground"
      />
      {names.length > 1 && (
        <button type="button" title={label} aria-label={label} onClick={() => setPaused(!paused)}>
          {paused ? <Play size={13} aria-hidden /> : <Pause size={13} aria-hidden />}
        </button>
      )}
    </div>
  );
}
