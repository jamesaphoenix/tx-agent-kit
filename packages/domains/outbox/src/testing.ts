// Test-only row builders backed by @tx-agent-kit/testing.
import { makeTableFactory } from "@tx-agent-kit/testing";
import { domainEvents, eventDeliveries } from "./schema.internal";

export const domainEventsFactory = makeTableFactory(domainEvents, {
  required: ["tenantId"],
  defaults: () => ({
    payload: {},
    createdAt: Date.now(),
  }),
});

export const eventDeliveriesFactory = makeTableFactory(eventDeliveries, {
  required: ["tenantId", "eventId"],
});

export const createDomainEventsFactory = domainEventsFactory.buildInsert;
export const createEventDeliveriesFactory = eventDeliveriesFactory.buildInsert;

export const testFactories = {
  domain_events: createDomainEventsFactory,
  event_deliveries: createEventDeliveriesFactory,
};
