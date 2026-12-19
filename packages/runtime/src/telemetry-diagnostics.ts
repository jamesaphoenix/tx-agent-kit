export type TelemetrySignal = "traces" | "metrics" | "logs" | "transport";
export type ExportFailure =
  | "unauthorized"
  | "rate_limited"
  | "unavailable"
  | "rejected"
  | "network"
  | "failed";
export function exportDiagnostics(
  warn: (
    message: string,
    details: { signal: TelemetrySignal; reason: ExportFailure },
  ) => void = console.warn,
  now: () => number = Date.now,
) {
  const lastWarning = new Map<TelemetrySignal, number>();
  return (signal: TelemetrySignal, reason: ExportFailure) => {
    const timestamp = now();
    const previous = lastWarning.get(signal);
    if (previous !== undefined && timestamp - previous < 60000) return;
    lastWarning.set(signal, timestamp);
    // Stay on the platform console: reporting an exporter failure through OTLP recurses.
    warn("Telemetry export failed", { signal, reason });
  };
}
export const reportTelemetryExport = exportDiagnostics();
