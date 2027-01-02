// Execution through the signed in embedded wallet. The embedded wallet is
// the sender for every transaction, because Zama binds encrypted input
// proofs to contract and sender. Gas sponsorship is passed only when the
// NEXT_PUBLIC_LO_SPONSOR_GAS flag is on; the tBNB drip is the primary path.
//
// Every action in lib/contracts.ts executes here. Counterparty emails are
// resolved to bound embedded wallet addresses through the invite lookup
// route, which requires a verified Privy session server side. An unknown
// or unbound email stops the action with a plain error before anything is
// sent. Addresses are never guessed.
//
// No fake success: every transaction hash is awaited to a receipt and its
// status asserted. A reverted receipt is an error carrying the real hash.
// Multi transaction actions report progress and, for payroll batches,
// per batch results with partial failures named.
import {
  concatHex,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  parseUnits,
} from "viem";
import type { ContractAction } from "./contracts";
import { chunkBatch, parsePayrollCsv, requiredContracts } from "./contracts";
import { isAddress, type AppConfig } from "./config";
import type { LoWallet } from "../components/wallet-context";
import {
  encryptValuesFor,
  publicClient,
  publicDecryptWithProof,
  type EncryptedInput,
  type PublicDecryption,
} from "./fhe";
import * as abis from "./abis";
import {
  AUDITOR_REGISTRATION_CONTRACTS,
  AUDITOR_SCOPE_CONTRACTS,
  FN,
  OPERATOR_TARGETS,
  isSameExpiryError,
  periodClosedEvent,
  unwrapRequestedEvent,
  usdcMockAbi,
} from "./abi-names";

const ABI_BY_CONTRACT: Record<string, unknown> = {
  token: abis.confidentialTokenAbi,
  credentialRegistry: abis.credentialRegistryAbi,
  spendPolicy: abis.spendPolicyAbi,
  payrollRouter: abis.payrollRouterAbi,
  advancePool: abis.advancePoolAbi,
  invoiceFactoring: abis.invoiceFactoringAbi,
  sealedBidJobs: abis.sealedBidJobsAbi,
  auditorAccess: abis.auditorAccessAbi,
  incomeProof: abis.incomeProofAbi,
  periodTotals: abis.periodTotalsAbi,
  usdcMock: usdcMockAbi,
};

export type ReceiptLog = {
  address: string;
  topics: string[];
  data: string;
};

export type Receipt = {
  status: "success" | "reverted";
  contractAddress?: string | null;
  // Real receipt logs, carried through so finalisation steps read the
  // request or period id the chain actually recorded.
  logs?: ReceiptLog[];
};

export type BatchResult = {
  index: number;
  rows: number;
  txHash: string | null;
  error: string | null;
};

export type ExecutionResult = {
  txHashes: string[];
  summary: string;
  batches?: BatchResult[];
  // Scopes reported as already set (delegate with the same expiry).
  alreadySet?: string[];
  deployedAddress?: string;
};

export class ExecutionError extends Error {
  txHashes: string[];
  batches?: BatchResult[];
  constructor(message: string, txHashes: string[] = [], batches?: BatchResult[]) {
    super(message);
    this.name = "ExecutionError";
    this.txHashes = txHashes;
    this.batches = batches;
  }
}

export type ExecuteDeps = {
  encrypt: (args: {
    contractAddress: string;
    userAddress: string;
    values: Array<{ type: string; value: boolean | bigint | number }>;
  }) => Promise<EncryptedInput>;
  resolveEmail: (email: string) => Promise<string>;
  waitReceipt: (txHash: string) => Promise<Receipt>;
  readContract: (args: {
    address: string;
    contract: string;
    functionName: string;
    args: unknown[];
  }) => Promise<unknown>;
  simulate: (args: {
    address: string;
    contract: string;
    functionName: string;
    args: unknown[];
    account: string;
  }) => Promise<unknown>;
  publicDecrypt: (handles: string[]) => Promise<PublicDecryption>;
  nowSeconds: () => number;
};

export type Progress = { done: number; total: number; label: string };

function defaultDeps(config: AppConfig, wallet: LoWallet): ExecuteDeps {
  const client = publicClient(config.rpcUrl);
  return {
    encrypt: ({ contractAddress, userAddress, values }) =>
      encryptValuesFor({ contractAddress, userAddress, values, rpcUrl: config.rpcUrl }),
    resolveEmail: async (email) => {
      const token = wallet.getAccessToken ? await wallet.getAccessToken() : null;
      if (!token) {
        throw new Error(
          "Sign in again so the server can verify your session before resolving that email. Nothing was sent.",
        );
      }
      const response = await fetch("/api/invites/lookup", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !isAddress(data.walletAddress)) {
        throw new Error(
          data.error ??
            `No bound account for ${email}. Invite them and wait for them to sign in and bind first. Nothing was sent.`,
        );
      }
      return data.walletAddress;
    },
    waitReceipt: async (txHash) => {
      const receipt = await client.waitForTransactionReceipt({
        hash: txHash as `0x${string}`,
      });
      return {
        status: receipt.status,
        contractAddress: receipt.contractAddress,
        logs: receipt.logs.map((log) => ({
          address: log.address,
          topics: [...log.topics],
          data: log.data,
        })),
      };
    },
    readContract: async ({ address, contract, functionName, args }) =>
      client.readContract({
        address: address as `0x${string}`,
        abi: ABI_BY_CONTRACT[contract] as never,
        functionName,
        args,
      } as never),
    simulate: async ({ address, contract, functionName, args, account }) => {
      const { result } = await client.simulateContract({
        address: address as `0x${string}`,
        abi: ABI_BY_CONTRACT[contract] as never,
        functionName,
        args,
        account: account as `0x${string}`,
      } as never);
      return result;
    },
    publicDecrypt: (handles) =>
      publicDecryptWithProof({ handles, rpcUrl: config.rpcUrl }),
    nowSeconds: () => Math.floor(Date.now() / 1000),
  };
}

function amountToMicro(value: FormDataEntryValue | undefined, field: string): bigint {
  const text = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new Error(`Enter ${field} as a number with up to 6 decimal places.`);
  }
  const micro = parseUnits(text, 6);
  if (micro <= 0n) throw new Error(`Enter ${field} above zero.`);
  return micro;
}

function positiveInt(value: FormDataEntryValue | undefined, field: string): bigint {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text) || BigInt(text) <= 0n) {
    throw new Error(`Enter ${field} as a positive whole number.`);
  }
  return BigInt(text);
}

function idValue(value: FormDataEntryValue | undefined, field: string): bigint {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) throw new Error(`Enter the ${field} id as a whole number.`);
  return BigInt(text);
}

function dateToUnix(value: FormDataEntryValue | undefined, field: string, now: number): bigint {
  const text = String(value ?? "").trim();
  const ms = Date.parse(text);
  if (!text || Number.isNaN(ms)) throw new Error(`Enter a ${field}.`);
  const unix = Math.floor(ms / 1000);
  if (unix <= now) throw new Error(`The ${field} must be in the future.`);
  return BigInt(unix);
}

function boolValue(value: FormDataEntryValue | undefined, field: string): boolean {
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "true") return true;
  if (text === "false") return false;
  throw new Error(`Enter ${field} as true or false.`);
}

function tierValue(value: FormDataEntryValue | undefined): number {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text) || Number(text) > 255) {
    throw new Error("Enter tier as a whole number from 0 to 255.");
  }
  return Number(text);
}

// Decode one named event from a real receipt, restricted to logs from
// the expected contract. Returns null when the event is absent or no
// log decodes, so callers decide the fallback instead of guessing.
export function receiptEventArgs(
  receipt: Receipt,
  contractAddress: string,
  event: typeof unwrapRequestedEvent | typeof periodClosedEvent,
): Record<string, unknown> | null {
  for (const log of receipt.logs ?? []) {
    if (log.address.toLowerCase() !== contractAddress.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({
        abi: [event] as never,
        topics: log.topics as never,
        data: log.data as `0x${string}`,
      }) as unknown as { eventName: string; args: Record<string, unknown> };
      if (decoded.eventName === event.name) return decoded.args;
    } catch {
      // A different event from the same contract. Keep looking.
    }
  }
  return null;
}

function emailValue(value: FormDataEntryValue | undefined, field: string): string {
  const email = String(value ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Enter a valid ${field}.`);
  }
  return email;
}

export async function executeContractAction(args: {
  action: ContractAction;
  config: AppConfig;
  wallet: LoWallet;
  fields: Record<string, FormDataEntryValue>;
  deps?: Partial<ExecuteDeps>;
  onProgress?: (progress: Progress) => void;
  // Called once per transaction after its receipt confirms success, so
  // the supplied frontend modal can list real hashes as they land.
  onTxHash?: (txHash: string) => void;
}): Promise<ExecutionResult> {
  const { action, config, wallet, fields } = args;
  if (!config.deployed) throw new Error("Lo contracts are not deployed yet.");
  if (!wallet.ready || !wallet.senderAddress || !wallet.sendTransaction) {
    throw new Error("Sign in with email or Google first.");
  }
  const sender = wallet.senderAddress;
  const deps: ExecuteDeps = { ...defaultDeps(config, wallet), ...args.deps };
  const now = deps.nowSeconds();
  const txHashes: string[] = [];

  function addressOf(contract: string): string {
    const address = config.contracts[contract];
    if (!isAddress(address)) {
      throw new Error(
        `The ${contract} contract address is not recorded in deployments yet. Nothing was sent.`,
      );
    }
    return address;
  }
  for (const contract of requiredContracts(action)) addressOf(contract);

  async function sendRaw(to: string | null, data: string, label: string): Promise<Receipt> {
    const txHash = await wallet.sendTransaction!({
      to,
      data,
      sponsor: config.sponsorGas,
    });
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      throw new ExecutionError(
        `${label}: the wallet returned no transaction hash, so nothing is claimed as sent.`,
        [...txHashes],
      );
    }
    txHashes.push(txHash);
    const receipt = await deps.waitReceipt(txHash);
    if (receipt.status !== "success") {
      throw new ExecutionError(
        `${label} reverted on chain. Transaction ${txHash}. No success is claimed.`,
        [...txHashes],
      );
    }
    args.onTxHash?.(txHash);
    return receipt;
  }

  async function send(
    contract: string,
    to: string,
    functionName: string,
    callArgs: unknown[],
    label: string,
  ): Promise<Receipt> {
    const data = encodeFunctionData({
      abi: ABI_BY_CONTRACT[contract] as never,
      functionName,
      args: callArgs,
    } as never);
    return sendRaw(to, data, label);
  }

  function encryptFor(
    contractAddress: string,
    values: Array<{ type: string; value: boolean | bigint | number }>,
  ) {
    return deps.encrypt({ contractAddress, userAddress: sender, values });
  }

  async function resolve(field: string): Promise<string> {
    const email = emailValue(fields[field], field);
    const address = await deps.resolveEmail(email);
    if (!isAddress(address)) {
      throw new Error(
        `No bound account for ${email}. Invite them and wait for them to sign in and bind first. Nothing was sent.`,
      );
    }
    return address;
  }

  const done = (summary: string, extra: Partial<ExecutionResult> = {}): ExecutionResult => ({
    txHashes: [...txHashes],
    summary,
    ...extra,
  });

  switch (action.id) {
    case "fund": {
      const amount = amountToMicro(fields["amount"], "amount");
      const token = addressOf("token");
      let underlying = config.zamaInfrastructure["USDCMock"];
      if (!isAddress(underlying)) {
        underlying = String(
          await deps.readContract({
            address: token,
            contract: "token",
            functionName: FN.underlying,
            args: [],
          }),
        );
      }
      if (!isAddress(underlying)) {
        throw new Error("The underlying test stablecoin address is not known yet. Nothing was sent.");
      }
      args.onProgress?.({ done: 0, total: 3, label: "Minting test stablecoin" });
      await send("usdcMock", underlying, FN.mint, [sender, amount], "Mint test stablecoin");
      args.onProgress?.({ done: 1, total: 3, label: "Approving the wrapper" });
      await send("usdcMock", underlying, FN.approve, [token, amount], "Approve wrapper");
      args.onProgress?.({ done: 2, total: 3, label: "Wrapping into confidential balance" });
      await send("token", token, FN.wrap, [sender, amount], "Wrap");
      args.onProgress?.({ done: 3, total: 3, label: "Funded" });
      return done("Treasury funded: minted, approved and wrapped, each step confirmed on chain.");
    }

    case "unwrap": {
      const token = addressOf("token");
      const enc = await encryptFor(token, [
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      args.onProgress?.({ done: 0, total: 2, label: "Requesting unwrap" });
      const receipt = await send(
        "token",
        token,
        FN.unwrap,
        [sender, sender, enc.encryptedValues[0], enc.inputProof],
        "Unwrap request",
      );
      // The request id comes from the UnwrapRequested event in the real
      // receipt, never from a simulation: the balance handle can change
      // between simulate and send, and finalising a simulated id would
      // point at a request that does not exist.
      const eventArgs = receiptEventArgs(receipt, token, unwrapRequestedEvent);
      const requestId = eventArgs?.unwrapAmount;
      if (typeof requestId !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(requestId)) {
        throw new ExecutionError(
          "The unwrap request confirmed but its receipt carried no UnwrapRequested event, so the request id is unknown and finalisation was not attempted. No success is claimed for the finalise step.",
          [...txHashes],
        );
      }
      args.onProgress?.({ done: 1, total: 2, label: "Finalising with decryption proof" });
      const decrypted = await deps.publicDecrypt([requestId]);
      const cleartext = BigInt(String(decrypted.clearValues[0] ?? "0"));
      await send(
        "token",
        token,
        FN.finalizeUnwrap,
        [requestId, cleartext, decrypted.decryptionProof],
        "Finalise unwrap",
      );
      args.onProgress?.({ done: 2, total: 2, label: "Unwrapped" });
      return done("Unwrap finalised. The unwrapped amount is public, your remaining balance is not.");
    }

    case "operator-router":
    case "operator-pool":
    case "operator-factoring": {
      const targetKey = OPERATOR_TARGETS[action.id];
      const target = addressOf(targetKey);
      const days = positiveInt(fields["operator expiry days"], "operator expiry days");
      // User-protection bound, not a contract limit: the contract takes
      // a uint48 expiry, but an operator grant has no amount cap while
      // live, so the form stops a grant running past 3650 days.
      if (days > 3650n) {
        throw new Error(
          "Operator expiry is capped at 3650 days in this form. An operator grant has no amount cap while live, so pick an expiry you will review.",
        );
      }
      const until = BigInt(now) + days * 86400n;
      await send("token", addressOf("token"), FN.setOperator, [target, until], "Operator grant");
      return done(
        `Operator grant to ${targetKey} confirmed until ${new Date(Number(until) * 1000).toISOString().slice(0, 10)}. It has no amount cap while live and stops at expiry.`,
      );
    }

    case "pay-one": {
      const router = addressOf("payrollRouter");
      const contractor = await resolve("contractor email");
      const enc = await encryptFor(router, [
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      await send("payrollRouter", router, FN.pay, [contractor, enc.encryptedValues[0], enc.inputProof], "Payment");
      return done("Payment confirmed on chain. If a policy, credential or balance check failed, the amount clamped to zero with the same looking transaction.");
    }

    case "pay-batch": {
      const router = addressOf("payrollRouter");
      const rows = parsePayrollCsv(String(fields["csv"] ?? ""));
      const batches = chunkBatch(rows);
      // Resolve every email before any transaction, so an unknown row
      // stops the whole payroll with nothing sent.
      const resolved: string[] = [];
      const unknown: string[] = [];
      for (const row of rows) {
        try {
          const address = await deps.resolveEmail(row.email);
          if (!isAddress(address)) throw new Error("unbound");
          resolved.push(address);
        } catch {
          unknown.push(row.email);
          resolved.push("");
        }
      }
      if (unknown.length) {
        throw new Error(
          `No bound account for ${[...new Set(unknown)].join(", ")}. Invite them and wait for them to sign in and bind first. Nothing was sent.`,
        );
      }
      const results: BatchResult[] = [];
      let offset = 0;
      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        const contractors = resolved.slice(offset, offset + batch.length);
        offset += batch.length;
        args.onProgress?.({
          done: i,
          total: batches.length,
          label: `Batch ${i + 1} of ${batches.length} (${batch.length} rows)`,
        });
        const hashesBefore = txHashes.length;
        try {
          const enc = await encryptFor(
            router,
            batch.map((row) => ({
              type: "euint64",
              value: amountToMicro(row.amount, "amount"),
            })),
          );
          await send(
            "payrollRouter",
            router,
            FN.payBatch,
            [contractors, enc.encryptedValues, enc.inputProof],
            `Batch ${i + 1}`,
          );
          results.push({ index: i + 1, rows: batch.length, txHash: txHashes[txHashes.length - 1], error: null });
        } catch (error) {
          results.push({
            index: i + 1,
            rows: batch.length,
            txHash: txHashes.length > hashesBefore ? txHashes[txHashes.length - 1] : null,
            error: error instanceof Error ? error.message : "Batch failed.",
          });
        }
        args.onProgress?.({
          done: i + 1,
          total: batches.length,
          label: `Batch ${i + 1} of ${batches.length} done`,
        });
      }
      const failed = results.filter((r) => r.error);
      if (failed.length) {
        throw new ExecutionError(
          `${results.length - failed.length} of ${results.length} batches confirmed. Failed batches: ${failed.map((r) => r.index).join(", ")}. Those rows were not paid. Fix the cause and re-run only the failed rows.`,
          [...txHashes],
          results,
        );
      }
      return done(
        `Payroll confirmed: ${rows.length} rows in ${batches.length} batches, every batch receipt successful.`,
        { batches: results },
      );
    }

    case "pay-invoice": {
      const router = addressOf("payrollRouter");
      const enc = await encryptFor(router, [
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      await send(
        "payrollRouter",
        router,
        FN.payInvoice,
        [idValue(fields["invoice"], "invoice"), enc.encryptedValues[0], enc.inputProof],
        "Invoice payment",
      );
      return done("Invoice payment confirmed on chain.");
    }

    case "schedule": {
      const router = addressOf("payrollRouter");
      const contractor = await resolve("contractor email");
      const interval = positiveInt(fields["interval seconds"], "interval seconds");
      const firstDue = dateToUnix(fields["first due date"], "first due date", now);
      const executions = positiveInt(fields["executions"], "executions");
      // The contract stores executions as uint32. That is the only
      // bound the form mirrors.
      if (executions > 4294967295n) {
        throw new Error("Executions must fit the contract uint32 field, at most 4294967295.");
      }
      const enc = await encryptFor(router, [
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      await send(
        "payrollRouter",
        router,
        FN.schedule,
        [contractor, enc.encryptedValues[0], enc.inputProof, interval, firstDue, Number(executions)],
        "Schedule",
      );
      return done("Schedule confirmed. It executes only while your operator grant to the router is live.");
    }

    case "execute-schedule": {
      const router = addressOf("payrollRouter");
      await send("payrollRouter", router, FN.executeScheduled, [idValue(fields["schedule"], "schedule")], "Execute schedule");
      return done("Scheduled payment executed and confirmed.");
    }

    case "cancel-schedule": {
      const router = addressOf("payrollRouter");
      await send("payrollRouter", router, FN.cancelSchedule, [idValue(fields["schedule"], "schedule")], "Cancel schedule");
      return done("Schedule cancelled and confirmed.");
    }

    case "policy": {
      const policy = addressOf("spendPolicy");
      const enc = await encryptFor(policy, [
        { type: "euint64", value: amountToMicro(fields["enc:per payment cap"], "per payment cap") },
        { type: "euint64", value: amountToMicro(fields["enc:window cap"], "window cap") },
        { type: "euint64", value: amountToMicro(fields["enc:reserve floor"], "reserve floor") },
        { type: "euint64", value: amountToMicro(fields["enc:treasury snapshot"], "treasury snapshot") },
        { type: "ebool", value: boolValue(fields["enc:require credential (true or false)"], "require credential") },
        { type: "euint8", value: tierValue(fields["enc:required tier"]) },
      ]);
      const windowLength = positiveInt(fields["window length seconds"], "window length seconds");
      await send("spendPolicy", policy, FN.setPolicy, [...enc.encryptedValues, windowLength, enc.inputProof], "Set policy");
      return done("Policy confirmed on chain. Values stay encrypted.");
    }

    case "treasury-snapshot": {
      const policy = addressOf("spendPolicy");
      const enc = await encryptFor(policy, [
        { type: "euint64", value: amountToMicro(fields["enc:treasury snapshot"], "treasury snapshot") },
      ]);
      await send("spendPolicy", policy, FN.setTreasurySnapshot, [enc.encryptedValues[0], enc.inputProof], "Treasury snapshot");
      return done("Treasury snapshot refreshed and confirmed.");
    }

    case "sealed-bid-job": {
      const jobs = addressOf("sealedBidJobs");
      const deadline = dateToUnix(fields["deadline date"], "deadline date", now);
      const enc = await encryptFor(jobs, [
        { type: "euint64", value: amountToMicro(fields["enc:reserve ceiling"], "reserve ceiling") },
      ]);
      await send("sealedBidJobs", jobs, FN.postJob, [enc.encryptedValues[0], deadline, enc.inputProof], "Post job");
      return done("Job posted and confirmed. The reserve ceiling stays encrypted.");
    }

    case "submit-bid": {
      const jobs = addressOf("sealedBidJobs");
      const enc = await encryptFor(jobs, [
        { type: "euint64", value: amountToMicro(fields["enc:quote"], "quote") },
      ]);
      await send("sealedBidJobs", jobs, FN.submitBid, [idValue(fields["job"], "job"), enc.encryptedValues[0], enc.inputProof], "Submit bid");
      return done("Bid confirmed. Your quote stays encrypted.");
    }

    case "evaluate-bid": {
      const jobs = addressOf("sealedBidJobs");
      await send("sealedBidJobs", jobs, FN.evaluateJob, [idValue(fields["job"], "job")], "Evaluate bids");
      return done("Evaluation confirmed. Losing quotes were not granted to the payer.");
    }

    case "award-bid": {
      const jobs = addressOf("sealedBidJobs");
      const jobId = idValue(fields["job"], "job");
      args.onProgress?.({ done: 0, total: 2, label: "Awarding job" });
      await send("sealedBidJobs", jobs, FN.awardJob, [jobId], "Award job");
      const handle = String(
        await deps.readContract({
          address: jobs,
          contract: "sealedBidJobs",
          functionName: FN.bestBidderHandle,
          args: [jobId],
        }),
      );
      args.onProgress?.({ done: 1, total: 2, label: "Finalising award with decryption proof" });
      const decrypted = await deps.publicDecrypt([handle]);
      await send(
        "sealedBidJobs",
        jobs,
        FN.finalizeAward,
        [jobId, decrypted.abiEncodedCleartexts, decrypted.decryptionProof],
        "Finalise award",
      );
      args.onProgress?.({ done: 2, total: 2, label: "Awarded" });
      return done("Award finalised and confirmed. Only the winning identity became public.");
    }

    case "agent": {
      const policy = addressOf("spendPolicy");
      const agent = await resolve("agent email");
      const enc = await encryptFor(policy, [
        { type: "euint64", value: amountToMicro(fields["enc:daily cap"], "daily cap") },
        { type: "euint64", value: amountToMicro(fields["enc:per transaction cap"], "per transaction cap") },
      ]);
      await send("spendPolicy", policy, FN.registerAgent, [agent, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof], "Register agent");
      return done("Agent sub-account registered and confirmed. Caps stay encrypted.");
    }

    case "agent-revoke": {
      const policy = addressOf("spendPolicy");
      const agent = await resolve("agent email");
      await send("spendPolicy", policy, FN.revokeAgent, [agent], "Revoke agent");
      return done("Agent sub-account revoked and confirmed.");
    }

    case "auditor-setup": {
      const bytecode = config.auditorAccessBytecode;
      if (!bytecode || !/^0x[0-9a-fA-F]+$/.test(bytecode)) {
        throw new Error(
          "AuditorAccess creation bytecode is not recorded in deployments yet, so your own instance cannot be deployed from here. Nothing was sent.",
        );
      }
      const total = 1 + AUDITOR_REGISTRATION_CONTRACTS.length;
      args.onProgress?.({ done: 0, total, label: "Deploying your AuditorAccess" });
      const deployData = concatHex([
        bytecode as `0x${string}`,
        encodeAbiParameters([{ type: "address" }], [sender as `0x${string}`]),
      ]);
      const receipt = await sendRaw(null, deployData, "Deploy AuditorAccess");
      const deployed = receipt.contractAddress ?? "";
      if (!isAddress(deployed)) {
        throw new ExecutionError(
          "The deployment receipt carried no contract address, so registration was not attempted. No success is claimed beyond the deployment transaction.",
          [...txHashes],
        );
      }
      for (let i = 0; i < AUDITOR_REGISTRATION_CONTRACTS.length; i++) {
        const key = AUDITOR_REGISTRATION_CONTRACTS[i];
        args.onProgress?.({ done: i + 1, total, label: `Registering on ${key}` });
        await send(key, addressOf(key), FN.setAuditorAccess, [deployed], `Register AuditorAccess on ${key}`);
      }
      args.onProgress?.({ done: total, total, label: "Accountant access ready" });
      return done(
        `Your AuditorAccess is deployed at ${deployed} and registered on the router, policy and period totals. Use that address when delegating to an accountant.`,
        { deployedAddress: deployed },
      );
    }

    case "auditor-delegate":
    case "auditor-revoke": {
      const accountant = await resolve("accountant email");
      const auditorAddress = String(fields["your auditor access address"] ?? "").trim();
      if (!isAddress(auditorAddress)) {
        throw new Error("Enter your AuditorAccess address from the setup step. Nothing was sent.");
      }
      const scopeText = String(fields["contracts in scope (comma list, blank for all)"] ?? "").trim();
      const scope = scopeText
        ? scopeText.split(",").map((s) => s.trim()).filter(Boolean)
        : [...AUDITOR_SCOPE_CONTRACTS];
      for (const key of scope) {
        if (!AUDITOR_SCOPE_CONTRACTS.includes(key as never)) {
          throw new Error(`Unknown contract in scope: ${key}. Use ${AUDITOR_SCOPE_CONTRACTS.join(", ")}. Nothing was sent.`);
        }
        addressOf(key);
      }
      const alreadySet: string[] = [];
      if (action.id === "auditor-delegate") {
        const expiry = dateToUnix(fields["expiry date"], "expiry date", now);
        for (let i = 0; i < scope.length; i++) {
          const key = scope[i];
          args.onProgress?.({ done: i, total: scope.length, label: `Delegating ${key}` });
          // Same-expiry delegation reverts in the ACL. Read first and
          // report already-set instead of sending a doomed transaction.
          let current: bigint | null = null;
          try {
            current = BigInt(
              String(
                await deps.readContract({
                  address: auditorAddress,
                  contract: "auditorAccess",
                  functionName: FN.auditorExpiryOf,
                  args: [accountant, addressOf(key)],
                }),
              ),
            );
          } catch {
            current = null;
          }
          if (current !== null && current === expiry) {
            alreadySet.push(key);
            continue;
          }
          try {
            await send("auditorAccess", auditorAddress, FN.delegate, [accountant, addressOf(key), expiry], `Delegate ${key}`);
          } catch (error) {
            if (isSameExpiryError(error)) {
              alreadySet.push(key);
              continue;
            }
            throw error;
          }
        }
        args.onProgress?.({ done: scope.length, total: scope.length, label: "Delegation done" });
        const sent = scope.filter((k) => !alreadySet.includes(k));
        return done(
          [
            sent.length ? `Delegated for ${sent.join(", ")} until the expiry you chose.` : "",
            alreadySet.length
              ? `Already set with that exact expiry for ${alreadySet.join(", ")}, so no transaction was sent for those.`
              : "",
          ]
            .filter(Boolean)
            .join(" "),
          { alreadySet },
        );
      }
      for (let i = 0; i < scope.length; i++) {
        const key = scope[i];
        args.onProgress?.({ done: i, total: scope.length, label: `Revoking ${key}` });
        await send("auditorAccess", auditorAddress, FN.revokeDelegation, [accountant, addressOf(key)], `Revoke ${key}`);
      }
      args.onProgress?.({ done: scope.length, total: scope.length, label: "Revoked" });
      return done(`Accountant access revoked for ${scope.join(", ")} and confirmed.`);
    }

    case "period-close": {
      const totals = addressOf("periodTotals");
      args.onProgress?.({ done: 0, total: 2, label: "Closing period" });
      const receipt = await send("periodTotals", totals, FN.closePeriod, [sender], "Close period");
      // The period id comes from the PeriodClosed event in the real
      // receipt. Reading currentPeriodOf before sending races the
      // keeper: if the keeper closed first, this transaction closed
      // the next period, and finalising the pre-read id would publish
      // the wrong period.
      const eventArgs = receiptEventArgs(receipt, totals, periodClosedEvent);
      let periodId: bigint;
      if (
        eventArgs &&
        String(eventArgs.payer ?? "").toLowerCase() === sender.toLowerCase() &&
        (typeof eventArgs.periodId === "bigint" || typeof eventArgs.periodId === "number")
      ) {
        periodId = BigInt(eventArgs.periodId as bigint);
      } else {
        // Fallback only when the event is absent: the period this
        // transaction closed is the one before the now-current period,
        // and it must verify as closed and unfinalized before use.
        const current = BigInt(
          String(
            await deps.readContract({
              address: totals,
              contract: "periodTotals",
              functionName: FN.currentPeriodOf,
              args: [sender],
            }),
          ),
        );
        if (current === 0n) {
          throw new ExecutionError(
            "The close confirmed but no PeriodClosed event was in the receipt and no closed period could be verified, so finalisation was not attempted.",
            [...txHashes],
          );
        }
        periodId = current - 1n;
        const info = (await deps.readContract({
          address: totals,
          contract: "periodTotals",
          functionName: "periodInfo",
          args: [sender, periodId],
        })) as unknown[];
        if (!Array.isArray(info) || info[0] !== true || info[1] !== false) {
          throw new ExecutionError(
            "The close confirmed but the closed period could not be verified from chain state, so finalisation was not attempted.",
            [...txHashes],
          );
        }
      }
      const handle = String(
        await deps.readContract({
          address: totals,
          contract: "periodTotals",
          functionName: FN.periodTotalHandle,
          args: [sender, periodId],
        }),
      );
      args.onProgress?.({ done: 1, total: 2, label: "Finalising total with decryption proof" });
      const decrypted = await deps.publicDecrypt([handle]);
      await send(
        "periodTotals",
        totals,
        FN.finalizePeriod,
        [sender, periodId, decrypted.abiEncodedCleartexts, decrypted.decryptionProof],
        "Finalise period",
      );
      args.onProgress?.({ done: 2, total: 2, label: "Period published" });
      return done("Period closed and finalised. The total is public, line items are not.");
    }

    case "advance": {
      const pool = addressOf("advancePool");
      const payer = await resolve("payer email");
      const enc = await encryptFor(pool, [
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      await send("advancePool", pool, FN.requestAdvance, [payer, enc.encryptedValues[0], enc.inputProof], "Take advance");
      return done("Advance request confirmed. Above your limit it clamps to zero with the same looking transaction.");
    }

    case "invoice-issue": {
      const factoring = addressOf("invoiceFactoring");
      const payer = await resolve("payer email");
      const dueDate = dateToUnix(fields["due date"], "due date", now);
      const enc = await encryptFor(factoring, [
        { type: "euint64", value: amountToMicro(fields["enc:face value"], "face value") },
      ]);
      await send("invoiceFactoring", factoring, FN.issueInvoice, [payer, enc.encryptedValues[0], dueDate, enc.inputProof], "Issue invoice");
      return done("Invoice issued and confirmed. The payer must accept it before it can be factored.");
    }

    case "invoice-accept": {
      const factoring = addressOf("invoiceFactoring");
      await send("invoiceFactoring", factoring, FN.acceptInvoice, [idValue(fields["invoice"], "invoice")], "Accept invoice");
      return done("Invoice accepted and confirmed.");
    }

    case "invoice-advance": {
      const factoring = addressOf("invoiceFactoring");
      await send("invoiceFactoring", factoring, FN.advanceAgainstInvoice, [idValue(fields["invoice"], "invoice")], "Invoice advance");
      return done("Invoice advance confirmed. If liquidity clamped it, the invoice stays open and this can be retried.");
    }

    case "invoice-close": {
      const factoring = addressOf("invoiceFactoring");
      await send("invoiceFactoring", factoring, FN.closeInvoice, [idValue(fields["invoice"], "invoice")], "Close invoice");
      return done("Your close approval is confirmed. The invoice closes when both parties have approved.");
    }

    case "invoice-cancel": {
      const factoring = addressOf("invoiceFactoring");
      await send("invoiceFactoring", factoring, FN.cancelInvoice, [idValue(fields["invoice"], "invoice")], "Cancel invoice");
      return done("Invoice cancelled and confirmed.");
    }

    case "income-proof": {
      const proof = addressOf("incomeProof");
      // The supplied form has no payer field; lib/api.ts derives the one
      // payer from Payment events and passes the address directly. The
      // email path stays for callers that collect it.
      const payerAddress = String(fields["payer address"] ?? "").trim();
      const payer = isAddress(payerAddress)
        ? payerAddress
        : await resolve("payer email");
      const verifier = await resolve("verifier email");
      const expiry = dateToUnix(fields["expiry date"], "expiry date", now);
      const label = String(fields["label"] ?? "").trim();
      if (!label || label.length > 120) throw new Error("Enter a proof label up to 120 characters.");
      const enc = await encryptFor(proof, [
        { type: "euint64", value: amountToMicro(fields["enc:threshold"], "threshold") },
      ]);
      await send(
        "incomeProof",
        proof,
        FN.prove,
        [payer, verifier, enc.encryptedValues[0], expiry, label, enc.inputProof],
        "Create income proof",
      );
      return done("Income proof confirmed. The verifier sees one yes or no, never the amount.");
    }

    case "income-proof-revoke": {
      const proof = addressOf("incomeProof");
      await send("incomeProof", proof, FN.revokeProof, [idValue(fields["proof"], "proof")], "Revoke income proof");
      return done("Income proof revoked and confirmed.");
    }

    case "issuer-issue": {
      const registry = addressOf("credentialRegistry");
      const subject = await resolve("subject email");
      const enc = await encryptFor(registry, [
        { type: "ebool", value: boolValue(fields["enc:approved flag (true or false)"], "approved flag") },
        { type: "euint8", value: tierValue(fields["enc:tier"]) },
      ]);
      await send("credentialRegistry", registry, FN.issueCredential, [subject, enc.encryptedValues[0], enc.encryptedValues[1], enc.inputProof], "Issue credential");
      return done("Credential confirmed. The approved flag and tier stay encrypted.");
    }

    case "issuer-revoke": {
      const registry = addressOf("credentialRegistry");
      const subject = await resolve("subject email");
      await send("credentialRegistry", registry, FN.revokeCredential, [subject], "Revoke credential");
      return done("Credential revoked and confirmed.");
    }

    case "lender-deposit":
    case "lender-withdraw":
    case "invoice-lender-deposit":
    case "invoice-lender-withdraw": {
      const pool = addressOf(action.contract);
      const enc = await encryptFor(pool, [
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      await send(action.contract, pool, action.functionName, [enc.encryptedValues[0], enc.inputProof], action.title);
      return done(`${action.title} confirmed on chain. Amounts stay encrypted; a withdrawal over available liquidity clamps.`);
    }

    case "lender-claim-fees": {
      const pool = addressOf("advancePool");
      // Pending-fees read first: settled pending fees only. The claim
      // itself settles any fee index movement since the last settle
      // before paying, so this read never gates the claim amount.
      await deps.readContract({
        address: pool,
        contract: "advancePool",
        functionName: FN.pendingFeesHandle,
        args: [sender],
      });
      await send("advancePool", pool, FN.claimFees, [], action.title);
      return done(
        "Fee claim confirmed on chain. It pays the smaller of pending fees, fee reserve and liquidity, so it may have paid partly while fee cash is lent out. Any remainder stays pending for a later claim. Amounts stay encrypted.",
      );
    }

    case "lender-finalize-epoch": {
      const pool = addressOf("advancePool");
      // Permissionless on chain, so any signed in account can run it
      // when the keeper has not. Same proof path the keeper uses: read
      // the four snapshot handles, fetch the public decryption proof
      // client side, then finalizeEpoch with it.
      const current = BigInt(
        String(
          await deps.readContract({
            address: pool,
            contract: "advancePool",
            functionName: FN.currentEpoch,
            args: [],
          }),
        ),
      );
      if (current === 0n) {
        throw new Error("No epoch has closed yet, so there is nothing to finalise. Nothing was sent.");
      }
      const epochId = current - 1n;
      const info = (await deps.readContract({
        address: pool,
        contract: "advancePool",
        functionName: FN.epochInfo,
        args: [epochId],
      })) as unknown[];
      if (!Array.isArray(info) || info[0] !== true || info[1] !== false) {
        throw new Error(
          `Epoch ${epochId} is not closed awaiting finalisation, so nothing was sent.`,
        );
      }
      const handles = (await deps.readContract({
        address: pool,
        contract: "advancePool",
        functionName: FN.epochHandles,
        args: [epochId],
      })) as unknown[];
      if (!Array.isArray(handles) || handles.length !== 4) {
        throw new Error("The epoch snapshot handles could not be read, so nothing was sent.");
      }
      args.onProgress?.({ done: 0, total: 1, label: "Fetching decryption proof and finalising epoch" });
      const decrypted = await deps.publicDecrypt(handles.map((h) => String(h)));
      await send(
        "advancePool",
        pool,
        FN.finalizeEpoch,
        [epochId, decrypted.abiEncodedCleartexts, decrypted.decryptionProof],
        "Finalise epoch",
      );
      args.onProgress?.({ done: 1, total: 1, label: "Epoch finalised" });
      return done(
        `Epoch ${epochId} finalised and confirmed. Its totals are public, deposits reopen, and fee shares for the epoch are settled by the next claim, deposit or withdraw.`,
      );
    }

    default:
      throw new Error(`Action ${action.id} has no execution path. Nothing was sent.`);
  }
}
