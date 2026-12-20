// Preserve the day printed on the credential, including for legacy ISO timestamps.
export function credentialDate(value?: string | null): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}($|[T ])/.test(value)) return "—";
  const printed = value.slice(0, 10);
  const day = new Date(printed + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== printed ||
    (value.length > 10 && !Number.isFinite(Date.parse(value)))) return "—";
  return day.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
}

export function isActiveEmployment(status?: string | null) {
  return /^active(?:$|\s*[-–—]\s*.+$)/i.test(status?.trim() ?? "");
}

export type Certificate = string | { name?: string; number?: string; expiry?: string };

export function profileCredentials(user: {
  licence_number?: string; licence_expiry?: string; certifications?: Certificate[];
}) {
  const credentials: { title: string; number: string; expiry: string; licence: boolean }[] = [];
  if (user.licence_number || user.licence_expiry) {
    credentials.push({ title: "Ontario Security Guard Licence", number: user.licence_number || "",
      expiry: credentialDate(user.licence_expiry), licence: true });
  }
  for (const cert of user.certifications || []) {
    const item = typeof cert === "string" ? { name: cert } : cert;
    if (!item?.name?.trim()) continue;
    credentials.push({ title: item.name.trim(), number: item.number || "",
      expiry: item.expiry ? credentialDate(item.expiry) : "", licence: false });
  }
  return credentials;
}
