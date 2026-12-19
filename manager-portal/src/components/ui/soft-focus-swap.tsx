"use client";

import { AnimatePresence, motion, useInView, useReducedMotion, type Variants } from "motion/react";
import { useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SoftFocusSwapProps {
  children: ReactNode;
  loading?: boolean;
  fallback?: ReactNode;
  /** Initial blur in pixels. */
  blur?: number;
  /** Fade duration and delay in seconds. */
  duration?: number;
  delay?: number;
  offset?: number;
  direction?: "up" | "down" | "left" | "right" | "none";
  inView?: boolean;
  once?: boolean;
  loadingLabel?: string;
  className?: string;
}

function DefaultFallback() {
  return (
    <div className="space-y-2.5 motion-safe:animate-pulse" aria-hidden="true">
      <div className="h-3.5 w-3/4 rounded-full bg-muted" />
      <div className="h-3.5 w-full rounded-full bg-muted" />
      <div className="h-3.5 w-2/3 rounded-full bg-muted" />
    </div>
  );
}

export default function SoftFocusSwap({
  children, loading = false, fallback, blur = 10, duration = 0.5, delay = 0,
  offset = 10, direction = "up", inView = true, once = true,
  loadingLabel = "Loading content", className,
}: SoftFocusSwapProps) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once, margin: "0px 0px -40px 0px" });
  const reduce = useReducedMotion();
  const visible = reduce || !inView || seen;
  const axis = direction === "left" || direction === "right" ? "x" : "y";
  const sign = direction === "down" || direction === "right" ? -1 : 1;
  const shift = reduce || direction === "none" ? 0 : offset * sign;
  const soft = reduce ? "none" : `blur(${blur}px)`;
  const variants: Variants = {
    hidden: { opacity: 0, filter: soft, [axis]: shift },
    visible: { opacity: 1, filter: reduce ? "none" : "blur(0px)", x: 0, y: 0, transitionEnd: { filter: "none" } },
    exit: { opacity: 0, filter: soft, [axis]: -shift / 2, pointerEvents: "none" },
  };

  return (
    <div ref={ref} aria-busy={loading} className={cn("grid min-w-0", className)}>
      <AnimatePresence>
        <motion.div
          key={loading ? "fallback" : "content"}
          role={loading ? "status" : undefined}
          className="min-w-0 [grid-area:1/1]"
          variants={variants}
          initial={reduce ? false : "hidden"}
          animate={visible ? "visible" : "hidden"}
          exit="exit"
          transition={reduce ? { duration: 0 } : loading
            ? { duration: duration * 0.6, ease: "easeOut" }
            : { duration, delay, ease: [0.22, 1, 0.36, 1] }}
        >
          {loading ? <>
            <span className="sr-only">{loadingLabel}</span>
            {fallback ?? <DefaultFallback />}
          </> : children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
