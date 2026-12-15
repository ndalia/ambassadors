export interface ProspectBrand {
  company: string;
  color: string;
  logo: string;
  agent: string;
}

export const EMPTY_BRAND: ProspectBrand = { company: "", color: "", logo: "", agent: "" };
export const BRAND_STORAGE_KEY = "amb.prospect.v1";

export function parseBrand(value: string | null): ProspectBrand {
  try {
    const data = JSON.parse(value || "null");
    const brand = { ...EMPTY_BRAND };
    for (const key of Object.keys(brand) as (keyof ProspectBrand)[]) {
      if (typeof data?.[key] === "string") brand[key] = data[key].slice(0, key === "logo" ? 2048 : 80);
    }
    if (!/^#[\da-f]{6}$/i.test(brand.color)) brand.color = "";
    return brand;
  } catch {
    return { ...EMPTY_BRAND };
  }
}

export function safeLogo(value: string): string {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

export function brandColors(value: string) {
  const accent = /^#[\da-f]{6}$/i.test(value) ? value : "#2f6b5b";
  const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
  const linear = rgb.map((n) => n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4);
  const luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  return {
    accent,
    foreground: luminance > 0.179 ? "#000000" : "#ffffff",
    detail: luminance > 0.15 ? "#1b2130" : accent,
    soft: `#${rgb.map((n) => Math.round(n * 0.12 + 255 * 0.88).toString(16).padStart(2, "0")).join("")}`,
  };
}

export function prospectIdentity(brand: ProspectBrand, org: any, role: string) {
  const company = brand.company.trim();
  if (!company) return org;
  return {
    ...org,
    name: company,
    branding: {
      ...org.branding,
      accent: brandColors(brand.color || org.branding.accent).accent,
      accent_soft: brandColors(brand.color || org.branding.accent).soft,
      logo_initials: company.split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase(),
      logo_url: safeLogo(brand.logo),
      agent_name: brand.agent.trim() || `${company.split(/\s+/)[0]} Assistant`,
      tagline: `Your ${role.toLowerCase()}, from ${company}`,
    },
  };
}

// Project prose only. Auth, routing and workflow identifiers always stay untouched.
export function brandPresenter(original: any, branded: any) {
  if (!original || original === branded) return <T,>(value: T): T => value;
  const replacements = new Map<string, string>([
    [original.name, branded.name],
    [original.branding.agent_name, branded.branding.agent_name],
  ]);
  const shortName = original.name.split(/\s+/)[0];
  if (!replacements.has(shortName)) replacements.set(shortName, branded.name);
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...replacements.keys()].filter(Boolean).sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
  const machineKey = /(^|_)(id|ids|token|key|type|status|scope|handler|policy|url|uri|at|timestamp)$/;
  function present<T>(value: T, key = ""): T {
    if (typeof value === "string") {
      if (machineKey.test(key) || /^(https?:|demo-)/.test(value)) return value;
      return value.replace(pattern, (match) => replacements.get(match)!) as T;
    }
    if (Array.isArray(value)) return value.map((item) => present(item, key)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, present(v, k)])) as T;
    return value;
  }
  return present;
}
