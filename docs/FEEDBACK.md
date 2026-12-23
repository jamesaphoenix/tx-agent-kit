# Feedback Growth Hub

Every SaaS app built from `tx-agent-kit` ships with the Feedback Growth Hub convention so product feedback, in-app bug reports, 1-click email responses, Stripe cancellation reasons, and 1 to 5 star item/AI ratings flow into one control-plane schema, one `/admin/feedback` workbench, and one Private Feedback API compatible with the shared `feedback-hub` MCP server (`agent-scripts/mcp/feedback-hub`).

## Architecture

All feedback tables live on the **control plane** (`packages/domains/feedback`):

- Public tables (`src/schema.ts`):
  - `feedback_requests`, `feedback_votes`, `feedback_comments`: public feedback board and roadmap (`feature_request`).
  - `feedback_reports`: in-app bug, general feedback, and feature request reports with `route`, `viewport`, and optional `posthogReplayUrl` (`support_report`).
  - `feedback_ratings`: generic 1 to 5 star or thumbs micro-feedback keyed by `(surface, targetKey, userId)` with optional `reasonTag` and `note` (aggregated into `/rankings`).
- Server-only internal tables (`src/schema.internal.ts`, never imported by `/api` or `apps/web`):
  - `feedback_email_responses`: 1-click HMAC-SHA256 signed email feedback for `trial_exit`, `cancellation`, and `check_in` flows (`email_exit`).
  - `feedback_cancellation_details`: Stripe `subscription.cancellation_details` (`reason`, `feedback`, `comment`, `canceledAt`) captured automatically in `applyStripeEvent` (`stripe_cancel`).
  - `feedback_triage_states`: shared triage metadata keyed by `(source, item_id)` storing `status`, `triageNote`, `linearIssueUrl`, `updatedBy`, and `updatedAt`. Updating a `support_report` item keeps `feedback_reports.status` synchronized.

## Surfaces and Routes

| Surface | Route / Operation | Auth |
| --- | --- | --- |
| In-app report dialog | `POST /api/feedback/reports` (`submitFeedbackReport`) | Authenticated user |
| Micro-ratings API | `POST /api/feedback/ratings` (`upsertFeedbackRating`) | Authenticated user |
| 1-click email feedback page | `/email/feedback?token=...&reason=...` -> `GET/POST /v1/email/feedback` | 30-day HMAC-SHA256 token signed with `AUTH_SECRET` |
| System-admin Feedback Hub UI | `/admin/feedback` -> `/api/admin/feedback/*` | `systemAdmin` (`SYSTEM_ADMIN_EMAILS`) |
| Private Feedback API | `/v1/private/feedback/*` | `Authorization: Bearer <FEEDBACK_API_TOKEN>` |

The Private Feedback API (`/v1/private/feedback/*`) and token-only email feedback routes (`/v1/email/feedback`) are classified as protocol routes in `packages/application/src/platform/protocols.ts` and excluded from public MCP and CLI agent surfaces.

## Private Feedback API Contract

Every endpoint requires `Authorization: Bearer <FEEDBACK_API_TOKEN>`, verified in constant time with SHA-256 + `crypto.timingSafeEqual`. Without a `FEEDBACK_API_TOKEN` this API is switched off and answers HTTP `404` (`module_disabled`). A missing or wrong header gets HTTP `401`. A field it does not know, or a cursor it cannot read, gets HTTP `400`.

- `GET /v1/private/feedback/summary?since=7d|30d|90d|all&redactPii=true|false`
  Returns totals by status/sentiment/source, response-rate scorecard, top reasons, and latest negative highlights.
- `GET /v1/private/feedback/items?source=&status=&sentiment=&since=&q=&limit=&cursor=&redactPii=true|false`
  Returns newest-first cursor-paginated `PrivateFeedbackItem` rows. When `redactPii=true`, emails are masked (`a***@domain.tld`) and `actorName` is `null`.
- `GET /v1/private/feedback/rankings?since=7d|30d|90d|all`
  Returns `kind: "ratings"` with per-target vote counts, average rating, positive rate (`>= 4`), 1 to 5 distribution, reason tag counts, and rolling 7-day stats.
- `PATCH /v1/private/feedback/items/:source/:id`
  Updates `status` (`new|reviewed|resolved|ignored`), `triageNote`, and `linearIssueUrl`. What you leave out stays as the item shows it. An item that does not exist gets HTTP `404`.

## Generating 1-Click Email Feedback Links

`packages/application/src/workflows/lifecycle-jobs.ts` puts these links in the trial exit, cancellation and check-in emails:

```ts
import { buildEmailFeedbackLinks } from "@domains/feedback";

const links = buildEmailFeedbackLinks({
  userId: user.id,
  email: user.email,
  source: "trial_exit",
  secret: env.AUTH_SECRET,
  appUrl: env.APP_URL,
  issuedAt: new Date(),
});
```

Passing a stable `issuedAt` keeps generated links byte-identical across retry attempts.

## Registering a Cloned App in `feedback-hub` MCP

1. Set `FEEDBACK_APP_ID` (defaults to `project.slug` from `project.config.ts`) and provision a strong random `FEEDBACK_API_TOKEN` in your app's 1Password vault (`op://<app>-services/prod/FEEDBACK_API_TOKEN`).
2. Add one entry for the app in `agent-scripts/mcp/feedback-hub/apps.json`:

```json
{
  "id": "my-saas",
  "name": "My SaaS",
  "baseUrl": "https://api.my-saas.example",
  "envVar": "MY_SAAS_FEEDBACK_API_TOKEN",
  "cacheKey": "my_saas_feedback_api_token",
  "opRef": "op://my-saas-services/prod/FEEDBACK_API_TOKEN",
  "rankingsKind": "ratings",
  "rankingsLabel": "My SaaS Feature and AI Ratings",
  "feedbackUrl": "https://app.my-saas.example/admin/feedback"
}
```

3. Seed the local token cache once per machine so runtime MCP and CLI calls perform zero 1Password reads:

```bash
# macOS interactive shell (writes ~/.config/jud-secrets/<cacheKey> and login keychain):
jud-cache-secret my_saas_feedback_api_token "op://my-saas-services/prod/FEEDBACK_API_TOKEN"

# Linux or headless hosts (writes mode-600 ~/.config/jud-secrets/<cacheKey>):
jud-mcp-secret my_saas_feedback_api_token "op://my-saas-services/prod/FEEDBACK_API_TOKEN"
```

Once registered and cached, the shared `feedback-hub` MCP tools (`feedback_summary`, `feedback_list`, `feedback_rankings`, `feedback_triage`), `feedback-pull` CLI, and weekly digest automatically include the new app with zero MCP code changes.
