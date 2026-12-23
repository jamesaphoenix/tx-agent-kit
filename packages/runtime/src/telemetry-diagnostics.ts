// What happens when telemetry itself cannot be sent: the output says so, because nothing else can.
import { Effect } from "effect";
import { printLog } from "./logger";

/** Lets the same thing through once a minute, for as long as the process lives. */
export const onceAMinute = () => {
  const passed = new Map<string, number>();
  return (thing: string): boolean => {
    const now = Date.now();
    const before = passed.get(thing);
    if (before !== undefined && now - before < 60_000) return false;
    // So that it does not grow for ever.
    if (passed.size >= 1000) passed.clear();
    passed.set(thing, now);
    return true;
  };
};

const isDue = onceAMinute();

/** Prints why telemetry got lost. An outage would print it again and again, so once a minute is enough. */
export const reportTelemetryExport = (
  signal: "traces" | "metrics" | "logs" | "alerts" | "all",
  reason: string,
): void => {
  if (isDue(signal))
    printLog(
      Effect.logWarning("Telemetry could not be sent").pipe(
        Effect.annotateLogs({ signal, reason }),
      ),
    );
};
