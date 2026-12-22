import { expect, it } from "vitest";
import { pageKind } from "./index";

it.each([
  ["/", "public"],
  ["/pricing/", "public"],
  ["/feedback", "public"],
  ["/roadmap", "public"],
  ["/feedback/item", "app"],
  ["/dashboard", "app"],
  ["/settings/api-keys", "app"],
  ["/feedback-admin", "app"],
  ["/pricing/unknown", undefined],
  ["/dashboards", undefined],
  ["/does-not-exist", undefined],
] as const)("%s is %s", (pathname, kind) => {
  expect(pageKind(pathname)).toBe(kind);
});
