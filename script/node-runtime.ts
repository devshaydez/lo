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

export interface ExitAfterMainDeps {
  exit?: (code: number) => void;
  logError?: (error: unknown) => void;
  flush?: () => Promise<void>;
}

function flushStdio(): Promise<void> {
  const flushOne = (stream: NodeJS.WriteStream): Promise<void> =>
    new Promise((resolve) => {
      try {
        stream.write('', () => resolve());
      } catch {
        resolve();
      }
    });
  return Promise.all([flushOne(process.stdout), flushOne(process.stderr)]).then(() => undefined);
}

/// Run a script main and exit explicitly when it settles.
///
/// Live evidence 2026-12-29 (AUDIT finding 50): the chain probe printed
/// completion and recorded every step, then the process hung until an
/// outer timeout killed it at 900 seconds. The @fhevm/sdk WASM workers
/// keep the Node event loop alive after main returns, so a bare
/// top-level await never exits. Success exits 0, failure logs the
/// original error and exits 1, both after flushing stdio so piped
/// output (the deploy JSON summary) is not truncated.
export async function exitAfterMain(
  main: () => Promise<void>,
  deps: ExitAfterMainDeps = {},
): Promise<void> {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const logError = deps.logError ?? ((error: unknown) => console.error(error));
  const flush = deps.flush ?? flushStdio;
  try {
    await main();
  } catch (error) {
    logError(error);
    await flush();
    exit(1);
    return;
  }
  await flush();
  exit(0);
}
