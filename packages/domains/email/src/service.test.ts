import { provideScoped, run } from "@tx-agent-kit/runtime";
import { workerContext } from "@tx-agent-kit/testing";
import { expect, it, vi } from "vitest";
import { EmailPreferencePublicSchema } from "./api";
import { createEmailSendsFactory } from "./testing";
import {
  EmailDelivery,
  emailDeliveryLayer,
  emailDeliveryStatus,
} from "./service";

it("omits unsubscribe bearer token from EmailPreferencePublicSchema", () => {
  expect("token" in EmailPreferencePublicSchema.fields).toBe(false);
  const row = createEmailSendsFactory(workerContext, { tenantId: "org-1" });
  expect(row.providerId).toBeNull();
});

it("reports previews, missing configuration and enabled email accurately", () => {
  expect(
    emailDeliveryStatus({ ENVIRONMENT: "local", EMAIL_FROM: "sender@example.test" }).mode,
  ).toBe("preview");
  expect(emailDeliveryStatus({ ENVIRONMENT: "prod" }).mode).toBe(
    "unconfigured",
  );
  expect(
    emailDeliveryStatus({
      ENVIRONMENT: "local",
      RESEND_API_KEY: "unused",
      EMAIL_FROM: "sender@example.test",
    }).mode,
  ).toBe("enabled");
});

it("previews locally and propagates email provider failures instead of reporting success", async () => {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response('{"id":"email-fixture"}', { status: 200 }));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const send = (
    config: Parameters<typeof emailDeliveryLayer>[0],
    body: string,
  ) =>
    run(
      provideScoped(
        EmailDelivery.use((s) =>
          s.send("member@example.test", "Invite", body, "invite:test"),
        ),
        emailDeliveryLayer(config),
      ),
    );
  try {
    await send({ local: true }, "https://example.test/invite/test");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    await send(
      { local: false, apiKey: "unused", from: "sender@example.test" },
      "link",
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({
        headers: expect.objectContaining({ "Idempotency-Key": "invite:test" }),
      }),
    );
    fetchSpy.mockResolvedValue(new Response("rejected", { status: 403 }));
    await expect(
      send(
        { local: false, apiKey: "unused", from: "sender@example.test" },
        "link",
      ),
    ).rejects.toMatchObject({ code: "unavailable", cause: { status: 403 } });
  } finally {
    fetchSpy.mockRestore();
    log.mockRestore();
  }
});
