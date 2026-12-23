import { Connection } from "@temporalio/client";
import { run } from "@tx-agent-kit/runtime";
import { env } from "@tx-agent-kit/runtime/testing";
import { Deferred, Effect } from "effect";
import { expect, it, vi } from "vitest";
import type { Dispatch } from "./dispatch";
import { runTemporal } from "./temporal";

it("says why Temporal cannot be used, also when the connection does not close either", async () => {
  const print = vi.spyOn(console, "warn").mockReturnValue(undefined);
  const address = "127.0.0.1:1";
  const connection = Connection.lazy({ address });
  vi.spyOn(connection.workflowService, "describeNamespace").mockRejectedValue(
    new Error("Namespace test is not found"),
  );
  vi.spyOn(connection, "close").mockRejectedValue(new Error("The channel is busy"));
  vi.spyOn(Connection, "connect").mockResolvedValue(connection);
  await run(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<Dispatch>();
      return yield* runTemporal(env, { connection: { address }, namespace: "test", prefix: "test" }, ready);
    }).pipe(Effect.timeoutOption("500 millis")),
  );
  expect(print.mock.calls).toEqual([
    [expect.stringMatching(/A connection to Temporal did not close.*The channel is busy/)],
    [expect.stringMatching(/Temporal failed.*Namespace test is not found/)],
  ]);
});
