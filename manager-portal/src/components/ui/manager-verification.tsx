import { OTPInput, REGEXP_ONLY_DIGITS } from "input-otp";
import { useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type VerificationProps = {
  value: string;
  onChange: (value: string) => void;
  pending: boolean;
};

export function ManagerVerification({ value, onChange, pending }: VerificationProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [recovery, setRecovery] = useState(false);

  function switchMethod() {
    onChange("");
    setRecovery(previous => !previous);
    requestAnimationFrame(() => input.current?.focus());
  }

  return (
    <div className="grid w-full min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <label htmlFor={id} className="text-[13px] font-semibold text-neutral-800">
          {recovery ? "Recovery code" : "Authenticator code"}
        </label>
        <button type="button" disabled={pending} onClick={switchMethod}
          className="min-h-11 text-xs font-medium text-neutral-600 underline decoration-neutral-400 underline-offset-3 hover:text-foreground">
          {recovery ? "Use authenticator app" : "Use recovery code"}
        </button>
      </div>
      {recovery ? (
        <input id={id} ref={input} name="secondFactor" value={value} onChange={event => onChange(event.target.value)}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} required readOnly={pending}
          minLength={6} maxLength={32}
          className="h-12 w-full min-w-0 rounded-xl border border-neutral-300 px-4 text-base tracking-wide outline-none focus:border-foreground focus:ring-3 focus:ring-ring/10" />
      ) : (
        <OTPInput id={id} ref={input} name="secondFactor" value={value} onChange={onChange}
          autoComplete="one-time-code" inputMode="numeric" required readOnly={pending}
          minLength={6} maxLength={6} pattern={REGEXP_ONLY_DIGITS}
          pasteTransformer={text => text.replace(/[\s-]/g, "")}
          containerClassName="w-full min-w-0"
          render={({ slots }) => (
            <div aria-hidden="true" className="flex w-full min-w-0 gap-1.5 sm:gap-2">
              {slots.map(({ char, hasFakeCaret, isActive }, index) => (
                <div key={index} data-slot="input-otp-slot" className={cn(
                  "relative grid h-12 min-w-0 flex-1 place-items-center rounded-xl border bg-background text-xl font-medium text-foreground tabular-nums",
                  "motion-safe:transition-[border-color,box-shadow] motion-safe:duration-150",
                  isActive ? "border-foreground ring-3 ring-ring/10" : "border-neutral-300",
                )}>
                  {char}
                  {hasFakeCaret && <span className="absolute h-5 w-px bg-foreground motion-safe:animate-pulse" />}
                </div>
              ))}
            </div>
          )} />
      )}
    </div>
  );
}
