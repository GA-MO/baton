// Which sites the onboarding sets to Keep out for the user, and why.

/**
 * A domain containing one of `parts`, or equal to one of `domains`, is likely
 * this kind of site. `domains` holds short names that would match too much
 * as substrings.
 */
const SENSITIVE = [
  {
    reason: "Bank",
    parts: ["bank", "krungsri", "krungthai", "kasikorn"],
    domains: ["scb.co.th", "ktb.co.th", "gsb.or.th", "uob.co.th", "chase.com", "hsbc.com", "citi.com"],
  },
  {
    reason: "Mail",
    parts: ["mail"],
    domains: ["outlook.com", "live.com", "hotmail.com", "icloud.com", "proton.me", "yahoo.com"],
  },
  { reason: "Passwords", parts: ["password", "lastpass", "bitwarden", "dashlane", "keeper"], domains: [] },
  { reason: "Payments", parts: ["paypal", "wallet", "coinbase", "binance"], domains: ["wise.com", "revolut.com"] },
];

/** @returns {string | null} why the domain is likely sensitive, or null */
export function sensitiveReason(domain) {
  const d = domain.toLowerCase();
  const hit = SENSITIVE.find((kind) => kind.domains.includes(d)) ?? SENSITIVE.find((kind) => kind.parts.some((part) => d.includes(part)));
  return hit?.reason ?? null;
}

export function isLikelySensitive(domain) {
  return sensitiveReason(domain) !== null;
}

/** @param {{ domain: string }[]} sites */
export function defaultExcluded(sites) {
  return new Set(sites.map((s) => s.domain).filter(isLikelySensitive));
}
