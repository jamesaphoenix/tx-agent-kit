import { expect, it } from "vitest";
import { nativeResumeEventId } from "./native";

it("gives every approval its own short event id, and always the same one", async () => {
  const id = await nativeResumeEventId("tenant", "j".repeat(128), "r".repeat(256));
  expect(id).toHaveLength("native-resume-".length + 64);
  expect(await nativeResumeEventId("tenant", "a:b", "c")).not.toBe(
    await nativeResumeEventId("tenant", "a", "b:c"),
  );
  expect(await nativeResumeEventId("tenant-a", "job", "request")).not.toBe(
    await nativeResumeEventId("tenant-b", "job", "request"),
  );
  expect(await nativeResumeEventId("tenant", "job", "request")).toBe(
    await nativeResumeEventId("tenant", "job", "request"),
  );
});
