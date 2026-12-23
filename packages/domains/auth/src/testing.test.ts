import { describe, expect, it } from "vitest";
import {
  createApikeyFactory,
  createDeviceCodeFactory,
  createOauthAccessTokenFactory,
  createOauthClientFactory,
  createOauthConsentFactory,
  createOauthRefreshTokenFactory,
  createOauthResourceFactory,
  createSessionFactory,
  createUserFactory,
  sessionFactory,
} from "./testing";
import { workerContext } from "@tx-agent-kit/testing";

describe("auth test factories", () => {
  it("does not require nullable foreign key columns and defaults them to null", () => {
    const u = createUserFactory(workerContext);
    const s = createSessionFactory(workerContext, { userId: u.id });
    expect(s.userId).toBe(u.id);
    expect(s.activeOrganizationId).toBeNull();
    expect(s.activeTeamId).toBeNull();

    const dc = createDeviceCodeFactory(workerContext);
    expect(dc.userId).toBeNull();
    expect(dc.clientId).toBeNull();

    const client = createOauthClientFactory(workerContext, { clientId: "client-1" });
    expect(client.userId).toBeNull();
    expect(client.clientDiscoveryId).toBeNull();
    expect(client.softwareId).toBeNull();
    expect(client.referenceId).toBeNull();

    const resource = createOauthResourceFactory(workerContext);
    expect(resource.signingKeyId).toBeNull();

    const refresh = createOauthRefreshTokenFactory(workerContext, {
      clientId: client.clientId,
      userId: u.id,
    });
    expect(refresh.sessionId).toBeNull();
    expect(refresh.referenceId).toBeNull();
    expect(refresh.authorizationCodeId).toBeNull();

    const access = createOauthAccessTokenFactory(workerContext, { clientId: client.clientId });
    expect(access.sessionId).toBeNull();
    expect(access.userId).toBeNull();
    expect(access.refreshId).toBeNull();

    const consent = createOauthConsentFactory(workerContext, { clientId: client.clientId });
    expect(consent.userId).toBeNull();
    expect(consent.referenceId).toBeNull();

    const key = createApikeyFactory(workerContext, { referenceId: "org-1" });
    expect(key.referenceId).toBe("org-1");

    const many = sessionFactory.buildMany(workerContext, 2, { userId: u.id });
    expect(many).toHaveLength(2);
    expect(many[0]?.id).not.toBe(many[1]?.id);
  });
});
