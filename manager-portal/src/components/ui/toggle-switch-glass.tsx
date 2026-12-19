"use client";

import { cn } from "@/lib/utils";
import { useState, useRef, useEffect } from "react";
import { motion, useMotionValue, useSpring, useReducedMotion } from "motion/react";


export type ToggleSize = "sm" | "md" | "lg";


export type ToggleColorTheme = "default" | "success" | "warning" | "danger" | "purple" | "cyan";

const sizeConfig = {
  sm: { trackWidth: 51, trackHeight: 31, knobWidth: 27, knobMargin: 2, indicatorWidth: 2, indicatorHeight: 9, indicatorOffset: 11, circleSize: 7 },
  md: { trackWidth: 60, trackHeight: 33, knobWidth: 35, knobMargin: 2.5, indicatorWidth: 2, indicatorHeight: 10, indicatorOffset: 12, circleSize: 8 },
  lg: { trackWidth: 80, trackHeight: 36, knobWidth: 47, knobMargin: 3, indicatorWidth: 2, indicatorHeight: 13, indicatorOffset: 15.5, circleSize: 10.5 },
};

const colorThemes = {
  default: {
    light: { active: "#202020", inactive: "hsl(0, 0%, 90%)" },
    dark: { active: "#bdbdbd", inactive: "hsl(0, 0%, 25%)" },
  },
  success: {
    light: { active: "hsl(142, 76%, 36%)", inactive: "hsl(0, 0%, 90%)" },
    dark: { active: "hsl(142, 76%, 30%)", inactive: "hsl(0, 0%, 25%)" },
  },
  warning: {
    light: { active: "hsl(38, 92%, 50%)", inactive: "hsl(0, 0%, 90%)" },
    dark: { active: "hsl(38, 92%, 45%)", inactive: "hsl(0, 0%, 25%)" },
  },
  danger: {
    light: { active: "hsl(0, 84%, 60%)", inactive: "hsl(0, 0%, 90%)" },
    dark: { active: "hsl(0, 84%, 50%)", inactive: "hsl(0, 0%, 25%)" },
  },
  purple: {
    light: { active: "hsl(271, 91%, 65%)", inactive: "hsl(0, 0%, 90%)" },
    dark: { active: "hsl(271, 91%, 55%)", inactive: "hsl(0, 0%, 25%)" },
  },
  cyan: {
    light: { active: "hsl(187, 85%, 53%)", inactive: "hsl(0, 0%, 90%)" },
    dark: { active: "hsl(187, 85%, 43%)", inactive: "hsl(0, 0%, 25%)" },
  },
};

// Velocity threshold for drag-to-toggle (Settings.app behavior)
const VELOCITY_THRESHOLD = 200;

export interface ToggleSwitchProps {
  className?: string;
  isActive?: boolean;
  defaultActive?: boolean;
  name?: string;
  value?: string;
  offValue?: string;
  label?: string;
  disabled?: boolean;
  onChange?: (isActive: boolean) => void;
  darkMode?: boolean;
  glassEffect?: boolean;
  size?: ToggleSize;
  colorTheme?: ToggleColorTheme;
}

export default function ToggleSwitch({
  className, isActive: checked, defaultActive = false, onChange, label = "Toggle", name, value = "on", offValue,
  disabled, darkMode = false, glassEffect = true, size = "md", colorTheme = "default",
}: ToggleSwitchProps) {
  const [local, setLocal] = useState(defaultActive);
  const isActive = checked ?? local;
  const [isDragging, setIsDragging] = useState(false);
  const [isPressed, setIsPressed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const start = useRef<{ x: number; time: number } | null>(null);
  const suppressClick = useRef(false);
  const shouldReduceMotion = useReducedMotion();
  const { trackWidth, trackHeight, knobWidth, knobMargin, indicatorWidth, indicatorHeight, indicatorOffset, circleSize } = sizeConfig[size];
  const travel = trackWidth - knobWidth - knobMargin * 2;
  const motionX = useMotionValue(isActive ? travel : 0);
  const springX = useSpring(motionX, { stiffness: 750, damping: 38, mass: 0.6 });
  const mode = colorThemes[colorTheme][darkMode ? "dark" : "light"];
  const duration = shouldReduceMotion ? 0 : 0.15;

  useEffect(() => {
    if (!isDragging) motionX.set(isActive ? travel : 0);
  }, [isActive, isDragging, travel, motionX]);
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => setLocal(defaultActive);
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, [defaultActive]);

  function change(next: boolean) {
    if (disabled || next === isActive) return;
    if (checked === undefined) setLocal(next);
    onChange?.(next);
  }

  function endPointer(e: React.PointerEvent<HTMLInputElement>) {
    if (!start.current) return;
    const delta = e.clientX - start.current.x;
    if (e.type === "pointerup" && Math.abs(delta) > 4) {
      const velocity = delta * 1000 / Math.max(1, e.timeStamp - start.current.time);
      suppressClick.current = true;
      change(Math.abs(velocity) > VELOCITY_THRESHOLD ? delta > 0 : motionX.get() > travel / 2);
    }
    start.current = null;
    setIsPressed(false);
    setIsDragging(false);
  }

  return (
    <div className={cn("glass-toggle relative shrink-0 rounded-full", className)}
      style={{ width: trackWidth, height: trackHeight, opacity: disabled ? .5 : 1 }}
      data-name={isActive ? "Toggle-On" : "Toggle-Off"}>
      <input type="checkbox" role="switch" ref={input} name={name} value={value} aria-label={label}
        disabled={disabled} checked={isActive} onChange={e => { if (!suppressClick.current) change(e.target.checked); }}
        onClick={e => {
          if (suppressClick.current && e.detail) e.preventDefault();
          if (!e.detail) suppressClick.current = false;
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          suppressClick.current = false;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, time: e.timeStamp };
          setIsPressed(true);
        }}
        onPointerMove={e => {
          if (!start.current || !e.isPrimary) return;
          const delta = e.clientX - start.current.x;
          if (Math.abs(delta) <= 4 && !isDragging) return;
          setIsDragging(true);
          motionX.set(Math.max(0, Math.min(travel, (isActive ? travel : 0) + delta)));
        }}
        onPointerUp={endPointer} onPointerCancel={endPointer} onLostPointerCapture={endPointer} />
      {!isActive && offValue !== undefined && <input type="hidden" disabled={disabled} name={name} value={offValue} />}
      {/* Track */}
      <motion.div
        className="relative z-0 h-full w-full rounded-full"
        animate={{
          backgroundColor: isActive ? mode.active : mode.inactive,
          boxShadow: isPressed ? "0 0 0 2px rgba(0,0,0,0.08)" : "0 0 0 0px rgba(0,0,0,0)",
        }}
        transition={shouldReduceMotion ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }}
        data-name="Track"
      >
        {/* Track inner highlight for glass effect */}
        {glassEffect && (
          <div
            className="absolute inset-0 rounded-full pointer-events-none"
            style={{
              boxShadow: "inset 0 1px 2px rgba(255,255,255,0.15)",
            }}
          />
        )}

        {/* ON indicator: vertical line | on left */}
        <motion.div
          className="absolute pointer-events-none flex items-center justify-center"
          style={{
            left: `${indicatorOffset}px`,
            top: "50%",
            transform: "translateY(-50%)",
            width: `${indicatorWidth}px`,
            height: `${indicatorHeight}px`,
          }}
          animate={{
            opacity: isActive ? 1 : 0,
          }}
          transition={{ duration }}
        >
          <div
            className="w-full h-full"
            style={{
              backgroundColor: "#FFFFFF",
              borderRadius: "100px",
            }}
          />
        </motion.div>

        {/* OFF indicator: circle ○ on right */}
        <motion.div
          className="absolute pointer-events-none flex items-center justify-center"
          style={{
            right: `${indicatorOffset}px`,
            top: "50%",
            transform: "translateY(-50%)",
            width: `${circleSize}px`,
            height: `${circleSize}px`,
          }}
          animate={{
            opacity: isActive ? 0 : 0.5,
          }}
          transition={{ duration }}
        >
          <div
            className="rounded-full"
            style={{
              width: `${circleSize}px`,
              height: `${circleSize}px`,
              border: `${Math.max(1.5, circleSize * 0.15)}px solid`,
              borderColor: darkMode ? "rgba(255,255,255,0.5)" : "rgba(0,0,0,0.3)",
            }}
          />
        </motion.div>

        {/* Micro-highlight sweep */}
        {!shouldReduceMotion && (
          <motion.div
            key={String(isActive)} className="absolute rounded-full pointer-events-none"
            style={{
              height: "2px",
              top: "50%",
              marginTop: "-1px",
              background: "rgba(255,255,255,0.5)",
            }}
            initial={{
              width: "0%",
              left: isActive ? "10%" : "90%",
              opacity: 0,
            }}
            animate={{
              width: "80%",
              left: "10%",
              opacity: [0, 0.7, 0],
            }}
            transition={{ duration, ease: "easeOut" }}
          />
        )}
      </motion.div>

      {/* Knob */}
      <motion.div
        className="absolute rounded-full pointer-events-none"
        style={{
          x: shouldReduceMotion ? motionX : springX,
          width: `${knobWidth}px`,
          height: `${trackHeight - knobMargin * 2}px`,
          top: `${knobMargin}px`,
          left: `${knobMargin}px`,
          overflow: "visible",
        }}
        animate={{
          scale: shouldReduceMotion ? 1 : isDragging ? 1.15 : isPressed ? 1.05 : 1,
          boxShadow: isDragging
            ? "0 12px 40px -8px rgba(0, 0, 0, 0.35), 0 6px 16px -4px rgba(0, 0, 0, 0.2)"
            : "0 2px 8px rgba(0, 0, 0, 0.1)",
        }}
        transition={{ duration }}
        data-name="Knob"
      >
        {/* Knob base - 3D neumorphic pill shape */}
        <motion.div
          className="w-full h-full rounded-full relative overflow-hidden"
          animate={{
            backgroundColor: isDragging ? "rgba(255, 255, 255, 0.08)" : "#FAFAFA",
          }}
          transition={{ duration, ease: "easeOut" }}
          style={{
            backdropFilter: isDragging ? "blur(32px) brightness(1.1)" : "blur(0px)",
            WebkitBackdropFilter: isDragging ? "blur(32px) brightness(1.1)" : "blur(0px)",
            boxShadow: isDragging
              ? "0 8px 32px rgba(0, 0, 0, 0.2), 0 0 0 0.5px rgba(255, 255, 255, 0.25), inset 0 0 20px rgba(255, 255, 255, 0.12), inset 0 -2px 8px rgba(0, 0, 0, 0.1), inset 0 2px 8px rgba(255, 255, 255, 0.3)"
              : "0 4px 12px rgba(0, 0, 0, 0.15), 0 1px 3px rgba(0, 0, 0, 0.1), inset 0 -4px 8px rgba(0, 0, 0, 0.06)",
          }}
        >
          {/* Top highlight - curved shine for 3D effect */}
          <div
            className="absolute top-0 left-[10%] w-[80%] h-[45%] rounded-t-full pointer-events-none"
            style={{
              background: isDragging
                ? "linear-gradient(180deg, rgba(255,255,255,0.25) 0%, transparent 100%)"
                : "linear-gradient(180deg, rgba(255,255,255,1) 0%, rgba(255,255,255,0.6) 40%, transparent 100%)",
            }}
          />
          {/* Secondary highlight - subtle edge glow */}
          <div
            className="absolute top-[5%] left-[15%] w-[70%] h-[25%] rounded-full pointer-events-none"
            style={{
              background: "linear-gradient(180deg, rgba(255,255,255,0.9) 0%, transparent 100%)",
              filter: "blur(2px)",
            }}
          />
          {/* Bottom shadow for 3D depth */}
          <div
            className="absolute bottom-0 left-0 w-full h-[40%] rounded-b-full pointer-events-none"
            style={{
              background: isDragging
                ? "linear-gradient(to top, rgba(0,0,0,0.15) 0%, transparent 100%)"
                : "linear-gradient(to top, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.04) 50%, transparent 100%)",
            }}
          />
        </motion.div>
        {/* Outer glass rim highlight - thinner and more delicate */}
        <motion.div
          className="absolute inset-0 rounded-full pointer-events-none"
          animate={{
            opacity: isDragging ? 1 : 0,
          }}
          transition={{ duration }}
          style={{
            border: "1px solid rgba(255, 255, 255, 0.35)",
            boxShadow: "inset 0 0 12px -2px rgba(255, 255, 255, 0.5), inset 0 1px 2px rgba(255, 255, 255, 0.4)",
          }}
        />
      </motion.div>
    </div>
  );
}
