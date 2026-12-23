import { Credits } from "@domains/credits";
import { eventRow, Outbox } from "@domains/outbox";
import { failure } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { callAuth } from "../platform/auth-call";
import { inTenant, placeTenant, type ApplicationContext, type SignedInContext } from "../platform/context";

/** Give an organization its tenant database and credit account. Safe to run again. */
export const bootstrapOrganization = (c: ApplicationContext, tenantId: string) =>
  Effect.gen(function* () {
    yield* placeTenant(c.env, tenantId, c.env.DEFAULT_SHARD);
    return yield* inTenant(
      c.env,
      tenantId,
      Credits.use((s) => s.account()),
      Credits.Live,
    );
  });

export const createOrganization = (
  c: SignedInContext,
  input: { readonly name: string; readonly slug: string },
) =>
  Effect.gen(function* () {
    const organization = yield* callAuth(() =>
      c.auth.api.createOrganization({
        headers: c.actor.headers,
        body: { name: input.name, slug: input.slug },
      }),
    );
    if (!organization) return yield* failure("unavailable", "Organization creation failed.");
    const tenantId = organization.id;
    yield* bootstrapOrganization(c, tenantId);
    const event = yield* eventRow(
      tenantId,
      "organization.created",
      {},
      `${tenantId}:organization.created`,
    );
    yield* inTenant(
      c.env,
      tenantId,
      Outbox.use((s) => s.recordEvent(event)),
      Outbox.Live,
    );
    return organization;
  });
