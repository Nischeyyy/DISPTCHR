"use client";

import { useState } from "react";
import PlanRadioCards from "@/components/ui/plan-radio-cards";

export default function Demo() {
  const [plan, setPlan] = useState("pro");
  return (
    <div className="w-full px-4">
      <PlanRadioCards
        className="mx-auto max-w-md"
        value={plan}
        onChange={setPlan}
        options={[
          { value: "starter", name: "Starter", price: "Free", description: "For side projects and trying things out." },
          { value: "pro", name: "Pro", price: "$12/mo", description: "Unlimited projects and priority support.", badge: "Popular" },
          { value: "team", name: "Team", price: "$32/mo", description: "Shared workspaces, roles and SSO." },
        ]}
      />
    </div>
  );
}
