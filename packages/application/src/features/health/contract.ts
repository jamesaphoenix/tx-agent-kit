import { ApiOkSchema, publicGroup, READ, rootContract } from "../../platform/contract";

export const health = rootContract("GET", {
  id: "health",
  group: "health",
  command: "health",
  path: "/api/health",
  access: "public",
  effects: READ,
  protocol: "health",
  output: ApiOkSchema,
});

export const healthContracts = [health] as const;
export const healthGroup = publicGroup("health", healthContracts);
