export function formatCountdown(expirySeconds: number, nowSeconds: number): string {
  const diff = expirySeconds - nowSeconds;
  if (diff <= 0) return "Access expired";
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const minutes = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days} days, ${hours} hours left`;
  if (hours > 0) return `${hours} hours, ${minutes} minutes left`;
  return `${minutes} minutes left`;
}
