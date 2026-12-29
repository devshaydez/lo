import { existsSync } from "node:fs";
import { assertChainAllowed, type KeeperConfig } from "./config.js";
import { log } from "./logger.js";
import type { IdempotencyStore } from "./store.js";

export type ScheduleInfo = {
  payer: string;
  contractor: string;
  interval: bigint;
  nextDue: bigint;
  executionsLeft: number;
  cancelled: boolean;
  exists: boolean;
};

export type PublicDecryption = {
  abiEncodedCleartexts: string;
  decryptionProof: string;
};

// Chain surface the keeper needs. Real implementation is in chain.ts with
// viem. Tests use a mock. No method returns a decrypted amount to logs:
// public decryption results go straight into finalize calls.
export interface ChainClient {
  chainId(): Promise<number>;
  nowSeconds(): Promise<number>;
  scheduleInfo(scheduleId: bigint): Promise<ScheduleInfo>;
  isOperator(holder: string, spender: string): Promise<boolean>;
  executeScheduled(scheduleId: bigint): Promise<string>;
  currentPeriodOf(payer: string): Promise<bigint>;
  periodInfo(payer: string, periodId: bigint): Promise<{ closed: boolean; finalized: boolean }>;
  periodTotalHandle(payer: string, periodId: bigint): Promise<string>;
  closePeriod(payer: string): Promise<string>;
  finalizePeriod(payer: string, periodId: bigint, d: PublicDecryption): Promise<string>;
  currentEpoch(): Promise<bigint>;
  epochInfo(epochId: bigint): Promise<{ closed: boolean; finalized: boolean }>;
  // Outstanding, deposited, liquidity, accruedFees, in that order.
  epochHandles(epochId: bigint): Promise<[string, string, string, string]>;
  closeEpoch(): Promise<string>;
  finalizeEpoch(epochId: bigint, d: PublicDecryption): Promise<string>;
  // Returns null when public decryption is not ready yet.
  publicDecrypt(handles: string[]): Promise<PublicDecryption | null>;
}

export type KeeperDeps = {
  config: KeeperConfig;
  chain: ChainClient;
  store: IdempotencyStore;
  sleep?: (ms: number) => Promise<void>;
  killFileExists?: (path: string) => boolean;
};

export type JobOutcome = {
  key: string;
  status: "done" | "skipped" | "failed" | "waiting";
  reason: string;
  txHash?: string;
};

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Keeper {
  constructor(private deps: KeeperDeps) {}

  killSwitchOn(): boolean {
    const { config } = this.deps;
    if (config.killSwitchEnv) return true;
    if (config.killSwitchFile) {
      const check = this.deps.killFileExists ?? existsSync;
      if (check(config.killSwitchFile)) return true;
    }
    return false;
  }

  private async withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const sleep = this.deps.sleep ?? sleepDefault;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.deps.config.maxRetries; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt === this.deps.config.maxRetries) break;
        const backoff = Math.min(30_000, 1000 * 2 ** attempt);
        log("warn", "keeper.retry", { job: label, attempt: attempt + 1, backoffMs: backoff });
        await sleep(backoff);
        if (this.killSwitchOn()) throw new Error("Kill switch on. Stopping retries.");
      }
    }
    throw lastError;
  }

  private async runIdempotent(
    key: string,
    send: () => Promise<string>,
  ): Promise<JobOutcome> {
    const existing = await this.deps.store.get(key);
    // A fresh claim means another pass may be sending: skip. A claim older
    // than ten minutes with no done record means the keeper died around
    // the send. On chain state was rechecked by the caller before this
    // key was built, so a stale claim is retryable instead of blocking
    // the job forever.
    const staleClaim =
      existing?.status === "claimed" && Date.now() - existing.updatedAt > 10 * 60 * 1000;
    if (existing && existing.status !== "failed" && !staleClaim) {
      log("info", "keeper.skip.idempotent", { job: key, priorStatus: existing.status });
      return { key, status: "skipped", reason: `already ${existing.status}`, txHash: existing.txHash ?? undefined };
    }
    await this.deps.store.put({ key, status: "claimed", txHash: null, updatedAt: Date.now() });
    try {
      const txHash = await this.withRetry(key, send);
      await this.deps.store.put({ key, status: "done", txHash, updatedAt: Date.now() });
      log("info", "keeper.done", { job: key, txHash });
      return { key, status: "done", reason: "sent", txHash };
    } catch (error) {
      await this.deps.store.put({ key, status: "failed", txHash: null, updatedAt: Date.now() });
      const reason = error instanceof Error ? error.message : "unknown error";
      log("error", "keeper.failed", { job: key, reason });
      return { key, status: "failed", reason };
    }
  }

  async runSchedules(): Promise<JobOutcome[]> {
    const outcomes: JobOutcome[] = [];
    const now = await this.deps.chain.nowSeconds();
    for (const scheduleId of this.deps.config.scheduleIds) {
      if (this.killSwitchOn()) {
        outcomes.push({ key: `schedule:${scheduleId}`, status: "skipped", reason: "kill switch on" });
        continue;
      }
      const info = await this.deps.chain.scheduleInfo(scheduleId);
      const key = `schedule:${scheduleId}:${info.nextDue.toString()}`;
      if (!info.exists || info.cancelled || info.executionsLeft === 0) {
        outcomes.push({ key, status: "skipped", reason: "schedule not active" });
        continue;
      }
      if (BigInt(now) < info.nextDue) {
        outcomes.push({ key, status: "waiting", reason: "not due yet" });
        continue;
      }
      // Execute strictly before operator expiry. At or after expiry, stop.
      // The boundary second itself is treated as expired here even though
      // current OpenZeppelin source may still allow it (docs/LIMITS.md).
      const expiry = this.deps.config.operatorExpiryBySchedule[scheduleId.toString()];
      if (expiry === undefined) {
        outcomes.push({ key, status: "skipped", reason: "operator expiry not configured for schedule" });
        log("warn", "keeper.schedule.no-expiry", { job: key });
        continue;
      }
      if (now + 30 >= expiry) {
        outcomes.push({ key, status: "skipped", reason: "operator grant expired or within 30 seconds of expiry" });
        log("warn", "keeper.schedule.expired", { job: key });
        continue;
      }
      const router = this.deps.config.contracts.payrollRouter;
      if (router) {
        const operator = await this.deps.chain.isOperator(info.payer, router);
        if (!operator) {
          outcomes.push({ key, status: "skipped", reason: "router is not an operator for payer" });
          continue;
        }
      }
      outcomes.push(
        await this.runIdempotent(key, () => this.deps.chain.executeScheduled(scheduleId)),
      );
    }
    return outcomes;
  }

  async runPeriods(): Promise<JobOutcome[]> {
    const outcomes: JobOutcome[] = [];
    for (const payer of this.deps.config.periodPayers) {
      if (this.killSwitchOn()) {
        outcomes.push({ key: `period:${payer}`, status: "skipped", reason: "kill switch on" });
        continue;
      }
      const current = await this.deps.chain.currentPeriodOf(payer);
      let waitingFinalize = false;
      // Finalise every closed period, not only the latest, so periods
      // closed while the keeper was down are not stranded.
      for (let periodId = 0n; periodId < current; periodId++) {
        if (this.killSwitchOn()) break;
        const info = await this.deps.chain.periodInfo(payer, periodId);
        const key = `period-finalize:${payer}:${periodId}`;
        if (!info.closed || info.finalized) continue;
        const handle = await this.deps.chain.periodTotalHandle(payer, periodId);
        const decryption = await this.deps.chain.publicDecrypt([handle]);
        if (!decryption) {
          outcomes.push({ key, status: "waiting", reason: "public decryption not ready" });
          waitingFinalize = true;
        } else {
          outcomes.push(
            await this.runIdempotent(key, () =>
              this.deps.chain.finalizePeriod(payer, periodId, decryption),
            ),
          );
        }
      }
      // Closing is a one-shot operator action per state file: the due
      // flag left on must not close a fresh empty period every pass.
      // Clear the period-close-once record to close another period.
      if (this.deps.config.closePeriodsDue && !waitingFinalize && !this.killSwitchOn()) {
        outcomes.push(
          await this.runIdempotent(`period-close-once:${payer}`, () =>
            this.deps.chain.closePeriod(payer),
          ),
        );
      } else if (current === 0n && !this.deps.config.closePeriodsDue) {
        outcomes.push({ key: `period:${payer}`, status: "waiting", reason: "no closed period and close not due" });
      }
    }
    return outcomes;
  }

  async runEpochs(): Promise<JobOutcome[]> {
    const outcomes: JobOutcome[] = [];
    const epochIds = [...this.deps.config.epochIds];
    if (this.deps.config.closeEpochDue && !this.killSwitchOn()) {
      const epochKey = `epoch-close:${this.deps.config.epochIds.join("-") || "current"}`;
      const closeOutcome = await this.runIdempotent(epochKey, () => this.deps.chain.closeEpoch());
      outcomes.push(closeOutcome);
      // Finalise the epoch just closed in the same pass when possible.
      if (closeOutcome.status === "done" || closeOutcome.status === "skipped") {
        const current = await this.deps.chain.currentEpoch();
        if (current > 0n && !epochIds.includes(current - 1n)) epochIds.push(current - 1n);
      }
    }
    // Epochs finalize strictly in close order on chain (the fee index
    // increment is the delta since the previous finalized epoch), so
    // sort ascending and stop at the first epoch that cannot finalize
    // in this pass instead of sending a later finalize that reverts.
    epochIds.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const epochId of epochIds) {
      if (this.killSwitchOn()) {
        outcomes.push({ key: `epoch:${epochId}`, status: "skipped", reason: "kill switch on" });
        continue;
      }
      const info = await this.deps.chain.epochInfo(epochId);
      const key = `epoch-finalize:${epochId}`;
      if (!info.closed) {
        outcomes.push({ key, status: "waiting", reason: "epoch not closed yet" });
        continue;
      }
      if (info.finalized) {
        outcomes.push({ key, status: "skipped", reason: "already finalized" });
        continue;
      }
      if (epochId > 0n) {
        const previous = await this.deps.chain.epochInfo(epochId - 1n);
        if (!previous.finalized) {
          outcomes.push({
            key,
            status: "waiting",
            reason: `epoch ${epochId - 1n} is not finalized yet, epochs finalize in order`,
          });
          break;
        }
      }
      const handles = await this.deps.chain.epochHandles(epochId);
      const decryption = await this.deps.chain.publicDecrypt([...handles]);
      if (!decryption) {
        outcomes.push({ key, status: "waiting", reason: "public decryption not ready" });
        break;
      }
      const outcome = await this.runIdempotent(key, () =>
        this.deps.chain.finalizeEpoch(epochId, decryption),
      );
      outcomes.push(outcome);
      // Only a confirmed finalize unblocks the next epoch in this pass.
      if (outcome.status !== "done") break;
    }
    return outcomes;
  }

  async runOnce(): Promise<JobOutcome[]> {
    assertChainAllowed(this.deps.config);
    const liveChainId = await this.deps.chain.chainId();
    if (liveChainId !== this.deps.config.chainId) {
      throw new Error(`Chain mismatch: config ${this.deps.config.chainId}, RPC reports ${liveChainId}. Refusing.`);
    }
    if (this.killSwitchOn()) {
      log("warn", "keeper.kill-switch", {});
      return [{ key: "keeper", status: "skipped", reason: "kill switch on" }];
    }
    const outcomes = [
      ...(await this.runSchedules()),
      ...(await this.runPeriods()),
      ...(await this.runEpochs()),
    ];
    log("info", "keeper.pass", {
      done: outcomes.filter((o) => o.status === "done").length,
      skipped: outcomes.filter((o) => o.status === "skipped").length,
      waiting: outcomes.filter((o) => o.status === "waiting").length,
      failed: outcomes.filter((o) => o.status === "failed").length,
    });
    return outcomes;
  }
}
