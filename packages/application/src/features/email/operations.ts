import { AuthDirectory } from "@tx-agent-kit/auth";
import { Email, emailDeliveryStatus } from "@tx-agent-kit/email";
import { EmailSendListQuery } from "@tx-agent-kit/email/api";
import { required, type DomainError } from "@tx-agent-kit/runtime";
import { Effect } from "effect";
import { inControl, inTenant, type ApplicationContext, type SignedInContext } from "../../platform/context";
import { implement } from "../../platform/operation";
import { signedIn } from "../../platform/access";
import { listItems } from "../../platform/list";
import * as contract from "./contract";

const email = <A>(
  c: ApplicationContext,
  i: { readonly tenantId: string },
  fn: (s: typeof Email.Service) => Effect.Effect<A, DomainError>,
) => inTenant(c.env, i.tenantId, Email.use(fn), Email.Live);

const callerEmail = (c: SignedInContext) =>
  inControl(
    c.env,
    AuthDirectory.use((s) => s.findUserEmail(c.actor.userId)),
    AuthDirectory.Live,
  ).pipe(Effect.flatMap((address) => required(address, "User not found.")));

export const emailOperations = {
  getEmailDeliveryStatus: implement(contract.getEmailDeliveryStatus, (c) => Effect.succeed(emailDeliveryStatus(c.env))),
  emailPreviews: implement(contract.emailPreviews, (c, i) =>
    email(c, i, (s) => listItems(i, EmailSendListQuery, s.previewsPage)),
  ),
  emailPreferences: implement(
    contract.emailPreferences,
    signedIn((c, i) =>
      Effect.flatMap(callerEmail(c), (address) => email(c, i, (s) => s.preferences(address))),
    ),
  ),
  setEmailPreferences: implement(
    contract.setEmailPreferences,
    signedIn((c, i) =>
      Effect.flatMap(callerEmail(c), (address) =>
        email(c, i, (s) => s.setPreference(address, i.subscribed)),
      ),
    ),
  ),
};

export const emailPublicOperations = {
  unsubscribe: implement(contract.unsubscribe, (c, i) =>
    email(c, i, (s) => s.unsubscribe(i.token).pipe(Effect.as({ ok: true }))),
  ),
};
