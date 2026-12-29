// Real chain client with viem. Only constructed after the chain gate in
// config.ts passes. The keeper wallet holds only gas money. Public
// decryption uses @fhevm/sdk decryptPublicValuesWithSignatures and passes
// the proof straight into finalize calls. Cleartext totals are public by
// design at that point and are never logged here.
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type PublicClient,
  type WalletClient,
} from "viem";
import { bscTestnet, hardhat, sepolia as viemSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import type { KeeperConfig } from "./config.js";
import type { ChainClient, PublicDecryption, ScheduleInfo } from "./keeper.js";
import { preferIpv4FirstDns } from "./node-runtime.js";
import { log } from "./logger.js";

// Relayer calls from Node need IPv4-first DNS on this host class:
// the IPv6 route closed the socket mid request. See AUDIT finding 48.
preferIpv4FirstDns();

const routerAbi = parseAbi([
  "function scheduleInfo(uint256 scheduleId) view returns (address payer, address contractor, uint64 interval, uint64 nextDue, uint32 executionsLeft, bool cancelled, bool exists)",
  "function executeScheduled(uint256 scheduleId) returns (uint256 paymentId)",
  "function nextScheduleId() view returns (uint256)",
]);
const tokenAbi = parseAbi([
  "function isOperator(address holder, address spender) view returns (bool)",
]);
const periodAbi = parseAbi([
  "function currentPeriodOf(address payer) view returns (uint256)",
  "function periodInfo(address payer, uint256 periodId) view returns (bool closed, bool finalized, uint64 publicTotal)",
  "function totalHandle(address payer, uint256 periodId) view returns (bytes32)",
  "function closePeriod(address payer) returns (uint256 periodId)",
  "function periodOpenedAt(address payer, uint256 periodId) view returns (uint64)",
  "function keeperCloseAllowed(address payer) view returns (bool)",
  "event KeeperCloseAllowedSet(address indexed payer, bool allowed)",
  "function finalizePeriod(address payer, uint256 periodId, bytes abiEncodedCleartexts, bytes decryptionProof)",
]);
const poolAbi = parseAbi([
  "function currentEpoch() view returns (uint256)",
  "function epochInfo(uint256 epochId) view returns (bool closed, bool finalized, bool lentWithinDeposits, uint64 outstanding, uint64 deposited, uint64 liquidity, uint64 accruedFees)",
  "function epochHandles(uint256 epochId) view returns (bytes32 outstanding, bytes32 deposited, bytes32 liquidity, bytes32 accruedFees)",
  "function closeEpoch() returns (uint256 epochId)",
  "function epochOpenedAt(uint256 epochId) view returns (uint64)",
  "function finalizeEpoch(uint256 epochId, bytes abiEncodedCleartexts, bytes decryptionProof)",
]);

function need(value: string | null, name: string): `0x${string}` {
  if (!value) throw new Error(`${name} is not configured for the keeper.`);
  return value as `0x${string}`;
}

export class ViemChainClient implements ChainClient {
  private publicClient: PublicClient;
  private walletClient: WalletClient;
  private chain: typeof bscTestnet | typeof hardhat;

  constructor(private config: KeeperConfig, privateKey: string) {
    this.chain = config.chainId === 31337 ? hardhat : bscTestnet;
    const transport = http(config.rpcUrl ?? undefined);
    this.publicClient = createPublicClient({ chain: this.chain, transport }) as PublicClient;
    this.walletClient = createWalletClient({
      account: privateKeyToAccount(privateKey as `0x${string}`),
      chain: this.chain,
      transport,
    }) as WalletClient;
  }

  async chainId(): Promise<number> {
    return this.publicClient.getChainId();
  }
  async nowSeconds(): Promise<number> {
    const block = await this.publicClient.getBlock();
    return Number(block.timestamp);
  }
  async scheduleInfo(scheduleId: bigint): Promise<ScheduleInfo> {
    const result: any = await this.publicClient.readContract({
      address: need(this.config.contracts.payrollRouter, "LO_PAYROLL_ROUTER"),
      abi: routerAbi,
      functionName: "scheduleInfo",
      args: [scheduleId],
    });
    return {
      payer: result[0],
      contractor: result[1],
      interval: result[2],
      nextDue: result[3],
      executionsLeft: Number(result[4]),
      cancelled: result[5],
      exists: result[6],
    };
  }
  async isOperator(holder: string, spender: string): Promise<boolean> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.token, "LO_TOKEN"),
      abi: tokenAbi,
      functionName: "isOperator",
      args: [holder as `0x${string}`, spender as `0x${string}`],
    }) as Promise<boolean>;
  }
  private async write(address: string | null, name: string, abi: never, functionName: string, args: unknown[]): Promise<string> {
    const target = need(address, name);
    // Simulate first so a retry after an ambiguous failure rechecks on
    // chain state instead of sending a second transaction blindly.
    await this.publicClient.simulateContract({
      address: target,
      abi,
      functionName,
      args,
      account: this.walletClient.account!,
    } as never);
    const hash = await this.walletClient.writeContract({
      address: target,
      abi,
      functionName,
      args,
      account: this.walletClient.account!,
      chain: this.chain,
    } as never);
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`${functionName} transaction ${hash} reverted.`);
    }
    return hash;
  }
  executeScheduled(scheduleId: bigint): Promise<string> {
    return this.write(this.config.contracts.payrollRouter, "LO_PAYROLL_ROUTER", routerAbi as never, "executeScheduled", [scheduleId]);
  }
  async currentPeriodOf(payer: string): Promise<bigint> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS"),
      abi: periodAbi,
      functionName: "currentPeriodOf",
      args: [payer as `0x${string}`],
    }) as Promise<bigint>;
  }
  async periodInfo(payer: string, periodId: bigint): Promise<{ closed: boolean; finalized: boolean }> {
    const result: any = await this.publicClient.readContract({
      address: need(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS"),
      abi: periodAbi,
      functionName: "periodInfo",
      args: [payer as `0x${string}`, periodId],
    });
    return { closed: result[0], finalized: result[1] };
  }
  async periodTotalHandle(payer: string, periodId: bigint): Promise<string> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS"),
      abi: periodAbi,
      functionName: "totalHandle",
      args: [payer as `0x${string}`, periodId],
    }) as Promise<string>;
  }
  async periodOpenedAt(payer: string, periodId: bigint): Promise<bigint> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS"),
      abi: periodAbi,
      functionName: "periodOpenedAt",
      args: [payer as `0x${string}`, periodId],
    }) as Promise<bigint>;
  }
  async keeperCloseAllowed(payer: string): Promise<boolean> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS"),
      abi: periodAbi,
      functionName: "keeperCloseAllowed",
      args: [payer as `0x${string}`],
    }) as Promise<boolean>;
  }
  // Latest opt-in setting per payer from KeeperCloseAllowedSet events,
  // scanned from LO_KEEPER_FROM_BLOCK (the deploy block in production,
  // so the scan stays short). Returns payers currently opted in.
  async discoverPeriodPayers(): Promise<string[]> {
    if (!this.config.contracts.periodTotals) return [];
    const logs = await this.publicClient.getLogs({
      address: need(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS"),
      event: {
        type: "event",
        name: "KeeperCloseAllowedSet",
        inputs: [
          { name: "payer", type: "address", indexed: true },
          { name: "allowed", type: "bool", indexed: false },
        ],
      },
      fromBlock: this.config.fromBlock,
      toBlock: "latest",
    } as never) as unknown as Array<{ args: { payer: string; allowed: boolean } }>;
    const latest = new Map<string, boolean>();
    for (const entry of logs) latest.set(entry.args.payer, entry.args.allowed);
    return [...latest.entries()].filter(([, allowed]) => allowed).map(([payer]) => payer);
  }
  closePeriod(payer: string): Promise<string> {
    return this.write(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS", periodAbi as never, "closePeriod", [payer]);
  }
  finalizePeriod(payer: string, periodId: bigint, d: PublicDecryption): Promise<string> {
    return this.write(this.config.contracts.periodTotals, "LO_PERIOD_TOTALS", periodAbi as never, "finalizePeriod", [
      payer, periodId, d.abiEncodedCleartexts, d.decryptionProof,
    ]);
  }
  async scheduleCount(): Promise<bigint> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.payrollRouter, "LO_PAYROLL_ROUTER"),
      abi: routerAbi,
      functionName: "nextScheduleId",
      args: [],
    }) as Promise<bigint>;
  }
  async currentEpoch(): Promise<bigint> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.advancePool, "LO_ADVANCE_POOL"),
      abi: poolAbi,
      functionName: "currentEpoch",
      args: [],
    }) as Promise<bigint>;
  }
  async epochInfo(epochId: bigint): Promise<{ closed: boolean; finalized: boolean }> {
    const result: any = await this.publicClient.readContract({
      address: need(this.config.contracts.advancePool, "LO_ADVANCE_POOL"),
      abi: poolAbi,
      functionName: "epochInfo",
      args: [epochId],
    });
    return { closed: result[0], finalized: result[1] };
  }
  // Four snapshot handles in contract order: outstanding, deposited,
  // liquidity, cumulative accrued fees. The finalize proof must cover
  // all four in this order.
  async epochHandles(epochId: bigint): Promise<[string, string, string, string]> {
    const result: any = await this.publicClient.readContract({
      address: need(this.config.contracts.advancePool, "LO_ADVANCE_POOL"),
      abi: poolAbi,
      functionName: "epochHandles",
      args: [epochId],
    });
    return [result[0], result[1], result[2], result[3]];
  }
  async epochOpenedAt(epochId: bigint): Promise<bigint> {
    return this.publicClient.readContract({
      address: need(this.config.contracts.advancePool, "LO_ADVANCE_POOL"),
      abi: poolAbi,
      functionName: "epochOpenedAt",
      args: [epochId],
    }) as Promise<bigint>;
  }
  closeEpoch(): Promise<string> {
    return this.write(this.config.contracts.advancePool, "LO_ADVANCE_POOL", poolAbi as never, "closeEpoch", []);
  }
  finalizeEpoch(epochId: bigint, d: PublicDecryption): Promise<string> {
    return this.write(this.config.contracts.advancePool, "LO_ADVANCE_POOL", poolAbi as never, "finalizeEpoch", [
      epochId, d.abiEncodedCleartexts, d.decryptionProof,
    ]);
  }
  async publicDecrypt(handles: string[], job: string): Promise<PublicDecryption | null> {
    if (this.config.chainId !== 97) return null;
    try {
      const [
        { createFhevmClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig },
        { bscTestnet: fhevmBscTestnet, sepolia },
      ] = await Promise.all([import("@fhevm/sdk/viem"), import("@fhevm/sdk/chains")]);
      if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
      // Chain 97 has no KMSGeneration contract, so key verification runs
      // against Sepolia, same relayer and gateway. See AUDIT finding 47.
      const client: any = createFhevmClient({
        publicClient: this.publicClient,
        chain: fhevmBscTestnet,
        options: {
          keyVerification: {
            chain: sepolia,
            client: createPublicClient({
              chain: viemSepolia,
              transport: http(
                this.config.sepoliaRpcUrl ??
                  "https://ethereum-sepolia-rpc.publicnode.com",
              ),
            }),
          },
        },
      });
      const result = await client.decryptPublicValuesWithSignatures({
        encryptedValues: handles,
      });
      const args = result.checkSignaturesArgs;
      if (!args?.abiEncodedCleartexts || !args?.decryptionProof) return null;
      return {
        abiEncodedCleartexts: args.abiEncodedCleartexts,
        decryptionProof: args.decryptionProof,
      };
    } catch (error) {
      // Say why, so a permanently stuck finalize is visible. The message
      // can carry handles, never amounts.
      log("warn", "keeper.decrypt.unavailable", {
        job,
        reason: error instanceof Error ? error.name + ": " + error.message.slice(0, 160) : "unknown",
      });
      // Not ready yet, or relayer unavailable. Caller waits and retries on
      // the next pass. The error detail may carry handles only, still not
      // logged with amounts.
      return null;
    }
  }
}
