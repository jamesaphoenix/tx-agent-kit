import { localSettings, type Settings } from "@tx-agent-kit/runtime";
import { expect, it } from "vitest";
import { readTemporalConfig, taskQueue, temporalWorkflowId } from "./config";

const staging: Settings = { ...localSettings, ENVIRONMENT: "staging" };
const address = {
  TEMPORAL_ADDRESS: "temporal.internal:7233",
  TEMPORAL_NAMESPACE: "staging",
};

it("reaches the local Temporal with nothing set", () => {
  expect(readTemporalConfig(localSettings, {})).toEqual({
    namespace: "default",
    prefix: "tx-agent-kit-local",
    connection: { address: "127.0.0.1:7233", tls: false },
  });
});

it("gives every worktree and every environment its own queues and workflows", () => {
  const queues = [
    localSettings,
    { ...localSettings, WORKTREE_ID: "a1b2" },
    staging,
  ].map((settings) =>
    taskQueue(readTemporalConfig(settings, address), "rendering"),
  );
  expect(queues).toEqual([
    "tx-agent-kit-local-rendering",
    "tx-agent-kit-a1b2-rendering",
    "tx-agent-kit-staging-rendering",
  ]);
  const prefix = { prefix: "kit" };
  expect(temporalWorkflowId(prefix, "a:b", "c")).not.toBe(
    temporalWorkflowId(prefix, "a", "b:c"),
  );
});

it("asks a deployed worker where Temporal is, and uses TLS unless told not to", () => {
  expect(() => readTemporalConfig(staging, {})).toThrow("TEMPORAL_ADDRESS");
  expect(() =>
    readTemporalConfig(staging, { ...address, TEMPORAL_NAMESPACE: " " }),
  ).toThrow("TEMPORAL_NAMESPACE");
  expect(readTemporalConfig(staging, address).connection).toEqual({
    address: "temporal.internal:7233",
    tls: {},
  });
  expect(
    readTemporalConfig(staging, { ...address, TEMPORAL_TLS: "false" })
      .connection.tls,
  ).toBe(false);
});

it("names the credential that the chosen way to sign in needs", () => {
  const read = (variables: Record<string, string>) =>
    readTemporalConfig(staging, { ...address, ...variables }).connection;
  expect(() => read({ TEMPORAL_AUTH: "api-key" })).toThrow("TEMPORAL_API_KEY");
  expect(read({ TEMPORAL_AUTH: "api-key", TEMPORAL_API_KEY: "key" })).toEqual({
    address: "temporal.internal:7233",
    tls: {},
    apiKey: "key",
  });
  expect(() =>
    read({ TEMPORAL_AUTH: "mtls", TEMPORAL_CLIENT_CERT: "certificate" }),
  ).toThrow("TEMPORAL_CLIENT_KEY");
  expect(
    read({
      TEMPORAL_AUTH: "mtls",
      TEMPORAL_CLIENT_CERT: "certificate",
      TEMPORAL_CLIENT_KEY: "private",
      TEMPORAL_SERVER_CA: "authority",
    }).tls,
  ).toEqual({
    serverRootCACertificate: Buffer.from("authority"),
    clientCertPair: {
      crt: Buffer.from("certificate"),
      key: Buffer.from("private"),
    },
  });
});

it("rejects a setting it does not know, and never repeats the value", () => {
  for (const [name, value] of [
    ["TEMPORAL_AUTH", "apikey"],
    ["TEMPORAL_TLS", "yes"],
  ] as const) {
    const read = () => readTemporalConfig(staging, { ...address, [name]: value });
    expect(read).toThrow(name);
    expect(read).not.toThrow(value);
  }
});
