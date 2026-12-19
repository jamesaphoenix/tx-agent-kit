import { attempt } from "@tx-agent-kit/runtime";
import {
  hashPassword,
  verifyPassword as verifyCurrentPassword,
} from "better-auth/crypto";
import { Effect } from "effect";
import { pbkdf2Sync, timingSafeEqual } from "node:crypto";
// New credentials use Better Auth's own hasher. Read compatibility preserves the first local prototype's accounts.
export { hashPassword };
export const verifyPassword = (input: { password: string; hash: string }) =>
  Effect.gen(function* () {
    if (!input.hash.startsWith("pbkdf2:"))
      return yield* attempt(() => verifyCurrentPassword(input));
    const [algorithm, iterations, salt, expected] = input.hash.split(":");
    if (
      algorithm !== "pbkdf2" ||
      iterations !== "100000" ||
      !/^[a-f0-9]{32}$/.test(salt ?? "") ||
      !/^[a-f0-9]{64}$/.test(expected ?? "")
    )
      return false;
    const actual = pbkdf2Sync(
      input.password,
      Buffer.from(salt, "hex"),
      100000,
      32,
      "sha256",
    );
    return timingSafeEqual(actual, Buffer.from(expected, "hex"));
  });
