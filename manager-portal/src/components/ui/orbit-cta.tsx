"use client";

import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, Building2, CalendarDays, Clock3, FileText, MapPin, Users, ShieldCheck,
  DollarSign, Folder, Bell, Megaphone, MessageCircle, FileSpreadsheet, Upload, Paperclip, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const icons = {
  scheduling: [Building2, CalendarDays, MapPin, Clock3, ShieldCheck, Users, Paperclip],
  files: [Folder, Upload, FileText, Users, ShieldCheck, Paperclip, FileSpreadsheet],
  payroll: [DollarSign, Clock3, FileText, CalendarDays, Users, ShieldCheck, FileSpreadsheet],
  messages: [Megaphone, MessageCircle, Users, Bell, Clock3, Paperclip, ShieldCheck],
} satisfies Record<string, LucideIcon[]>;

export type OrbitCtaProps = {
  title: string;
  description: string;
  cta: string;
  category?: keyof typeof icons;
  className?: string;
} & ({ href: string; onAction?: never } | { href?: never; onAction: () => void });

export function OrbitCta({ title, description, cta, category = "scheduling", href, onAction, className }: OrbitCtaProps) {
  const reduce = useReducedMotion();
  const symbols = icons[category];
  const action = <>{cta}<ArrowRight aria-hidden size={16} /></>;
  return <section className={cn("orbit-cta", className)}>
    <motion.div initial={reduce ? false : { y: 8 }} animate={{ y: 0 }} transition={{ duration: .45 }}>
      <h2>{title}</h2>
      <p>{description}</p>
    </motion.div>
    <div className="orbit-stage">
      <div aria-hidden className="orbit-sky">
        {[symbols.slice(0, 3), symbols.slice(3)].map((ring, j) => (
          <div className="orbit-ring" key={j}>
            {ring.map((Icon, i) => {
              const angle = (360 * i / ring.length) + (j ? 28 : -14);
              return <div className="orbit-arm" key={i} style={{ transform: "rotate(" + angle + "deg)" }}>
                <div className="orbit-point" style={{ transform: "rotate(" + -angle + "deg)" }}>
                  <span><Icon size={18} strokeWidth={1.7} /></span>
                </div>
              </div>;
            })}
          </div>
        ))}
      </div>
      {href ? <a className="orbit-action" href={href}>{action}</a>
        : <button type="button" className="orbit-action" onClick={onAction}>{action}</button>}
    </div>
  </section>;
}

export default OrbitCta;
