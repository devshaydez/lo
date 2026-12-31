import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import HomePage from "../app/page";
import PayerPage from "../app/payer/page";
import ContractorPage from "../app/contractor/page";
import IssuerPage from "../app/issuer/page";
import LenderPage from "../app/lender/page";
import AccountantPage from "../app/accountant/page";
import VerifierPage from "../app/verifier/page";
import VerifyPage from "../app/verify/page";
import DemoPage from "../app/demo/page";

// Smoke: with no env set, role routes render an honest unavailable state
// and no fake balance or connect wallet UI. Verify renders the recorded
// deployment from deployments.json.
const routes: Array<[string, () => React.ReactElement]> = [
  ["home", HomePage],
  ["payer", PayerPage],
  ["contractor", ContractorPage],
  ["issuer", IssuerPage],
  ["lender", LenderPage],
  ["accountant", AccountantPage],
  ["verifier", VerifierPage],
  ["verify", VerifyPage],
  ["demo", DemoPage],
];

describe("routes render unavailable without env", () => {
  for (const [name, Page] of routes) {
    it(`${name} renders unavailable state, no fake numbers`, () => {
      const html = renderToString(<Page />);
      expect(html.toLowerCase()).toMatch(/unavailable|not deployed|not configured|walkthrough|public verify/);
      expect(html.toLowerCase()).not.toContain("connect wallet");
      expect(html).not.toContain("—");
    });
  }
  it("demo is labeled walkthrough and fakes nothing", () => {
    const html = renderToString(<DemoPage />);
    expect(html).toContain("Walkthrough mode");
    expect(html).toContain("does not fake balances");
  });
  it("verify shows deployed Lo contracts and recorded transactions", () => {
    const html = renderToString(<VerifyPage />);
    expect(html.toLowerCase()).toContain("payrollrouter");
    expect(html).toContain("0x3040aca844e64c7ea77d55a28e0a8988983e05ab");
    expect(html).toContain("npm run verify");
    expect(html).not.toContain("No Lo contracts deployed yet");
  });
});
