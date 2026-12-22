import { FeatureBoard, FeatureListQuery } from "@tx-agent-kit/feature-board";
import type { DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inTenant, type ApplicationContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

const board = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof FeatureBoard.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, FeatureBoard.use(fn), FeatureBoard.Live);

export const featuresOperations = {
  listFeatures: implement(contract.listFeatures, (c, i) =>
    board(c, i, (s) => listItems(i, FeatureListQuery, s.listPage)),
  ),
  createFeature: implement(
    contract.createFeature,
    signedIn((c, i) =>
      board(c, i, (s) =>
        s.create(c.actor.userId, { title: i.title, description: i.description }),
      ).pipe(Effect.map((result) => result.feature)),
    ),
  ),
  voteFeature: implement(
    contract.voteFeature,
    signedIn((c, i) => board(c, i, (s) => s.vote(c.actor.userId, i.id))),
  ),
  setFeatureStatus: implement(
    contract.setFeatureStatus,
    signedIn((c, i) =>
      board(c, i, (s) => s.setStatus(c.actor.userId, i.id, i.status)).pipe(
        Effect.map((result) => result.feature),
      ),
    ),
  ),
};
