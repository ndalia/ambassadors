"use client";

import { useState } from "react";
import { ProspectBrand, safeLogo } from "@/lib/branding";

export function BrandMark({ org }: { org: any }) {
  const [failedUrl, setFailedUrl] = useState("");
  const url = org.branding.logo_url;
  return (
    <div className="avatar brand-mark" aria-label={`${org.name} logo`} role="img">
      {url && failedUrl !== url ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} /> : org.branding.logo_initials}
    </div>
  );
}

export default function ProspectBranding({ brand, onChange, restore, org, role }: {
  brand: ProspectBrand;
  onChange: (brand: ProspectBrand) => void;
  restore: () => void;
  org: any;
  role: string;
}) {
  const [details, setDetails] = useState(false);
  const active = !!brand.company.trim();
  const update = (key: keyof ProspectBrand, value: string) => onChange({ ...brand, [key]: value });
  return (
    <section className={`prospect-panel ${active ? "is-branded" : ""}`} aria-label="Prospect branding">
      <div className="prospect-controls">
        <div className="prospect-title"><b>Make it their demo</b><span>Live branding · only in this tab</span></div>
        <div className="field prospect-company">
          <label htmlFor="prospect-company">Prospect company</label>
          <input id="prospect-company" value={brand.company} maxLength={80} placeholder="e.g. Cedar & Coast Veterinary" onChange={(e) => update("company", e.target.value)} />
        </div>
        <div className="field prospect-color">
          <label htmlFor="prospect-color">Brand colour</label>
          <input id="prospect-color" type="color" value={brand.color || org.branding.accent} onChange={(e) => update("color", e.target.value)} />
        </div>
        <button className="btn small" aria-expanded={details} aria-controls="prospect-options" onClick={() => setDetails(!details)}>{details ? "Fewer options" : "Logo & agent"}</button>
        <button className="btn small" onClick={restore} disabled={!Object.values(brand).some(Boolean)}>Restore original</button>
      </div>
      {details && <div id="prospect-options" className="prospect-options">
        <div className="field">
          <label htmlFor="prospect-logo">Logo URL (optional · HTTPS)</label>
          <input id="prospect-logo" type="url" value={brand.logo} maxLength={2048} placeholder="https://example.com/logo.png" aria-describedby="logo-help" aria-invalid={!!brand.logo && !safeLogo(brand.logo)} onChange={(e) => update("logo", e.target.value)} />
          <small id="logo-help" className="muted">{brand.logo && !safeLogo(brand.logo) ? "Use a full HTTPS image URL; showing initials instead." : "Loaded by your browser; unavailable images fall back to initials."}</small>
        </div>
        <div className="field">
          <label htmlFor="prospect-agent">Agent name (optional)</label>
          <input id="prospect-agent" value={brand.agent} maxLength={80} placeholder={active ? org.branding.agent_name : "Generated from the company name"} onChange={(e) => update("agent", e.target.value)} />
        </div>
        <div className="prospect-persona"><b>{org.branding.agent_name}</b><span>{role} · {org.branding.tagline}</span><small>Vertical-specific personality and safety rules stay intact.</small></div>
      </div>}
      {active && <div className="prospect-identity"><BrandMark org={org} /><div><b>{org.name}</b><span>{org.branding.tagline}</span></div><span className="prospect-disclaimer">Fictional demo · branding changes presentation, not seed data</span></div>}
    </section>
  );
}
