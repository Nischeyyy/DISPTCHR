"use client";

import { forwardRef, useId, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FloatingLabelInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "placeholder"> {
  label: string;
  hint?: string;
  error?: string;
}

export const FloatingLabelInput = forwardRef<HTMLInputElement, FloatingLabelInputProps>(function FloatingLabelInput(
  { label, hint, error, type = "text", className, id, "aria-describedby": describedBy, ...props },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const [show, setShow] = useState(false);
  const isPassword = type === "password";
  const msgId = inputId + "-msg";
  const elevated = ["date", "time", "month", "datetime-local", "week"].includes(type);
  return (
    <div className={cn("floating-field w-full min-w-0", className)}>
      <div className="relative">
        <input {...props} ref={ref} id={inputId} type={isPassword && show ? "text" : type}
          placeholder=" " aria-invalid={error ? true : props["aria-invalid"]}
          aria-describedby={[describedBy, (hint || error) && msgId].filter(Boolean).join(" ") || undefined}
          className={cn(
            "peer h-14 w-full rounded-xl border bg-background px-4 pt-5 pb-1.5 text-[15px] outline-none transition-[border-color,box-shadow]",
            "focus:border-foreground/40 focus:ring-4 focus:ring-ring/15",
            error && "border-red-500 focus:border-red-500 focus:ring-red-500/15",
            isPassword && "pr-14",
          )} />
        <label htmlFor={inputId} className={cn(
          "pointer-events-none absolute top-1/2 left-4 origin-left -translate-y-1/2 text-[15px] text-muted-foreground transition-all duration-200 motion-reduce:transition-none",
          "peer-focus:top-3.5 peer-focus:scale-[0.8] peer-[:not(:placeholder-shown)]:top-3.5 peer-[:not(:placeholder-shown)]:scale-[0.8]",
          elevated && "top-3.5 scale-[0.8]", error && "text-red-500",
        )}>{label}</label>
        {isPassword && (
          <button type="button" disabled={props.disabled} onClick={() => setShow(s => !s)}
            aria-label={show ? "Hide password" : "Show password"} aria-controls={inputId}
            className="absolute top-1/2 right-1.5 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground">
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        )}
      </div>
      {(error || hint) && <p id={msgId} role={error ? "alert" : undefined}
        className={cn("mt-1.5 px-1 text-xs", error ? "text-red-500" : "text-muted-foreground")}>{error ?? hint}</p>}
    </div>
  );
});

export default FloatingLabelInput;
