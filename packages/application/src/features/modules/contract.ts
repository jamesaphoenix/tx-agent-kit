import { Schema } from "effect";
import { publicGroup, READ, rootContract } from "../../platform/contract";

export const getModules = rootContract("GET", {
  id: "getModules",
  group: "modulesPublic",
  command: "modules list",
  path: "/api/modules",
  access: "public",
  effects: READ,
  output: Schema.Array(Schema.String),
});

export const modulesPublicContracts = [getModules] as const;
export const modulesPublicGroup = publicGroup("modulesPublic", modulesPublicContracts);
