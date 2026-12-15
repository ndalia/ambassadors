import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_BRAND, brandColors, brandPresenter, parseBrand, prospectIdentity, safeLogo } from "../src/lib/branding.ts";

const org = {
  id: "org_willow",
  name: "Willow Veterinary Clinic",
  branding: { agent_name: "Willow", accent: "#2F6B5B", accent_soft: "#E4EFEA", logo_initials: "W", tagline: "Care that keeps up" },
  users: [{ id: "usr_willow_admin", token: "demo-Willow-admin" }],
};
const profile = { company: "Cedar & Coast Veterinary", color: "#ffdd00", logo: "", agent: "Clover" };

test("a company alone generates an agent, initials and vertical-specific persona without mutating seed data", () => {
  const seed = structuredClone(org);
  const identity = prospectIdentity({ ...EMPTY_BRAND, company: "Cedar & Coast" }, org, "Pet Care Coordinator");
  assert.equal(identity.name, "Cedar & Coast");
  assert.equal(identity.branding.agent_name, "Cedar Assistant");
  assert.equal(identity.branding.tagline, "Your pet care coordinator, from Cedar & Coast");
  assert.equal(identity.branding.logo_initials, "C&");
  assert.equal(identity.users, org.users);
  assert.deepEqual(org, seed);
});

test("projects old and new prose at render time while leaving routing, auth, identifiers and URLs alone", () => {
  const present = brandPresenter(org, prospectIdentity(profile, org, "Pet Care Coordinator"));
  const source = {
    content: "I'm Willow from Willow Veterinary Clinic. Willowbank is a different name.",
    id: "Willow", customer_id: "cus_Willow", token: "Willow", scope: "Willow", policy: "Willow",
    url: "https://example.com/Willow", link: "https://example.com/Willow", name: "Willow Veterinary Clinic",
    steps: [{ label: "Notify Willow", input: { provider: "Willow Veterinary Clinic" } }],
  };
  const original = structuredClone(source);
  const output = present(source);
  assert.equal(output.content, "I'm Clover from Cedar & Coast Veterinary. Willowbank is a different name.");
  assert.equal(output.steps[0].input.provider, profile.company);
  for (const key of ["id", "customer_id", "token", "scope", "policy", "url", "link"]) assert.equal(output[key], source[key]);
  assert.deepEqual(source, original);
});

test("rebranding and restoring always project raw state, never cascade previous replacements", () => {
  const source = { content: "Willow from Willow Veterinary Clinic" };
  const first = brandPresenter(org, prospectIdentity(profile, org, "Pet Care Coordinator"));
  const second = brandPresenter(org, prospectIdentity({ ...profile, company: "Willow Bay", agent: "Cedar" }, org, "Pet Care Coordinator"));
  assert.equal(first(source).content, "Clover from Cedar & Coast Veterinary");
  assert.equal(second(source).content, "Cedar from Willow Bay");
  assert.equal(brandPresenter(org, prospectIdentity(EMPTY_BRAND, org, "Pet Care Coordinator"))(source), source);
  assert.equal(brandPresenter(undefined, undefined)(source), source);
});

test("escapes seed names and handles prospect punctuation and literal replacement characters", () => {
  const original = { ...org, name: "A+B (Care)", branding: { ...org.branding, agent_name: "R.[ae]" } };
  const branded = prospectIdentity({ ...profile, company: "North $& <Co>", agent: "$`Nova" }, original, "Coordinator");
  assert.equal(brandPresenter(original, branded)("R.[ae] from A+B (Care)"), "$`Nova from North $& <Co>");
});

test("brand follows all verticals while keeping their persona and technical IDs", () => {
  for (const [name, agent, role] of [
    ["Keystone Home Services", "Harper", "Personal Home Coordinator"],
    ["Harbor Senior Living", "Hazel", "Family Care Coordinator"],
    ["Meridian Mutual", "Morgan", "Personal Policy Coordinator"],
  ]) {
    const original = { ...org, name, branding: { ...org.branding, agent_name: agent } };
    const identity = prospectIdentity(profile, original, role);
    assert.equal(identity.id, org.id);
    assert.equal(identity.branding.tagline, `Your ${role.toLowerCase()}, from ${profile.company}`);
    assert.equal(brandPresenter(original, identity)(`${agent} at ${name}`), `Clover at ${profile.company}`);
  }
});

test("logo permits only credential-free HTTPS, with initials fallback for unsafe URLs", () => {
  assert.equal(safeLogo(" https://example.com/logo.png "), "https://example.com/logo.png");
  for (const value of ["javascript:alert(1)", "data:image/svg+xml,<svg/>", "http://example.com/a", "/logo.png", "https://user:password@example.com/a", "not a url"]) {
    assert.equal(safeLogo(value), "");
    assert.equal(prospectIdentity({ ...profile, logo: value }, org, "Coordinator").branding.logo_url, "");
  }
});

test("untrusted stored preferences are bounded, type-checked and resilient to malformed or missing storage", () => {
  for (const value of [null, "{", "null", "true", "[]"]) assert.deepEqual(parseBrand(value), EMPTY_BRAND);
  const parsed = parseBrand(JSON.stringify({ company: "a".repeat(200), agent: 3, logo: "b".repeat(3000), color: "red", extra: "ignored" }));
  assert.equal(parsed.company.length, 80);
  assert.equal(parsed.logo.length, 2048);
  assert.equal(parsed.agent, "");
  assert.equal(parsed.color, "");
  assert.equal("extra" in parsed, false);
  assert.deepEqual(parseBrand(JSON.stringify(profile)), profile);
});

test("blank company disables all overrides, including custom colours, logo and agent", () => {
  assert.equal(prospectIdentity({ ...profile, company: "  " }, org, "Coordinator"), org);
});

test("light and dark brand colours retain at least 4.5:1 foreground contrast", () => {
  const luminance = (hex) => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  for (const color of ["#ffffff", "#000000", "#ffff00", "#ff0000", "#777777", "#317cff", "#8a5a2b", "#2F6B5B"]) {
    const theme = brandColors(color);
    const a = luminance(theme.accent), b = luminance(theme.foreground);
    assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, color);
    assert.match(theme.soft, /^#[\da-f]{6}$/);
  }
  assert.equal(brandColors("invalid").accent, "#2f6b5b");
});


test("clinic references and agent introductions retain distinct identities", () => {
  const present = brandPresenter(org, prospectIdentity(profile, org, "Pet Care Coordinator"));
  assert.equal(present("I'm Willow from Willow Veterinary Clinic."), "I'm Clover from Cedar & Coast Veterinary.");
  assert.equal(present("Retrieve records from Willow Veterinary Clinic and call Willow Veterinary Clinic at (555) 010-2000."), "Retrieve records from Cedar & Coast Veterinary and call Cedar & Coast Veterinary at (555) 010-2000.");
  assert.equal(present("Willow Veterinary Clinic PIMS"), "Cedar & Coast Veterinary PIMS");
});

test("accent details retain contrast on light control surfaces", () => {
  const luminance = (hex) => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  for (const color of ["#ffffff", "#ffff00", "#777777", "#317cff", "#2F6B5B"]) {
    const detail = luminance(brandColors(color).detail);
    assert.ok((luminance("#f7f4ee") + 0.05) / (detail + 0.05) >= 4.5, color);
  }
});
