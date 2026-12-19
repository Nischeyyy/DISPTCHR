"use client";

import AuroraBackground from "@/components/ui/aurora-background";

export default function Demo() {
  return (
    <AuroraBackground className="min-h-svh">
      <div className="px-6 text-center">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-6xl">Light that moves.</h1>
        <p className="mx-auto mt-4 max-w-md text-muted-foreground">A soft, slow aurora that sits behind any hero without stealing the show.</p>
      </div>
    </AuroraBackground>
  );
}
