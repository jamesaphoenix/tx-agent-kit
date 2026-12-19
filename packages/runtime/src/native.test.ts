import { expect, it } from "vitest";
import { nativeEventId, nativeResumeEventId, validNativeMessage } from "./native";
it("keeps resume references bounded and separates ambiguous identifier pairs", async () => {
  const id = await nativeResumeEventId("j".repeat(128), "r".repeat(256));
  expect(id.length).toBeLessThan(256);
  expect(
    validNativeMessage({
      tenantId: "tenant",
      databaseId: "shard-0",
      eventId: id,
    }),
  ).toBe(true);
  expect(await nativeResumeEventId("a:b", "c")).not.toBe(
    await nativeResumeEventId("a", "b:c"),
  );
  expect(await nativeResumeEventId("job", "request")).toBe(
    await nativeResumeEventId("job", "request"),
  );
  expect(await nativeResumeEventId("job", "request", "tenant-a")).not.toBe(
    await nativeResumeEventId("job", "request", "tenant-b"),
  );
  expect(nativeEventId("created", "tenant-a", "job-1")).toBe(
    "native:created:tenant-a:job-1",
  );
});
