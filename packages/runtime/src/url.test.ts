import { describe, expect, it } from "vitest";
import { isLocalhostUrl } from "./url";

describe("isLocalhostUrl", () => {
  it("accepts loopback hosts across http and https", () => {
    expect(isLocalhostUrl("http://127.0.0.1:8787")).toBe(true);
    expect(isLocalhostUrl("http://localhost:3310/api/health")).toBe(true);
    expect(isLocalhostUrl("https://[::1]:4318")).toBe(true);
    expect(isLocalhostUrl(new URL("http://127.0.0.1:5432"))).toBe(true);
  });

  it("rejects non-loopback and malformed URLs", () => {
    expect(isLocalhostUrl("https://example.com")).toBe(false);
    expect(isLocalhostUrl("http://192.168.1.1:8080")).toBe(false);
    expect(isLocalhostUrl("not-a-url")).toBe(false);
  });

  it("enforces optional protocol and credential restrictions", () => {
    expect(isLocalhostUrl("https://localhost:3000", { requireHttp: true })).toBe(
      false,
    );
    expect(isLocalhostUrl("http://localhost:3000", { requireHttp: true })).toBe(
      true,
    );
    expect(
      isLocalhostUrl("http://user:pass@127.0.0.1:3000", {
        allowCredentials: false,
      }),
    ).toBe(false);
    expect(
      isLocalhostUrl("http://127.0.0.1:3000", {
        requireHttp: true,
        allowCredentials: false,
      }),
    ).toBe(true);
  });
});
