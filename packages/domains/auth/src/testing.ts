// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { user } from "./schema";
import {
  account,
  apikey,
  deviceCode,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
  session,
  verification,
} from "./schema.internal";

const oneDayFromNow = () => new Date(Date.now() + 86400000);

export const userFactory = makeTableFactory(user);

export const sessionFactory = makeTableFactory(session, {
  required: ["userId"],
  defaults: () => ({ expiresAt: oneDayFromNow(), token: crypto.randomUUID() }),
});

export const accountFactory = makeTableFactory(account, {
  required: ["accountId", "providerId", "userId"],
});

export const verificationFactory = makeTableFactory(verification, {
  defaults: () => ({ expiresAt: oneDayFromNow() }),
});

export const apikeyFactory = makeTableFactory(apikey, {
  required: ["referenceId"],
  defaults: () => ({
    key: crypto.randomUUID(),
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
});

export const deviceCodeFactory = makeTableFactory(deviceCode, {
  defaults: () => ({
    deviceCode: crypto.randomUUID(),
    userCode: crypto.randomUUID(),
    expiresAt: oneDayFromNow(),
  }),
});

export const oauthClientFactory = makeTableFactory(oauthClient, {
  required: ["clientId"],
  defaults: () => ({ redirectUris: [] }),
});

export const oauthResourceFactory = makeTableFactory(oauthResource);

export const oauthClientResourceFactory = makeTableFactory(oauthClientResource, {
  required: ["clientId", "resourceId"],
});

export const oauthRefreshTokenFactory = makeTableFactory(oauthRefreshToken, {
  required: ["clientId", "userId"],
  defaults: () => ({
    token: crypto.randomUUID(),
    expiresAt: oneDayFromNow(),
    createdAt: new Date(),
    scopes: [],
  }),
});

export const oauthAccessTokenFactory = makeTableFactory(oauthAccessToken, {
  required: ["clientId"],
  defaults: () => ({
    token: crypto.randomUUID(),
    expiresAt: oneDayFromNow(),
    createdAt: new Date(),
    scopes: [],
  }),
});

export const oauthConsentFactory = makeTableFactory(oauthConsent, {
  required: ["clientId"],
  defaults: () => ({
    scopes: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
});

export const oauthClientAssertionFactory = makeTableFactory(
  oauthClientAssertion,
  {
    defaults: () => ({ expiresAt: oneDayFromNow() }),
  },
);

export const createUserFactory = userFactory.buildInsert;
export const createSessionFactory = sessionFactory.buildInsert;
export const createAccountFactory = accountFactory.buildInsert;
export const createVerificationFactory = verificationFactory.buildInsert;
export const createApikeyFactory = apikeyFactory.buildInsert;
export const createDeviceCodeFactory = deviceCodeFactory.buildInsert;
export const createOauthClientFactory = oauthClientFactory.buildInsert;
export const createOauthResourceFactory = oauthResourceFactory.buildInsert;
export const createOauthClientResourceFactory =
  oauthClientResourceFactory.buildInsert;
export const createOauthRefreshTokenFactory =
  oauthRefreshTokenFactory.buildInsert;
export const createOauthAccessTokenFactory =
  oauthAccessTokenFactory.buildInsert;
export const createOauthConsentFactory = oauthConsentFactory.buildInsert;
export const createOauthClientAssertionFactory =
  oauthClientAssertionFactory.buildInsert;

export const testFactories = {
  user: createUserFactory,
  session: createSessionFactory,
  account: createAccountFactory,
  verification: createVerificationFactory,
  apikey: createApikeyFactory,
  device_code: createDeviceCodeFactory,
  oauth_client: createOauthClientFactory,
  oauth_resource: createOauthResourceFactory,
  oauth_client_resource: createOauthClientResourceFactory,
  oauth_refresh_token: createOauthRefreshTokenFactory,
  oauth_access_token: createOauthAccessTokenFactory,
  oauth_consent: createOauthConsentFactory,
  oauth_client_assertion: createOauthClientAssertionFactory,
};
