import type { Metadata, Viewport } from 'next';
import './globals.css';
import { getAppConfig } from '../lib/deployments';
import { PrivyShell } from '../components/PrivyShell';

export const metadata: Metadata = { title: 'Lo: private payroll and credit' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function Layout({ children }: { children: React.ReactNode }) {
  const config = getAppConfig();
  return (
    <html lang="en">
      <head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Michroma&family=Poppins:wght@300;400;500;600&display=swap" /></head>
      <body>
        {config.privyAppId ? (
          <PrivyShell appId={config.privyAppId}>{children}</PrivyShell>
        ) : (
          children
        )}
      </body>
    </html>
  );
}
