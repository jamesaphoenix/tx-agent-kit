import { errorText, run } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { sendWithResend } from "./resend";

const settings = { apiKey: "re_test", from: "sender@example.test" };
const email = { key: "invite:1", to: "ada@example.test", subject: "Invite", text: "Join us" };

it("sends an email and returns the id that Resend gave it", async () => {
  const transport = vi.fn<typeof fetch>(async () => Response.json({ id: "email-1" }));

  expect(await run(sendWithResend(settings, email, transport))).toBe("email-1");

  const request = new Request(...transport.mock.calls[0]);
  expect(request.url).toBe("https://api.resend.com/emails");
  expect(request.headers.get("authorization")).toBe("Bearer re_test");
  expect(request.headers.get("idempotency-key")).toBe("invite:1");
  const { key: _key, ...body } = email;
  expect(await request.json()).toEqual({ from: settings.from, ...body });
});

it.each([
  {
    given: "refuses it",
    answer: () => Response.json({ message: "Invalid `to` field" }, { status: 422 }),
    reason: 'Resend answered 422: {"message":"Invalid `to` field"}',
  },
  {
    given: "cannot be reached",
    answer: () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    },
    reason: "Unable to complete the operation: fetch failed: connect ECONNREFUSED",
  },
  {
    given: "gives it no id",
    answer: () => Response.json({}),
    reason: expect.stringMatching(/^Resend gave an email no id: .*"id"/s),
  },
])("says why an email was not sent when Resend $given", async ({ answer, reason }) => {
  const error = await run(Effect.flip(sendWithResend(settings, email, async () => answer())));
  expect(errorText(error)).toEqual(reason);
});
