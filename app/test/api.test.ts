import { describe, expect, it } from "vitest";
import { A } from "../lib/data";
import { CONTRACT_ACTIONS } from "../lib/contracts";
import {
  ACTION_MAP,
  expiryDays,
  formatMicro,
  inviteRole,
  microToPlain,
  normalizeBoolText,
  parseInviteToken,
  translateSuppliedAction,
} from "../lib/api";

const NOW = Date.parse("2027-01-02T00:00:00Z");

describe("supplied action mapping", () => {
  it("maps every supplied action to a real contract action", () => {
    const supplied: string[] = [];
    for (const [page, groups] of Object.entries(A)) {
      for (const rows of Object.values(groups)) {
        for (const row of rows) supplied.push(`${page}:${row.split("|")[0]}`);
      }
    }
    expect(supplied).toHaveLength(43);
    expect(Object.keys(ACTION_MAP).sort()).toEqual([...supplied].sort());
    const ids = new Set(CONTRACT_ACTIONS.map((a) => a.id));
    for (const id of Object.values(ACTION_MAP)) expect(ids.has(id)).toBe(true);
  });

  it("translates plain and encrypted field names", () => {
    expect(
      translateSuppliedAction("payer:Pay one contractor", {
        "Contractor email": "a@example.com",
        Amount: "25",
      }, NOW),
    ).toEqual({
      id: "pay-one",
      fields: { "contractor email": "a@example.com", "enc:amount": "25" },
      derive: undefined,
    });
    expect(
      translateSuppliedAction("contractor:Issue invoice", {
        "Payer email": "p@example.com",
        "Face value": "100",
        "Due date": "2027-02-01",
      }, NOW).fields,
    ).toEqual({
      "payer email": "p@example.com",
      "enc:face value": "100",
      "due date": "2027-02-01",
    });
  });

  it("derives operator days by ceiling from the expiry date", () => {
    expect(expiryDays("2027-01-03", NOW)).toBe("1");
    expect(expiryDays("2027-01-02T12:00:00Z", NOW)).toBe("1");
    expect(expiryDays("2027-02-01", NOW)).toBe("30");
    expect(() => expiryDays("2027-01-01", NOW)).toThrow(/future/);
    expect(
      translateSuppliedAction("lender:Allow pool deposits", {
        "Expiry date": "2027-02-01",
      }, NOW),
    ).toEqual({
      id: "operator-pool",
      fields: { "operator expiry days": "30" },
      derive: undefined,
    });
  });

  it("fills schedule and policy gaps with the documented derivations", () => {
    const schedule = translateSuppliedAction("payer:Schedule a payment", {
      "Contractor email": "a@example.com",
      Amount: "10",
      "First date": "2027-02-01",
    }, NOW);
    expect(schedule.fields["interval seconds"]).toBe(String(30 * 86400));
    expect(schedule.fields["executions"]).toBe("12");
    expect(schedule.fields["first due date"]).toBe("2027-02-01");

    const policy = translateSuppliedAction("payer:Policy editor", {
      "Per-payment cap": "50",
      "Window cap": "500",
      "Reserve floor": "100",
      "Credential required": "yes",
    }, NOW);
    expect(policy.derive).toBe("snapshot");
    expect(policy.fields["enc:per payment cap"]).toBe("50");
    expect(policy.fields["enc:require credential (true or false)"]).toBe("true");
    expect(policy.fields["window length seconds"]).toBe(String(30 * 86400));
    expect(policy.fields["enc:required tier"]).toBe("0");
    expect(policy.fields["enc:treasury snapshot"]).toBeUndefined();
  });

  it("marks chain-derived fields instead of inventing them", () => {
    expect(
      translateSuppliedAction("payer:Pay an invoice", { "Invoice ID": "3" }, NOW),
    ).toMatchObject({ id: "pay-invoice", derive: "invoiceAmount" });
    expect(
      translateSuppliedAction("payer:Delegate access", {
        "Accountant email": "c@example.com",
        "Expiry date": "2027-03-01",
      }, NOW),
    ).toMatchObject({ id: "auditor-delegate", derive: "auditorAccess" });
    expect(
      translateSuppliedAction("contractor:Create income proof", {
        "Verifier email": "v@example.com",
        Threshold: "1000",
        Label: "rent",
        "Expiry date": "2027-03-01",
      }, NOW),
    ).toMatchObject({ id: "income-proof", derive: "incomePayer" });
    expect(
      translateSuppliedAction("payer:Refresh snapshot", {}, NOW),
    ).toMatchObject({ id: "treasury-snapshot", derive: "snapshot" });
  });

  it("maps agent caps and credential booleans", () => {
    const agent = translateSuppliedAction("payer:Register agent", {
      "Agent email": "g@example.com",
      "Per-payment cap": "5",
      "Window cap": "50",
    }, NOW);
    expect(agent.fields["enc:per transaction cap"]).toBe("5");
    expect(agent.fields["enc:daily cap"]).toBe("50");
    const credential = translateSuppliedAction("issuer:Approve payer or vendor", {
      "Subject email": "s@example.com",
      Approved: "true",
      Tier: "2",
    }, NOW);
    expect(credential.fields["enc:approved flag (true or false)"]).toBe("true");
    expect(credential.fields["enc:tier"]).toBe("2");
    expect(normalizeBoolText("off", "approved")).toBe("false");
    expect(() => normalizeBoolText("maybe", "approved")).toThrow(/true or false/);
  });

  it("passes CSV text through and rejects unknown actions", () => {
    const batch = translateSuppliedAction("payer:Pay batch", {
      "CSV file": "a@example.com,10",
    }, NOW);
    expect(batch).toMatchObject({ id: "pay-batch", fields: { csv: "a@example.com,10" } });
    expect(() => translateSuppliedAction("payer:Nope", {}, NOW)).toThrow(/Unknown action/);
  });
});

describe("invite helpers", () => {
  it("maps supported roles and rejects payer and agent honestly", () => {
    expect(inviteRole("Contractor")).toBe("contractor");
    expect(inviteRole("Accountant")).toBe("accountant");
    expect(inviteRole("Verifier")).toBe("verifier");
    expect(() => inviteRole("Payer")).toThrow(/not supported/);
    expect(() => inviteRole("Agent")).toThrow(/not supported/);
  });

  it("reads the token from the magic link query or hash", () => {
    expect(parseInviteToken("?token=abc", "#invite")).toBe("abc");
    expect(parseInviteToken("", "#invite?token=xyz")).toBe("xyz");
    expect(parseInviteToken("", "#invite")).toBeNull();
  });
});

describe("money formatting", () => {
  it("formats micro units with commas and trimmed decimals", () => {
    expect(formatMicro(0n)).toBe("0");
    expect(formatMicro(1000000n)).toBe("1");
    expect(formatMicro(1234567890n)).toBe("1,234.56789");
    expect(microToPlain(1234567890n)).toBe("1234.56789");
  });
});
