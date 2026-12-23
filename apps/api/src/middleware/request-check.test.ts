import { expect, it } from "vitest";
import { withCheckedRequest } from "./request-check";

const MEGABYTE = 1024 * 1024;
const post = (body: BodyInit | null) =>
  new Request("http://localhost/mcp", { method: "POST", headers: { "x-sent": "yes" }, body });
const sendStream = async (body: ReadableStream<Uint8Array>) => {
  // Node needs duplex for a stream, and the DOM's type of these options does not list it yet.
  const init = { method: "POST", body, duplex: "half" };
  return withCheckedRequest(new Request("http://localhost/mcp", init), async () => {
    throw new Error("This request must not be handled.");
  });
};

it("passes on a request of a megabyte as it was", async () => {
  const body = "a".repeat(MEGABYTE);
  const response = await withCheckedRequest(post(body), async (request) => {
    expect(request).toMatchObject({ method: "POST", url: "http://localhost/mcp" });
    expect(request.headers.get("x-sent")).toBe("yes");
    expect(await request.text()).toBe(body);
    return new Response("handled");
  });
  expect(await response.text()).toBe("handled");
});

it.each([null, ""])("passes on a request with the body %j as one without a body", async (body) => {
  const response = await withCheckedRequest(post(body), async (request) =>
    Response.json(request.body === null),
  );
  expect(await response.json()).toBe(true);
});

it("leaves out the body of a GET, which Cloudflare passes on", async () => {
  const request = new Request("http://localhost/mcp");
  Object.defineProperty(request, "body", { value: new Blob(["ignored"]).stream() });
  const response = await withCheckedRequest(request, async ({ method, body }) =>
    Response.json({ method, body }),
  );
  expect(await response.json()).toEqual({ method: "GET", body: null });
});

it("refuses a larger request, and reads no more of it", async () => {
  const sent = { chunks: 0, cancelled: false };
  const response = await sendStream(
    new ReadableStream({
      pull: (controller) => {
        sent.chunks += 1;
        controller.enqueue(new Uint8Array(MEGABYTE / 4));
      },
      cancel: () => {
        sent.cancelled = true;
      },
    }),
  );
  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({
    _tag: "ValidationError",
    code: "invalid",
    message: "This request is too large.",
  });
  expect(sent.cancelled).toBe(true);
  expect(sent.chunks).toBeLessThan(8);
});

it("refuses a request that breaks off, as a fault of the caller", async () => {
  const lost = new Error("connection lost");
  const broken = new ReadableStream({ pull: (controller) => controller.error(lost) });
  await expect(sendStream(broken)).rejects.toMatchObject({ code: "invalid", cause: lost });
});

const refusal = async (json: string) => {
  const response = await withCheckedRequest(post(json), async () => {
    throw new Error("This request must not be handled.");
  });
  return { status: response.status, body: await response.json() };
};
const refusedWith = (message: string) => ({ status: 400, body: { code: "invalid", message } });

const form = "application/x-www-form-urlencoded";
const json = "application/json";
it.each([
  ["in the address", "/api/organizations/%00/workspaces?after=1", undefined, ""],
  ["in the query", "/api/auth/callback/google?state=a%00b", undefined, ""],
  ["in a form", "/api/auth/oauth2/token", form, "client_id=a%00b"],
  ["in JSON", "/api/organizations/org_1/workspaces", json, '{"name":"a\\u0000b"}'],
  ["after a backslash in JSON", "/mcp", json, '{"name":"a\\\\\\u0000b"}'],
])("refuses a null character %s", async (_, path, type, body) => {
  const request = new Request(`http://localhost${path}`, {
    method: "POST",
    ...(type ? { headers: { "content-type": type }, body } : {}),
  });
  const response = await withCheckedRequest(request, async () => {
    throw new Error("This request must not be handled.");
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    code: "invalid",
    message: "A text cannot contain a null character.",
  });
});

it.each([
  ["the first half", '{"name":"\\ud83d"}'],
  ["the second half", '{"name":"\\uDE00"}'],
  ["both halves in the wrong order", '{"name":"\\ude00\\ud83d"}'],
  ["a half after a whole one, in a name", '{"\\ud83d\\ude00\\ud83d":1}'],
  ["a half after a backslash", '{"name":"\\\\\\ud83d"}'],
  ["a half after the text of the other", '{"name":"\\\\ud83d\\ude00"}'],
])("refuses an emoji that was cut in two: %s", async (_, body) => {
  expect(await refusal(body)).toMatchObject(
    refusedWith("A text contains half of an emoji or another character."),
  );
});

it("refuses JSON that is nested so deeply that reading it would run out of stack", async () => {
  const nested = (levels: number) => `${'[{"a":'.repeat(levels / 2)}1${"}]".repeat(levels / 2)}`;
  expect(await refusal(nested(102))).toMatchObject(refusedWith("This JSON is nested too deeply."));
  const response = await withCheckedRequest(post(nested(100)), async () => new Response("handled"));
  expect(await response.text()).toBe("handled");
});

it.each(["100%00 off", "write \\u0000 or \\ud83d", "😀", '"'.repeat(3), "[{".repeat(1000)])(
  "passes on the text %s in JSON",
  async (name) => {
    const json = JSON.stringify({ name }).replace("😀", "\\ud83d\\ude00");
    const response = await withCheckedRequest(post(json), async (request) =>
      Response.json(await request.json()),
    );
    expect(await response.json()).toEqual({ name });
  },
);
