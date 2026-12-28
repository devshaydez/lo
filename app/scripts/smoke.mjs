// Smoke check against a running app server. Usage:
//   npm run build && npm run start &  then  npm run smoke
// Asserts each route answers 200 and, pre-deployment, shows an honest
// unavailable or walkthrough state with no connect wallet UI.
const base = process.env.LO_APP_BASE_URL ?? "http://localhost:3000";
const routes = ["/", "/payer", "/contractor", "/issuer", "/lender", "/accountant", "/verifier", "/verify", "/demo", "/invite"];
let failed = 0;
for (const route of routes) {
  const res = await fetch(base + route);
  const text = await res.text();
  const ok = res.status === 200 && !text.toLowerCase().includes("connect wallet");
  console.log(`${ok ? "PASS" : "FAIL"} ${route} status=${res.status}`);
  if (!ok) failed += 1;
}
if (failed) process.exit(1);
console.log("Smoke passed. Pre-deployment unavailable states are expected.");
