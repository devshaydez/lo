import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import Page from "../app/page";
import InvitePage from "../app/invite/page";
import Layout, { metadata, viewport } from "../app/layout";
import { A, R } from "../lib/data";

// The supplied frontend is a hash SPA: one page renders LoApp, role
// screens live at #payer, #contractor and so on, and /invite is a thin
// route that preserves the magic-link token and renders the same app.
describe("supplied frontend routes", () => {
  it("home renders the supplied app shell, no wallet UI", () => {
    const html = renderToString(<Page />);
    expect(html).toContain('id="v"');
    expect(html.toLowerCase()).not.toContain("connect wallet");
  });

  it("invite route renders nothing until mount, then the supplied app", () => {
    // Server render is empty by design: the client effect preserves the
    // ?token= query, sets #invite, then mounts LoApp.
    expect(renderToString(<InvitePage />)).toBe("");
  });

  it("layout carries the supplied metadata, viewport and fonts", () => {
    expect(metadata.title).toBe("Lo: private payroll and credit");
    expect(viewport.viewportFit).toBe("cover");
    const html = renderToString(
      <Layout>
        <div>child</div>
      </Layout>,
    );
    expect(html).toContain("Michroma");
    expect(html).toContain("Poppins");
    expect(html).toContain("child");
  });

  it("every role screen and action group from the supplied data exists", () => {
    expect(Object.keys(R).sort()).toEqual(
      [
        "accountant",
        "contractor",
        "demo",
        "home",
        "invite",
        "issuer",
        "lender",
        "payer",
        "verifier",
        "verify",
      ].sort(),
    );
    expect(Object.keys(A).sort()).toEqual(
      ["contractor", "issuer", "lender", "payer"].sort(),
    );
  });
});
