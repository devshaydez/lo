/** @type {import('next').NextConfig} */
const nextConfig = {
  // Lo contracts are not deployed yet. The app must build and render honest
  // unavailable states with no environment variables set.
  webpack: (config) => {
    config.externals.push("pino-pretty", "lokijs", "encoding");
    // Optional Privy peer for Solana mini apps. Lo is EVM only.
    config.resolve.alias = { ...config.resolve.alias, "@farcaster/mini-app-solana": false };
    return config;
  },
};
export default nextConfig;
