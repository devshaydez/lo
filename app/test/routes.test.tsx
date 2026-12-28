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

// Smoke: with no env set and empty deployments, every route renders an
// honest unavailable state and no fake balance or connect wallet UI.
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
      expect(html.toLowerCase()).toMatch(/unavailable|not deployed|not configured|walkthrough/);
      expect(html.toLowerCase()).not.toContain("connect wallet");
      expect(html).not.toContain("—");
    });
  }
  it("demo is labeled walkthrough and fakes nothing", () => {
    const html = renderToString(<DemoPage />);
    expect(html).toContain("Walkthrough mode");
    expect(html).toContain("does not fake balances");
  });
  it("verify shows no Lo contracts and no recorded transactions", () => {
    const html = renderToString(<VerifyPage />);
    expect(html).toContain("No Lo contracts deployed yet");
    expect(html).toContain("No transactions recorded");
    expect(html).toContain("npm run verify");
  });
});
