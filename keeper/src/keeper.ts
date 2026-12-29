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
  // PayrollRouter.nextScheduleId: schedules are ids 0 up to this count.
  scheduleCount(): Promise<bigint>;
  scheduleInfo(scheduleId: bigint): Promise<ScheduleInfo>;
  isOperator(holder: string, spender: string): Promise<boolean>;
  executeScheduled(scheduleId: bigint): Promise<string>;
  currentPeriodOf(payer: string): Promise<bigint>;
  // On-chain period open time, 0 when nothing recorded yet.
  periodOpenedAt(payer: string, periodId: bigint): Promise<bigint>;
  keeperCloseAllowed(payer: string): Promise<boolean>;
  // Payers who opted in to keeper close, from KeeperCloseAllowedSet
  // events, latest setting per payer. Configured payers are merged in
  // by the keeper, so a payer who opts in in the app is served with no
  // environment edit.
  discoverPeriodPayers(): Promise<string[]>;
  periodInfo(payer: string, periodId: bigint): Promise<{ closed: boolean; finalized: boolean }>;
  periodTotalHandle(payer: string, periodId: bigint): Promise<string>;
  closePeriod(payer: string): Promise<string>;
  finalizePeriod(payer: string, periodId: bigint, d: PublicDecryption): Promise<string>;
  currentEpoch(): Promise<bigint>;
  // On-chain epoch open time, 0 for epoch 0 (opened at deployment).
  epochOpenedAt(epochId: bigint): Promise<bigint>;
  epochInfo(epochId: bigint): Promise<{ closed: boolean; finalized: boolean }>;
  // Outstanding, deposited, liquidity, accruedFees, in that order.
  epochHandles(epochId: bigint): Promise<[string, string, string, string]>;
  closeEpoch(): Promise<string>;
  finalizeEpoch(epochId: bigint, d: PublicDecryption): Promise<string>;
  // Returns null when public decryption is not ready yet. The job key
  // is logged once per call, which is once per job per pass, so a
  // permanently stuck finalize names itself instead of waiting silently.
  publicDecrypt(handles: string[], job: string): Promise<PublicDecryption | null>;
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

  // Explicit ids in config win. With none configured the keeper serves
  // every schedule the router has created, so a schedule made in the app
  // runs with no environment edit.
  private async scheduleIdsToServe(): Promise<bigint[]> {
    if (this.deps.config.scheduleIds.length > 0) return this.deps.config.scheduleIds;
    const count = await this.deps.chain.scheduleCount();
    const ids: bigint[] = [];
    for (let id = 0n; id < count; id++) ids.push(id);
    return ids;
  }

  async runSchedules(): Promise<JobOutcome[]> {
    const outcomes: JobOutcome[] = [];
    const now = await this.deps.chain.nowSeconds();
    for (const scheduleId of await this.scheduleIdsToServe()) {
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
      // A configured expiry adds a 30 second safety margin. Without one the
      // token's own isOperator check below is the authority, because it
      // already accounts for the grant's expiry.
      const expiry = this.deps.config.operatorExpiryBySchedule[scheduleId.toString()];
      if (expiry !== undefined && now + 30 >= expiry) {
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
    const now = await this.deps.chain.nowSeconds();
    // Configured payers plus every payer who opted in on chain.
    const seen = new Set<string>();
    const payers: string[] = [];
    for (const payer of [
      ...this.deps.config.periodPayers,
      ...(await this.deps.chain.discoverPeriodPayers()),
    ]) {
      const key = payer.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      payers.push(payer);
    }
    for (const payer of payers) {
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
        const decryption = await this.deps.chain.publicDecrypt([handle], key);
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
      // Close is decided from chain state, not the state file: the
      // payer must have opted in, and the current period must be at
      // least periodSeconds old by its on-chain openedAt. The job key
      // carries the period id, so each period closes once and a wiped
      // state file cannot close a fresh empty period: its openedAt is
      // the previous close, seconds ago. A period with nothing
      // recorded reads openedAt 0 and never closes from the keeper.
      if (this.deps.config.closePeriodsDue && !waitingFinalize && !this.killSwitchOn()) {
        const key = `period-close:${payer}:${current}`;
        if (!(await this.deps.chain.keeperCloseAllowed(payer))) {
          outcomes.push({ key, status: "skipped", reason: "payer has not opted in to keeper close" });
        } else {
          const openedAt = await this.deps.chain.periodOpenedAt(payer, current);
          if (openedAt === 0n || BigInt(now) - openedAt < BigInt(this.deps.config.periodSeconds)) {
            outcomes.push({ key, status: "waiting", reason: "period age below cadence" });
          } else {
            outcomes.push(
              await this.runIdempotent(key, () => this.deps.chain.closePeriod(payer)),
            );
          }
        }
      } else if (current === 0n && !this.deps.config.closePeriodsDue) {
        outcomes.push({ key: `period:${payer}`, status: "waiting", reason: "no closed period and close not due" });
      }
    }
    return outcomes;
  }

  async runEpochs(): Promise<JobOutcome[]> {
    const outcomes: JobOutcome[] = [];
    const chain = this.deps.chain;
    const epochIds = [...this.deps.config.epochIds];
    if (this.deps.config.closeEpochDue && !this.killSwitchOn()) {
      const current = await chain.currentEpoch();
      // One close job per epoch number, so each epoch closes once and
      // the next one can follow. The cadence is decided from chain
      // state: the current epoch openedAt is the previous close time,
      // so a wiped state file cannot close a fresh epoch early. Epoch
      // 0 opened at deployment and reads 0; closing it is the explicit
      // operator action of turning closeEpochDue on.
      const now = await chain.nowSeconds();
      const openedAt = await chain.epochOpenedAt(current);
      if (current > 0n && !(await chain.epochInfo(current - 1n)).finalized) {
        outcomes.push({ key: `epoch-close:${current}`, status: "waiting", reason: `epoch ${current - 1n} is not finalized yet` });
      } else if (openedAt !== 0n && BigInt(now) - openedAt < BigInt(this.deps.config.epochSeconds)) {
        outcomes.push({ key: `epoch-close:${current}`, status: "waiting", reason: "epoch cadence not reached" });
      } else {
        const closed = await this.runIdempotent(`epoch-close:${current}`, () => chain.closeEpoch());
        outcomes.push(closed);
        // With explicit ids, finalize the epoch just closed in this pass.
        if (closed.status === "done" && epochIds.length > 0 && !epochIds.includes(current)) {
          epochIds.push(current);
        }
      }
    }
    // Serve every epoch that is not finalized yet, with no ids to configure.
    if (epochIds.length === 0) {
      const current = await chain.currentEpoch();
      for (let id = 0n; id < current; id++) {
        if (!(await chain.epochInfo(id)).finalized) epochIds.push(id);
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
      const decryption = await this.deps.chain.publicDecrypt([...handles], key);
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
