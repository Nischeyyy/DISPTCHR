"use client";

import { cn } from "@/lib/utils";

export function AuroraBackground({
  children,
  colors = ["#6366f1", "#22d3ee", "#a855f7", "#34d399"],
  className,
}: {
  children?: React.ReactNode;
  /** Four blob colours, from back to front. */
  colors?: [string, string, string, string] | string[];
  className?: string;
}) {
  return (
    <div className={cn("relative isolate flex min-h-[420px] w-full items-center justify-center overflow-hidden bg-background", className)}>
      <style>{`
        @keyframes ab-a { 0%,100% { transform: translate(0,0) scale(1) } 50% { transform: translate(12%,8%) scale(1.15) } }
        @keyframes ab-b { 0%,100% { transform: translate(0,0) scale(1.1) } 50% { transform: translate(-14%,6%) scale(.95) } }
        @keyframes ab-c { 0%,100% { transform: translate(0,0) } 50% { transform: translate(8%,-12%) } }
        .ab-blob { position:absolute; border-radius:9999px; filter: blur(70px); opacity:.55; mix-blend-mode: plus-lighter }
        .dark .ab-blob { opacity:.4 }
        @media (prefers-reduced-motion: reduce) { .ab-blob { animation: none !important } }
      `}</style>
      <div aria-hidden className="absolute inset-0 -z-10">
        <div className="ab-blob left-[-10%] top-[-20%] size-[55%]" style={{ background: colors[0], animation: "ab-a 14s ease-in-out infinite" }} />
        <div className="ab-blob right-[-10%] top-[-10%] size-[50%]" style={{ background: colors[1], animation: "ab-b 17s ease-in-out infinite" }} />
        <div className="ab-blob bottom-[-25%] left-[20%] size-[55%]" style={{ background: colors[2], animation: "ab-c 19s ease-in-out infinite" }} />
        <div className="ab-blob bottom-[-20%] right-[5%] size-[40%]" style={{ background: colors[3], animation: "ab-a 21s ease-in-out infinite reverse" }} />
        <div className="absolute inset-0 bg-background/30 [mask-image:radial-gradient(ellipse_at_center,transparent,black_85%)]" />
      </div>
      {children}
    </div>
  );
}

export default AuroraBackground;
