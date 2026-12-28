"use client";
import { useState } from "react";
import type { ContractAction } from "../lib/contracts";
import { explorerTxUrl, type AppConfig } from "../lib/config";
import { VisibilityPanel } from "./VisibilityPanel";
import { useLoWallet } from "./wallet-context";

type State =
  | { kind: "idle" }
  | { kind: "working"; message: string }
  | { kind: "done"; txHash: string }
  | { kind: "error"; message: string };

export function ActionCard({
  action,
  config,
}: {
  action: ContractAction;
  config: AppConfig;
}) {
  const wallet = useLoWallet();
  const [state, setState] = useState<State>({ kind: "idle" });
  const contractAddress = config.contracts[action.contract] ?? null;
  const unavailable = !config.deployed || !contractAddress;
  const needsSignIn = !config.signInConfigured || !wallet.ready;

  async function submit(formData: FormData) {
    if (unavailable || needsSignIn) return;
    setState({ kind: "working", message: "Encrypting and sending from your account." });
    try {
      const { executeContractAction } = await import("../lib/execute");
      const txHash = await executeContractAction({
        action,
        contractAddress: contractAddress as string,
        config,
        wallet,
        fields: Object.fromEntries(formData.entries()),
      });
      setState({ kind: "done", txHash });
    } catch (error) {
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : "Something failed. Nothing was sent.",
      });
    }
  }

  const txUrl = state.kind === "done" ? explorerTxUrl(state.txHash) : null;

  return (
    <article className="card">
      <h3>{action.title}</h3>
      <p>{action.description}</p>
      <p className="contract-ref">
        Contract call: {action.contract}.{action.functionName}
      </p>
      {unavailable ? (
        <p className="state state-unavailable" role="status">
          Unavailable: Lo contracts are not deployed yet. This screen is ready
          for the one approved deployment and shows no placeholder numbers.
        </p>
      ) : needsSignIn ? (
        <p className="state state-unavailable" role="status">
          {config.signInConfigured
            ? "Sign in with email or Google to use this."
            : "Unavailable: sign-in not configured yet."}
        </p>
      ) : null}
      <form action={submit}>
        {action.plainInputs.map((field) => (
          <label key={field}>
            {field}
            <input name={field} disabled={unavailable || needsSignIn} />
          </label>
        ))}
        {action.encryptedInputs.map((field) => (
          <label key={field}>
            {field} (encrypted before sending)
            <input
              name={`enc:${field}`}
              inputMode="decimal"
              disabled={unavailable || needsSignIn}
            />
          </label>
        ))}
        {action.id === "pay-batch" ? (
          <label>
            Payroll CSV (email,amount per row, split into batches of 2)
            <textarea name="csv" rows={5} disabled={unavailable || needsSignIn} />
          </label>
        ) : null}
        <button type="submit" disabled={unavailable || needsSignIn || state.kind === "working"}>
          {state.kind === "working" ? "Working" : action.title}
        </button>
      </form>
      {state.kind === "working" ? <p role="status">{state.message}</p> : null}
      {state.kind === "error" ? (
        <p className="state state-error" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.kind === "done" && txUrl ? (
        <p className="state state-done" role="status">
          Sent. <a href={txUrl}>View transaction on BSC testnet explorer</a>
        </p>
      ) : null}
      <VisibilityPanel action={action.action} />
    </article>
  );
}
