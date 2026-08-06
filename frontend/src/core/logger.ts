const DEBUG_ENABLED = process.env.NEXT_PUBLIC_DEBUG_LOGGING === "true";

export type SafeLogFields = Record<
  string,
  string | number | boolean | null | undefined
>;

export function developmentLog(event: string, fields: SafeLogFields = {}): void {
  if (!DEBUG_ENABLED || process.env.NODE_ENV === "production") return;
  console.debug(JSON.stringify({ event, ...fields }));
}

export function developmentWarn(event: string, fields: SafeLogFields = {}): void {
  if (!DEBUG_ENABLED || process.env.NODE_ENV === "production") return;
  console.warn(JSON.stringify({ event, ...fields }));
}
