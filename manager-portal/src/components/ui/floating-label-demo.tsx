"use client";

import { useState } from "react";
import FloatingLabelInput from "@/components/ui/floating-label-input";

export default function Demo() {
  const [email, setEmail] = useState("");
  const bad = email.length > 0 && !/^\S+@\S+\.\S+$/.test(email);
  return (
    <div className="w-full max-w-sm space-y-4 px-4">
      <FloatingLabelInput label="Full name" autoComplete="name" />
      <FloatingLabelInput label="Email address" type="email" value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={bad ? "Enter a valid email, like name@company.com" : undefined}
        hint="We'll never share it." />
      <FloatingLabelInput label="Password" type="password" autoComplete="new-password" />
    </div>
  );
}
