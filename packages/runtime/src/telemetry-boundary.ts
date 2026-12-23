import { Effect } from "effect";
import { fromCause } from "./errors";
import { observe, type TelemetryConfig, type TraceCarrier } from "./telemetry";

/**
 * Measures a vendor's callback, whose caller gets exactly what it returns or throws. Run Effect
 * programs directly inside observe, never inside this callback.
 */
export async function observedCallback<A>(
  name: string,
  config: TelemetryConfig,
  carrier: TraceCarrier | null | undefined,
  callback: () => Promise<A>,
): Promise<A> {
  const work = callback();
  await Effect.runPromiseExit(
    observe(
      Effect.tryPromise({ try: () => work, catch: fromCause }),
      name,
      config,
      carrier,
    ),
  );
  return work;
}
