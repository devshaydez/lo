// Node runtime setup for the keeper entry point.
//
// Live evidence 2026-12-29 (AUDIT finding 48): a Node FHE client call
// to the Zama relayer failed with UND_ERR_SOCKET, other side closed,
// over IPv6, and the same call succeeded with IPv4-first DNS results.
// The keeper calls the relayer for public decryption proofs, so its
// entry points prefer IPv4 DNS results before any fetch. Browser app
// code is unchanged: the browser handles DNS.
import dns from "node:dns";

export interface DnsResultOrderSetter {
  setDefaultResultOrder?: (order: "ipv4first") => void;
}

/// Prefer IPv4 DNS results for this process. Returns true when the
/// order was set. Guarded: runtimes without setDefaultResultOrder, or
/// that throw on it, keep their default order instead of crashing.
export function preferIpv4FirstDns(
  dnsModule: DnsResultOrderSetter = dns as DnsResultOrderSetter,
): boolean {
  try {
    if (typeof dnsModule.setDefaultResultOrder !== "function") return false;
    dnsModule.setDefaultResultOrder("ipv4first");
    return true;
  } catch {
    return false;
  }
}
