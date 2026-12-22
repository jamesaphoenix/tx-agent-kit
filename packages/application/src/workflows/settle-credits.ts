import { Credits } from "@tx-agent-kit/credits";
import { NativeJobs } from "@tx-agent-kit/native-jobs";
import { failure, type DomainError } from "@tx-agent-kit/runtime";
import { Effect, Layer } from "effect";
import { withTenantLayer, type ApplicationContext } from "../platform/context";

const CreditSettlementServices = Layer.mergeAll(Credits.Live, NativeJobs.Live);

const rejectNativeReservation = (id: string) =>
  Effect.gen(function* () {
    const nativeJobs = yield* NativeJobs;
    const isNativeJob = yield* nativeJobs.get(id).pipe(
      Effect.as(true),
      Effect.catchTag("DomainError", (error) =>
        error.code === "not_found" ? Effect.succeed(false) : Effect.fail(error),
      ),
    );
    if (isNativeJob) {
      return yield* failure(
        "forbidden",
        "Native job credit reservations are managed by the system",
      );
    }
  });

/** Commit or release a reservation by hand, unless a native job owns it. */
export const settleReservation = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string; readonly id: string },
  settle: (credits: typeof Credits.Service) => Effect.Effect<A, DomainError>,
) =>
  withTenantLayer(c.env, i.tenantId, CreditSettlementServices, () =>
    Effect.gen(function* () {
      yield* rejectNativeReservation(i.id);
      return yield* settle(yield* Credits);
    }),
  );
