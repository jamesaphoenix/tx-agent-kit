import type { DatabaseEnv } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  NativeDatabasePools,
  directUrl,
  makeNativeDatabasePoolsLayer,
  type NativeDatabaseUrls,
} from "./data";

describe("NativeDatabasePools", () => {
  it("reuses process-scoped pools by URL/schema key and releases them on scope close", async () => {
    const disposed: string[] = [];
    const open = vi.fn((urls: NativeDatabaseUrls) => {
      const env = {
        CONTROL_DB: {} as DatabaseEnv["CONTROL_DB"],
        SHARD_0: {} as DatabaseEnv["SHARD_0"],
        SHARD_1: {} as DatabaseEnv["SHARD_1"],
      };
      return {
        env,
        dispose: async () => {
          disposed.push(urls.CONTROL_DB);
        },
      };
    });

    const urlsA: NativeDatabaseUrls = {
      CONTROL_DB: "postgres://localhost:5432/app?options=-csearch_path=wt_a",
      SHARD_0: "postgres://localhost:5432/app?options=-csearch_path=wt_a",
      SHARD_1: "postgres://localhost:5432/app?options=-csearch_path=wt_a",
    };
    const urlsB: NativeDatabaseUrls = {
      CONTROL_DB: "postgres://localhost:5432/app?options=-csearch_path=wt_b",
      SHARD_0: "postgres://localhost:5432/app?options=-csearch_path=wt_b",
      SHARD_1: "postgres://localhost:5432/app?options=-csearch_path=wt_b",
    };

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const pools = yield* NativeDatabasePools;
        const first = pools.get(urlsA);
        const second = pools.get(urlsA);
        const third = pools.get(urlsB);
        expect(first).toBe(second);
        expect(first).not.toBe(third);
        expect(pools.size()).toBe(2);
        expect(disposed).toEqual([]);
        return open.mock.calls.length;
      }).pipe(Effect.provide(makeNativeDatabasePoolsLayer(open))),
    );

    expect(result).toBe(2);
    expect(disposed).toEqual([urlsA.CONTROL_DB, urlsB.CONTROL_DB]);
  });

  it("resolves directUrl preferring POSTGRES_*_URL over legacy aliases and rejects single DATABASE_URL fallback", () => {
    expect(
      directUrl("CONTROL_DB", {
        POSTGRES_CONTROL_DB_URL: "postgres://localhost/control_preferred",
        CONTROL_DATABASE_URL: "postgres://localhost/control_legacy",
      }),
    ).toBe("postgres://localhost/control_preferred");

    expect(
      directUrl("SHARD_0", {
        SHARD_0_DATABASE_URL: "postgres://localhost/shard0_legacy",
      }),
    ).toBe("postgres://localhost/shard0_legacy");

    expect(() =>
      directUrl("CONTROL_DB", {
        DATABASE_URL: "postgres://localhost/collapsed",
      }),
    ).toThrow(/POSTGRES_CONTROL_DB_URL/);
  });
});
