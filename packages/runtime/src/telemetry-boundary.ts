import { fromCause } from "./index";
import { Effect, Result } from "effect";
import { observe, type TelemetryConfig, type TraceCarrier } from "./telemetry";
/** Opaque vendor Promise boundary. Run Effect programs directly inside observe, never inside this callback. */
export async function observedCallback<A>(
  name: string,
  config: TelemetryConfig,
  carrier: TraceCarrier | null | undefined,
  callback: () => Promise<A>,
): Promise<A> {
  const result = await Effect.runPromise(
    observe(
      Effect.tryPromise({ try: callback, catch: fromCause }),
      name,
      config,
      carrier,
    ).pipe(Effect.result),
  );
  if (Result.isFailure(result)) throw result.failure;
  return result.success;
}
