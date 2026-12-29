import { describe, expect, it } from "vitest";
import { buildConfig, explorerTxUrl, parseBoolFlag } from "../lib/config";
import { chunkBatch, parsePayrollCsv } from "../lib/contracts";
import { formatCountdown } from "../lib/time";

describe("config parsing", () => {
  it("no env and empty deployments means unavailable, sponsor off", () => {
    const config = buildConfig({}, { loContracts: {}, zamaInfrastructure: {} });
    expect(config.signInConfigured).toBe(false);
    expect(config.deployed).toBe(false);
    expect(config.sponsorGas).toBe(false);
    expect(config.unavailableReason).toContain("sign-in not configured yet");
    expect(config.unavailableReason).toContain("not deployed");
  });
  it("sponsor flag is opt in only", () => {
    expect(parseBoolFlag(undefined)).toBe(false);
    expect(parseBoolFlag("0")).toBe(false);
    expect(parseBoolFlag("true")).toBe(true);
    expect(parseBoolFlag("1")).toBe(true);
  });
  it("invalid contract addresses are dropped, not shown", () => {
    const config = buildConfig(
      { NEXT_PUBLIC_PRIVY_APP_ID: "app-id" },
      { loContracts: { payrollRouter: "not-an-address" } },
    );
    expect(config.deployed).toBe(false);
    expect(config.contracts).toEqual({});
  });
  it("auditor bytecode comes from deployments, env overrides it", () => {
    const recorded = buildConfig({}, { auditorAccessBytecode: "0x6000" });
    expect(recorded.auditorAccessBytecode).toBe("0x6000");
    const overridden = buildConfig(
      { NEXT_PUBLIC_LO_AUDITOR_ACCESS_BYTECODE: "0x6001" },
      { auditorAccessBytecode: "0x6000" },
    );
    expect(overridden.auditorAccessBytecode).toBe("0x6001");
    expect(buildConfig({}, {}).auditorAccessBytecode).toBeNull();
  });
  it("explorer links only for real hashes", () => {
    expect(explorerTxUrl(null)).toBeNull();
    expect(explorerTxUrl("0x123")).toBeNull();
    expect(explorerTxUrl("0x" + "a".repeat(64))).toContain("testnet.bscscan.com/tx/");
  });
});

describe("payroll CSV", () => {
  it("parses rows and chunks at MAX_BATCH 2", () => {
    const rows = parsePayrollCsv("email,amount\na@example.com,10\nb@example.com,2.5\nc@example.com,1\nd@example.com,1");
    expect(rows).toHaveLength(4);
    expect(chunkBatch(rows).map((b) => b.length)).toEqual([2, 2]);
  });
  it("rejects bad rows", () => {
    expect(() => parsePayrollCsv("nope,10")).toThrow();
    expect(() => parsePayrollCsv("a@example.com,ten")).toThrow();
  });
});

describe("countdown", () => {
  it("formats expiry honestly", () => {
    expect(formatCountdown(1000, 1000)).toBe("Access expired");
    expect(formatCountdown(1000 + 2 * 86400 + 3600, 1000)).toContain("2 days");
  });
});
