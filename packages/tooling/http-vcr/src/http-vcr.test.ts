import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createHttpVcr } from "./http-vcr";
it("redacts credentials in URLs, headers and JSON while retaining model usage and strict replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-vcr-")),
    path = join(root, "provider.json");
  let calls = 0;
  const request = () =>
    new Request(
      "https://provider.test/model?api_key=url-secret&X-Amz-Signature=signed-secret",
      {
        method: "POST",
        headers: {
          authorization: "Bearer auth-secret",
          "content-type": "application/json",
          cookie: "session=cookie-secret",
        },
        body: JSON.stringify({ prompt: "hello", apiKey: "body-secret" }),
      },
    );
  try {
    const recorder = await createHttpVcr({
      path,
      mode: "record",
      origins: ["https://provider.test"],
      fetch: async () => {
        calls++;
        return Response.json(
          {
            access_token: "response-secret",
            echo: "auth-secret",
            usage: {
              prompt_tokens: 12,
              completion_tokens: 8,
              total_tokens: 20,
            },
          },
          {
            status: 202,
            headers: {
              "set-cookie": "session=response-cookie",
              "retry-after": "3",
            },
          },
        );
      },
    });
    const original = await recorder.fetch(request());
    expect(
      ((await original.json()) as { access_token: string }).access_token,
    ).toBe("response-secret");
    await recorder.save();
    const text = await readFile(path, "utf8");
    for (const secret of [
      "url-secret",
      "signed-secret",
      "auth-secret",
      "body-secret",
      "cookie-secret",
      "response-secret",
      "response-cookie",
    ])
      expect(text).not.toContain(secret);
    const replay = await createHttpVcr({
      path,
      mode: "replay",
      origins: ["https://provider.test"],
      fetch: async () => {
        throw new Error("Network must not run");
      },
    });
    const response = await replay.fetch(request());
    expect(response.status).toBe(202);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(
      (
        (await response.json()) as {
          usage: {
            prompt_tokens: number;
            completion_tokens: number;
            total_tokens: number;
          };
        }
      ).usage,
    ).toEqual({ prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 });
    replay.assertComplete();
    await expect(replay.fetch(request())).rejects.toThrow("Unmatched");
    expect(calls).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("fails closed on unmatched requests, unconsumed interactions and unapproved origins", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-vcr-")),
    path = join(root, "provider.json");
  try {
    const recorder = await createHttpVcr({
      path,
      mode: "record",
      origins: ["https://provider.test"],
      fetch: async () => Response.json({ ok: true }),
    });
    await expect(recorder.fetch("https://foreign.test")).rejects.toThrow(
      "origin",
    );
    await recorder.fetch("https://provider.test/a");
    await recorder.save();
    const replay = await createHttpVcr({
      path,
      mode: "replay",
      origins: ["https://provider.test"],
    });
    expect(() => replay.assertComplete()).toThrow("Unconsumed");
    await expect(replay.fetch("https://provider.test/b")).rejects.toThrow(
      "Unmatched",
    );
    expect((await replay.fetch("https://provider.test/a")).ok).toBe(true);
    replay.assertComplete();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("matches idempotency headers and refuses incomplete failed recordings", async () => {
  const root = await mkdtemp(join(tmpdir(), "edge-vcr-")),
    path = join(root, "provider.json");
  try {
    const record = await createHttpVcr({
      path,
      mode: "record",
      origins: ["https://provider.test"],
      fetch: async () => Response.json({ ok: true }),
    });
    await record.fetch("https://provider.test/a", {
      headers: { "idempotency-key": "first" },
    });
    await record.save();
    const replay = await createHttpVcr({
      path,
      mode: "replay",
      origins: ["https://provider.test"],
    });
    await expect(
      replay.fetch("https://provider.test/a", {
        headers: { "idempotency-key": "different" },
      }),
    ).rejects.toThrow("Unmatched");
    await replay.fetch("https://provider.test/a", {
      headers: { "idempotency-key": "first" },
    });
    replay.assertComplete();
    let calls = 0;
    const failed = await createHttpVcr({
      path,
      mode: "record",
      origins: ["https://provider.test"],
      fetch: async () => {
        if (calls++ === 0) throw new Error("Provider unreachable");
        return Response.json({ ok: true });
      },
    });
    await expect(failed.fetch("https://provider.test/a")).rejects.toThrow(
      "unreachable",
    );
    await failed.fetch("https://provider.test/b");
    await expect(failed.save()).rejects.toThrow("incomplete");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects oversized bodies before calling the provider", async () => {
  const cassette = await createHttpVcr({
    path: "unused",
    mode: "record",
    origins: ["https://provider.test"],
    maxBodyBytes: 8,
    fetch: async () => {
      throw new Error("Network must not run");
    },
  });
  await expect(
    cassette.fetch("https://provider.test", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "too much provider input",
    }),
  ).rejects.toThrow("limit");
});
it("cancels both response branches when a recording exceeds its size limit", async () => {
  const cassette = await createHttpVcr({
    path: "unused",
    mode: "record",
    origins: ["https://provider.test"],
    maxBodyBytes: 8,
    fetch: async () =>
      new Response("too much provider output", {
        headers: { "content-type": "text/plain" },
      }),
  });
  await expect(cassette.fetch("https://provider.test")).rejects.toThrow(
    "limit",
  );
  await expect(cassette.save()).rejects.toThrow("incomplete");
});
