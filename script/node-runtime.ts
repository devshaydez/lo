// Node runtime setup for the probe and deploy entry points.
//
// Live evidence 2026-12-29 (AUDIT finding 48): the probe fetched and
// verified the FHE key and CRS against Sepolia KMSGeneration and local
// TFHE encryption completed, then the POST to the Zama relayer input
// proof endpoint failed with UND_ERR_SOCKET, other side closed, over
// IPv6. The same script under node --dns-result-order=ipv4first
// encrypted successfully. Node entry points that create the FHE client
// or call the relayer therefore prefer IPv4 DNS results before any
// fetch. Browser app code is unchanged: the browser handles DNS.
import dns from 'node:dns';

export interface DnsResultOrderSetter {
  setDefaultResultOrder?: (order: 'ipv4first') => void;
}

/// Prefer IPv4 DNS results for this process. Returns true when the
/// order was set. Guarded: runtimes without setDefaultResultOrder, or
/// that throw on it, keep their default order instead of crashing.
export function preferIpv4FirstDns(
  dnsModule: DnsResultOrderSetter = dns as DnsResultOrderSetter,
): boolean {
  try {
    if (typeof dnsModule.setDefaultResultOrder !== 'function') return false;
    dnsModule.setDefaultResultOrder('ipv4first');
    return true;
  } catch {
    return false;
  }
}
