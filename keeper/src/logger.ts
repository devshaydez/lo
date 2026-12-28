// Structured logs. The keeper never decrypts and never logs amounts or
// secrets. Fields whose names look sensitive are dropped, not masked.
const SENSITIVE = /amount|secret|private|key|token|password|balance/i;

export type LogFields = Record<string, unknown>;

export function sanitize(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [name, value] of Object.entries(fields)) {
    if (SENSITIVE.test(name)) continue;
    out[name] = typeof value === "bigint" ? value.toString() : value;
  }
  return out;
}

export function log(level: "info" | "warn" | "error", event: string, fields: LogFields = {}): void {
  console.log(JSON.stringify({ level, event, at: new Date().toISOString(), ...sanitize(fields) }));
}
