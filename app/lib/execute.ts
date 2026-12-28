// Execution through the signed in embedded wallet. The embedded wallet is
// the sender for every transaction, because Zama binds encrypted input
// proofs to contract and sender. Gas sponsorship is passed only when the
// NEXT_PUBLIC_LO_SPONSOR_GAS flag is on; the tBNB drip is the primary path.
//
// Counterparty resolution: screens take emails, never addresses. Turning
// an email into the bound embedded wallet address needs the invite record,
// which is scoped server state. Until Privy server side session checks are
// wired after deployment, actions that need a counterparty address stop
// with a plain message instead of guessing. Amount only actions execute.
import { encodeFunctionData, parseUnits } from "viem";
import type { ContractAction } from "./contracts";
import { chunkBatch, parsePayrollCsv } from "./contracts";
import { MAX_BATCH } from "./config";
import type { AppConfig } from "./config";
import type { LoWallet } from "../components/wallet-context";
import { encryptValuesFor } from "./fhe";
import * as abis from "./abis";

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
};

function amountToMicro(value: FormDataEntryValue | undefined, field: string): bigint {
  const text = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new Error(`Enter ${field} as a number with up to 6 decimal places.`);
  }
  return parseUnits(text, 6);
}

function counterpartyBlocked(what: string): Error {
  return new Error(
    `${what} needs the bound account for that email. Invite binding and counterparty lookup go live with the approved deployment and Privy session checks. Nothing was sent.`,
  );
}

export async function executeContractAction(args: {
  action: ContractAction;
  contractAddress: string;
  config: AppConfig;
  wallet: LoWallet;
  fields: Record<string, FormDataEntryValue>;
}): Promise<string> {
  const { action, contractAddress, config, wallet, fields } = args;
  if (!config.deployed) throw new Error("Lo contracts are not deployed yet.");
  if (!wallet.ready || !wallet.senderAddress || !wallet.sendTransaction) {
    throw new Error("Sign in with email or Google first.");
  }
  const sender = wallet.senderAddress;
  const abi = ABI_BY_CONTRACT[action.contract] as never;

  async function send(functionName: string, callArgs: unknown[]): Promise<string> {
    const data = encodeFunctionData({ abi, functionName, args: callArgs } as never);
    return wallet.sendTransaction!({
      to: contractAddress,
      data,
      sponsor: config.sponsorGas,
    });
  }

  async function encrypt(values: Array<{ type: string; value: boolean | bigint | number }>) {
    return encryptValuesFor({
      contractAddress,
      userAddress: sender,
      values,
      rpcUrl: config.rpcUrl,
    });
  }

  switch (action.id) {
    case "fund": {
      const amount = amountToMicro(fields["amount"], "amount");
      return send("wrap", [sender, amount]);
    }
    case "lender-deposit":
    case "lender-withdraw": {
      const enc = await encrypt([
        { type: "euint64", value: amountToMicro(fields["enc:amount"], "amount") },
      ]);
      return send(action.functionName, [enc.encryptedValues[0], enc.inputProof]);
    }
    case "policy": {
      const enc = await encrypt([
        { type: "euint64", value: amountToMicro(fields["enc:per payment cap"], "per payment cap") },
        { type: "euint64", value: amountToMicro(fields["enc:window cap"], "window cap") },
        { type: "euint64", value: amountToMicro(fields["enc:reserve floor"], "reserve floor") },
        { type: "euint64", value: amountToMicro(fields["enc:treasury snapshot"], "treasury snapshot") },
        { type: "ebool", value: String(fields["enc:require credential (true or false)"] ?? "").trim().toLowerCase() === "true" },
        { type: "euint8", value: Number(fields["enc:required tier"] ?? 0) },
      ]);
      const windowLength = BigInt(String(fields["window length seconds"] ?? "0"));
      if (windowLength <= 0n) throw new Error("Window length must be positive seconds.");
      return send("setPolicy", [...enc.encryptedValues, windowLength, enc.inputProof]);
    }
    case "treasury-snapshot": {
      const enc = await encrypt([
        { type: "euint64", value: amountToMicro(fields["enc:treasury snapshot"], "treasury snapshot") },
      ]);
      return send("setTreasurySnapshot", [enc.encryptedValues[0], enc.inputProof]);
    }
    case "sealed-bid-job": {
      const enc = await encrypt([
        { type: "euint64", value: amountToMicro(fields["enc:reserve ceiling"], "reserve ceiling") },
      ]);
      const deadline = BigInt(Math.floor(new Date(String(fields["deadline"])).getTime() / 1000));
      if (deadline <= 0n) throw new Error("Enter a job deadline date.");
      return send("postJob", [enc.encryptedValues[0], deadline, enc.inputProof]);
    }
    case "submit-bid": {
      const enc = await encrypt([
        { type: "euint64", value: amountToMicro(fields["enc:quote"], "quote") },
      ]);
      return send("submitBid", [BigInt(String(fields["job"] ?? "0")), enc.encryptedValues[0], enc.inputProof]);
    }
    case "invoice-accept": {
      return send("acceptInvoice", [BigInt(String(fields["invoice"] ?? "0"))]);
    }
    case "invoice-advance": {
      return send("advanceAgainstInvoice", [BigInt(String(fields["invoice"] ?? "0"))]);
    }
    case "period-close": {
      return send("closePeriod", [sender]);
    }
    case "pay-batch": {
      // Parse and chunk locally so CSV errors surface before any send.
      // Sending still needs bound counterparty accounts per row.
      const rows = parsePayrollCsv(String(fields["csv"] ?? ""));
      const batches = chunkBatch(rows);
      throw counterpartyBlocked(
        `Payroll batch (${rows.length} rows in ${batches.length} batches of up to ${MAX_BATCH})`,
      );
    }
    default:
      throw counterpartyBlocked(action.title);
  }
}
