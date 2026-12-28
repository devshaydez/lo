"use client";
import { useEffect, useState } from "react";
import type { AppConfig } from "../lib/config";
import { formatCountdown } from "../lib/time";

// Expiry comes from the bound delegation record after deployment. Before
// that there is no expiry to count down, and this panel says so plainly.
export function AccountantPanel({
  config,
  expirySeconds = null,
}: {
  config: AppConfig;
  expirySeconds?: number | null;
}) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30000);
    return () => clearInterval(timer);
  }, []);
  return (
    <article className="card" style={{ marginBottom: 16 }}>
      <h3>Access expiry</h3>
      {expirySeconds ? (
        <p role="status">
          {formatCountdown(expirySeconds, now)}. Export view stays read only
          and ends at expiry. Revocation by the owner ends it sooner.
        </p>
      ) : (
        <p className="state state-unavailable" role="status">
          {config.deployed
            ? "No delegation found for this account yet. Ask the owner to invite you with an expiry date."
            : "Unavailable: no delegation exists because contracts are not deployed yet, so there is no expiry countdown."}
        </p>
      )}
    </article>
  );
}
