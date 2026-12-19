import { Layer } from "effect";
import { AuthLayer } from "./auth";
import { BillingAndCreditsLayer } from "./billing";
import { FeaturesAndFeedbackLayer } from "./features";
import { OperationsLayer } from "./operations";
import { OrganizationLayer } from "./organization";

export * from "./auth";
export * from "./billing";
export * from "./features";
export * from "./operations";
export * from "./organization";
export * from "./tags";

export const AppServicesLayer = Layer.mergeAll(
  AuthLayer,
  OrganizationLayer,
  FeaturesAndFeedbackLayer,
  BillingAndCreditsLayer,
  OperationsLayer,
);
