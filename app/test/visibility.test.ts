import { describe, expect, it } from "vitest";
import { AUDIENCES, VISIBILITY, allActions, visibilityFor } from "../lib/visibility";
import { CONTRACT_ACTIONS } from "../lib/contracts";

describe("visibility matrix", () => {
  it("covers every audience for every action", () => {
    for (const action of allActions()) {
      const row = visibilityFor(action);
      for (const audience of AUDIENCES) {
        expect(row.cells[audience].text.length).toBeGreaterThanOrEqual(10);
        expect(["sees", "cannot-see", "public-by-design"]).toContain(row.cells[audience].level);
      }
      expect(row.you.length).toBeGreaterThanOrEqual(10);
    }
  });
  it("every contract action has a visibility row", () => {
    for (const action of CONTRACT_ACTIONS) {
      expect(VISIBILITY[action.action]).toBeDefined();
    }
  });
  it("public never sees amounts in payment rows", () => {
    for (const id of ["pay-one", "pay-batch", "take-advance"] as const) {
      const cell = visibilityFor(id).cells.public;
      expect(cell.level).toBe("public-by-design");
      expect(cell.text.toLowerCase()).toContain("not the amount");
    }
  });
  it("lender cannot see borrower or amount", () => {
    const cell = visibilityFor("take-advance").cells.lender;
    expect(cell.level).toBe("cannot-see");
  });
  it("no em dashes in matrix copy", () => {
    expect(JSON.stringify(VISIBILITY)).not.toContain("—");
  });
});
