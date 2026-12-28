import type { ReactNode } from "react";
import "./globals.css";
import { getAppConfig } from "../lib/deployments";
import { Shell } from "../components/Shell";
import { PrivyShell } from "../components/PrivyShell";

export const metadata = {
  title: "Lo: private contractor payments and credit",
  description: "Amounts, balances and limits stay encrypted. Sign in with email or Google.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const config = getAppConfig();
  const shell = <Shell config={config}>{children}</Shell>;
  return (
    <html lang="en">
      <body>
        {config.privyAppId ? (
          <PrivyShell appId={config.privyAppId}>{shell}</PrivyShell>
        ) : (
          shell
        )}
      </body>
    </html>
  );
}
