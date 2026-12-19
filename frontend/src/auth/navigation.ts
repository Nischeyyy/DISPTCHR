export function authRedirect(segment: string | undefined, signedIn: boolean) {
  if (segment === "reset-password") return null;
  if (segment === "(auth)") return signedIn ? "/(tabs)" as const : null;
  return signedIn ? null : "/(auth)/login" as const;
}

export function resetCode(value: unknown): string {
  if (typeof value !== "string") return "";
  const code = value.trim().replace(/^disptchr:\/\/reset-password\?token=/, "");
  return /^[a-zA-Z0-9_-]{43}$/.test(code) ? code : "";
}
