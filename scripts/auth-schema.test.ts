import { describe, expect, it } from "vitest";
import { splitAuthSchema } from "./auth-schema";

const SAMPLE_BETTER_AUTH_SCHEMA = `
import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).default(sql\`(cast(unixepoch('subsecond') * 1000 as integer))\`).notNull(),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id),
}, (t) => [index("session_user_idx").on(t.userId)]);

export const account = sqliteTable("account", { id: text("id").primaryKey() });
export const verification = sqliteTable("verification", { id: text("id").primaryKey() });
export const apikey = sqliteTable("apikey", { id: text("id").primaryKey() });
export const deviceCode = sqliteTable("device_code", {
  id: text("id").primaryKey(),
  code: text("code").notNull(),
}, (t) => [uniqueIndex("device_code_uidx").on(t.code)]);
export const oauthClient = sqliteTable("oauth_client", { id: text("id").primaryKey() });
export const oauthResource = sqliteTable("oauth_resource", { id: text("id").primaryKey() });
export const oauthClientResource = sqliteTable("oauth_client_resource", { id: text("id").primaryKey() });
export const oauthRefreshToken = sqliteTable("oauth_refresh_token", { id: text("id").primaryKey() });
export const oauthAccessToken = sqliteTable("oauth_access_token", { id: text("id").primaryKey() });
export const oauthConsent = sqliteTable("oauth_consent", { id: text("id").primaryKey() });
export const oauthClientAssertion = sqliteTable("oauth_client_assertion", { id: text("id").primaryKey() });

export const organization = sqliteTable("organization", { id: text("id").primaryKey() });
export const member = sqliteTable("member", { id: text("id").primaryKey() });
export const invitation = sqliteTable("invitation", { id: text("id").primaryKey() });
export const team = sqliteTable("team", { id: text("id").primaryKey() });
export const teamMember = sqliteTable("team_member", { id: text("id").primaryKey() });
`;

describe("splitAuthSchema", () => {
  it("puts the tables with an API record in auth/src/schema.ts and the other 11 in auth/src/schema.internal.ts", () => {
    const outputs = splitAuthSchema(SAMPLE_BETTER_AUTH_SCHEMA);
    const byPath = new Map(outputs.map((entry) => [entry.outputPath, entry.content]));

    const authPublic = byPath.get("packages/domains/auth/src/schema.ts") ?? "";
    expect(authPublic).toContain('export const user = table("user"');
    expect(authPublic).toContain("currentTimestamp");
    // The runtime's column helpers replace SQLite's modes, so one schema serves both databases.
    expect(authPublic).toContain('createdAt: timestampMs("created_at")');
    expect(authPublic).not.toContain("mode:");
    expect(authPublic).toContain('export const apikey = table("apikey"');
    expect(authPublic).toContain("export const controlTables = { user, apikey };");
    expect(authPublic).not.toContain("export const session");
    expect(authPublic).not.toContain("uniqueIndex");

    const authInternal =
      byPath.get("packages/domains/auth/src/schema.internal.ts") ?? "";
    expect(authInternal).toContain('import { user } from "./schema";');
    expect(authInternal).toContain("uniqueIndex");
    expect(authInternal).toContain('export const session = table("session"');
    expect(authInternal).toContain('export const oauthClientAssertion = table("oauth_client_assertion"');
    expect(authInternal).toContain(
      "export const internalControlTables = { session, account, verification, deviceCode, oauthClient, oauthRefreshToken, oauthAccessToken, oauthConsent, oauthResource, oauthClientResource, oauthClientAssertion };",
    );
    expect(authInternal).not.toContain('export const user = table("user"');
    expect(authInternal).not.toContain("export const apikey");

    const orgSchema =
      byPath.get("packages/domains/organization/src/schema.ts") ?? "";
    expect(orgSchema).toContain('import { user } from "@domains/auth/schema";');
    expect(orgSchema).toContain(
      "export const controlTables = { organization, member, invitation, team, teamMember };",
    );
  });

  it("throws when an unassigned table appears in generated output", () => {
    expect(() =>
      splitAuthSchema(
        SAMPLE_BETTER_AUTH_SCHEMA +
          '\nexport const mystery = sqliteTable("mystery", { id: text("id").primaryKey() });\n',
      ),
    ).toThrow("Assign generated table mystery");
  });
});
