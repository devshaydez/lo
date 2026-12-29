"use client";
import { useEffect, useState } from "react";
import type { ContractAction } from "../lib/contracts";
import { requiredContracts } from "../lib/contracts";
import { explorerTxUrl, type AppConfig } from "../lib/config";
import { VisibilityPanel } from "./VisibilityPanel";
import { useLoWallet } from "./wallet-context";

type BatchResult = {
  index: number;
  rows: number;
  txHash: string | null;
  error: string | null;
};

type State =
  | { kind: "idle" }
  | { kind: "working"; message: string; done: number; total: number }
  | { kind: "done"; summary: string; txHashes: string[]; batches?: BatchResult[] }
  | { kind: "error"; message: string; txHashes: string[]; batches?: BatchResult[] };

export function ActionCard({
  action,
  config,
}: {
  action: ContractAction;
  config: AppConfig;
}) {
  const wallet = useLoWallet();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [csv, setCsv] = useState("");
  const missing = requiredContracts(action).filter((key) => !config.contracts[key]);
  const bytecodeMissing = action.id === "auditor-setup" && !config.auditorAccessBytecode;
  const unavailable = !config.deployed || missing.length > 0 || bytecodeMissing;
  const needsSignIn = !config.signInConfigured || !wallet.ready;
  // The finalize epoch card shows only while a closed epoch is waiting
  // for finalisation. Before deployment it shows the same unavailable
  // state as every other card. A failed read keeps the card visible so
  // the action itself can report the plain error.
  const [epochWaiting, setEpochWaiting] = useState<boolean | null>(null);
  useEffect(() => {
    if (action.id !== "lender-finalize-epoch" || unavailable) return;
    let cancelled = false;
    (async () => {
      try {
        const [{ publicClient }, { advancePoolAbi }] = await Promise.all([
          import("../lib/fhe"),
          import("../lib/abis"),
        ]);
        const client = publicClient(config.rpcUrl);
        const pool = config.contracts["advancePool"] as `0x${string}`;
        const current = (await client.readContract({
          address: pool,
          abi: advancePoolAbi as never,
          functionName: "currentEpoch",
          args: [],
        } as never)) as bigint;
        if (current === 0n) {
          if (!cancelled) setEpochWaiting(false);
          return;
        }
        const info = (await client.readContract({
          address: pool,
          abi: advancePoolAbi as never,
          functionName: "epochInfo",
          args: [current - 1n],
        } as never)) as unknown[];
        if (!cancelled) setEpochWaiting(info[0] === true && info[1] === false);
      } catch {
        if (!cancelled) setEpochWaiting(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [action.id, unavailable, config]);
  if (action.id === "lender-finalize-epoch" && !unavailable && epochWaiting === false) {
    return null;
  }

  async function submit(formData: FormData) {
    if (unavailable || needsSignIn) return;
    setState({ kind: "working", message: "Encrypting and sending from your account.", done: 0, total: 1 });
    try {
      const { executeContractAction } = await import("../lib/execute");
      const fields = Object.fromEntries(formData.entries());
      if (action.id === "pay-batch") fields["csv"] = csv;
      const result = await executeContractAction({
        action,
        config,
        wallet,
        fields,
        onProgress: (progress) =>
          setState({ kind: "working", message: progress.label, done: progress.done, total: progress.total }),
      });
      setState({ kind: "done", summary: result.summary, txHashes: result.txHashes, batches: result.batches });
    } catch (error) {
      const e = error as { message?: string; txHashes?: string[]; batches?: BatchResult[] };
      setState({
        kind: "error",
        message: e.message ?? "Something failed. Nothing was sent.",
        txHashes: e.txHashes ?? [],
        batches: e.batches,
      });
    }
  }

  function txLinks(hashes: string[]) {
    if (!hashes.length) return null;
    return (
      <ul>
        {hashes.map((hash) => {
          const url = explorerTxUrl(hash);
          return (
            <li key={hash}>
              {url ? <a href={url}>View transaction on BSC testnet explorer</a> : hash}
            </li>
          );
        })}
      </ul>
    );
  }

  function batchList(batches?: BatchResult[]) {
    if (!batches?.length) return null;
    return (
      <ul>
        {batches.map((batch) => (
          <li key={batch.index}>
            Batch {batch.index} ({batch.rows} rows): {batch.error ? `failed. ${batch.error}` : "confirmed."}{" "}
            {batch.txHash && explorerTxUrl(batch.txHash) ? (
              <a href={explorerTxUrl(batch.txHash) as string}>Explorer</a>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <article className="card">
      <h3>{action.title}</h3>
      <p>{action.description}</p>
      <p className="contract-ref">
        Contract call: {action.contract}.{action.functionName}
      </p>
      {action.note ? (
        <p className="state state-error" role="alert">
          {action.note}
        </p>
      ) : null}
      {unavailable ? (
        <p className="state state-unavailable" role="status">
          {bytecodeMissing && config.deployed
            ? "Unavailable: AuditorAccess creation bytecode is not recorded in deployments yet."
            : "Unavailable: Lo contracts are not deployed yet. This screen is ready for the one approved deployment and shows no placeholder numbers."}
        </p>
      ) : needsSignIn ? (
        <p className="state state-unavailable" role="status">
          {config.signInConfigured
            ? "Sign in with email or Google to use this."
            : "Unavailable: sign-in not configured yet."}
        </p>
      ) : null}
      <form action={submit}>
        {action.id === "pay-batch" ? (
          <>
            <label>
              Payroll CSV file (email,amount per row, split into batches of 2)
              <input
                type="file"
                accept=".csv,text/csv,text/plain"
                disabled={unavailable || needsSignIn}
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  if (file) setCsv(await file.text());
                }}
              />
            </label>
            <label>
              Or paste CSV rows
              <textarea
                name="csv"
                rows={5}
                value={csv}
                onChange={(event) => setCsv(event.target.value)}
                disabled={unavailable || needsSignIn}
              />
            </label>
          </>
        ) : (
          action.plainInputs.map((field) => (
            <label key={field}>
              {field}
              <input
                name={field}
                type={/date|deadline/i.test(field) ? "date" : "text"}
                disabled={unavailable || needsSignIn}
              />
            </label>
          ))
        )}
        {action.encryptedInputs.map((field) => (
          <label key={field}>
            {field} (encrypted before sending)
            <input name={`enc:${field}`} inputMode="decimal" disabled={unavailable || needsSignIn} />
          </label>
        ))}
        <button type="submit" disabled={unavailable || needsSignIn || state.kind === "working"}>
          {state.kind === "working" ? "Working" : action.title}
        </button>
      </form>
      {state.kind === "working" ? (
        <div role="status">
          <p>{state.message}</p>
          <progress
            value={state.done}
            max={Math.max(state.total, 1)}
            aria-label={`${state.done} of ${state.total} transactions confirmed`}
          />
          <p>
            {state.done} of {state.total} transactions confirmed.
          </p>
        </div>
      ) : null}
      {state.kind === "error" ? (
        <div className="state state-error" role="alert">
          <p>{state.message}</p>
          {batchList(state.batches)}
          {txLinks(state.txHashes)}
        </div>
      ) : null}
      {state.kind === "done" ? (
        <div className="state state-done" role="status">
          <p>{state.summary}</p>
          {batchList(state.batches)}
          {txLinks(state.txHashes)}
        </div>
      ) : null}
      <VisibilityPanel action={action.action} />
    </article>
  );
}
