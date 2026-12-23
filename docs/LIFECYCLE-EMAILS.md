# Lifecycle emails

Lifecycle emails ship enabled in every new app. They are plain-text, owner-only emails driven by domain events, using the same outbox, sweep and Resend path as tenant campaigns.

| Campaign | Trigger | Sends | Stops when |
|---|---|---|---|
| `welcome-v1` | `organization.created` | Immediately | - |
| `activation-v1` | `organization.created` | Day 2, then 3 days later | The organization gets value (`activationEvents`) |
| `subscription-thank-you-v1` | `billing.subscription_started` | Immediately | - |
| `win-back-v1` | `billing.subscription_cancelled` | Day 1 with one-click feedback links, then 30 days later | The organization subscribes again |

## Where things live

- **Definitions and copy:** `packages/domains/email/src/lifecycle.ts`. This is the only copy: nothing is synced to the database, so edits reach live enrollments and deleting a campaign ends its enrollments.
- **Enrollment and exits:** `Campaigns.applyLifecycleEvent`, which `packages/application/src/workflows/event-jobs.ts` calls for each delivered event. Exits run before enrollments.
- **Rendering and eligibility:** `packages/application/src/workflows/lifecycle-jobs.ts`.
- **Sweep and sending:** `packages/application/src/workflows/email-jobs.ts`.

No long-running workflow holds a timer. A delay is `email_enrollments.next_step_at`, and the maintenance sweep picks up due rows.

## Rules

- A recipient is enrolled at most once per campaign and organization, ever. Use a new slug to send a campaign again.
- Names, ownership and feedback links are resolved when a step is due. Someone who no longer owns the organization receives nothing further.
- Delayed steps to one person are at least 24 hours apart across lifecycle campaigns. Immediate steps are exempt.
- An immediate lifecycle email replaces the generic "Your organization has an update" email for owners. The in-app notification still appears.
- Once a recipient has an opt-out token, their emails carry an unsubscribe link and RFC 8058 one-click headers. The token is added at send time and never stored in `email_sends`.
- Billing news, such as a failed payment, also goes to owners and administrators who have unsubscribed, and carries no unsubscribe link. `email_sends.transactional` marks these emails.
- `billing.subscription_started` is recorded once per Stripe subscription, only within 7 days of its creation, so deploying this to an app with existing subscribers does not email them.
- `organization.created` is recorded by the `createOrganization` operation. Calling Better Auth's organization endpoint directly does not record it.

## Adapting it to a product

1. Replace `feature.created` in `activationEvents` with your product's first-value event, or record `lifecycle.activated` when it happens.
2. Rewrite the copy in `lifecycle.ts`. Product name and support email come from `project.config.ts`.
3. For a new trigger, record the event with `Outbox.recordEvent` using a stable ID, and add its type to `supportedEvents`.
4. Append steps to the end of a campaign. Progress is stored by index, so inserting one shifts live enrollments.

`LIFECYCLE_EMAILS=off` stops enrollment and ends live lifecycle enrollments when they next come due. Without `RESEND_API_KEY`, local runs log a preview instead of sending.

## Product analytics

Every delivered domain event is also sent to PostHog when `POSTHOG_API_KEY` is set. It is attributed to the organization's owner and the `organization` group, matching the web SDK, with no email address or payload.
