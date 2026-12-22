import { FeedbackHubService, FeedbackListQuery, FeedbackService } from "@tx-agent-kit/feedback";
import type { DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl, type ApplicationContext } from "../../platform/context";
import { getEmailFeedbackSessionByToken, submitEmailFeedbackByToken } from "../../workflows/feedback-hub";
import { implement } from "../../platform/operation";
import { isSystemAdmin, signedIn, systemAdminOnly } from "../../platform/access";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

const feedback = <A>(
  c: ApplicationContext,
  fn: (s: typeof FeedbackService.Service) => Effect.Effect<A, DomainError>,
) => inControl(c.env, FeedbackService.use(fn), FeedbackService.Live);

const feedbackHub = <A>(
  c: ApplicationContext,
  fn: (s: typeof FeedbackHubService.Service) => Effect.Effect<A, DomainError>,
) => inControl(c.env, FeedbackHubService.use(fn), FeedbackHubService.Live);

export const feedbackPublicOperations = {
  listFeedback: implement(contract.listFeedback, (c, i) =>
    feedback(c, (s) => listItems(i, FeedbackListQuery, s.listPage)),
  ),
  listFeedbackComments: implement(contract.listFeedbackComments, (c, i) => feedback(c, (s) => s.comments(i.id))),
  getEmailFeedbackSession: implement(contract.getEmailFeedbackSession, (c, i) =>
    getEmailFeedbackSessionByToken(c.env, i.token),
  ),
  submitEmailFeedback: implement(contract.submitEmailFeedback, (c, i) =>
    submitEmailFeedbackByToken(c.env, i),
  ),
};

export const feedbackOperations = {
  getFeedbackAccess: implement(
    contract.getFeedbackAccess,
    signedIn((c) => Effect.map(isSystemAdmin(c), (canModerate) => ({ canModerate }))),
  ),
  createFeedback: implement(
    contract.createFeedback,
    signedIn((c, i) => feedback(c, (s) => s.create(c.actor.userId, i))),
  ),
  voteFeedback: implement(
    contract.voteFeedback,
    signedIn((c, i) => feedback(c, (s) => s.vote(c.actor.userId, i.id))),
  ),
  unvoteFeedback: implement(
    contract.unvoteFeedback,
    signedIn((c, i) => feedback(c, (s) => s.unvote(c.actor.userId, i.id))),
  ),
  feedbackStatus: implement(
    contract.feedbackStatus,
    systemAdminOnly((c, i) => feedback(c, (s) => s.setStatus(i.id, i.status))),
  ),
  commentFeedback: implement(
    contract.commentFeedback,
    signedIn((c, i) => feedback(c, (s) => s.comment(c.actor.userId, i.id, i.body))),
  ),
  submitFeedbackReport: implement(
    contract.submitFeedbackReport,
    signedIn((c, i) => feedbackHub(c, (s) => s.submitReport(c.actor.userId, i))),
  ),
  upsertFeedbackRating: implement(
    contract.upsertFeedbackRating,
    signedIn((c, i) => feedbackHub(c, (s) => s.upsertRating(c.actor.userId, i))),
  ),
};
