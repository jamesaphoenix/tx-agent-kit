# Native job credit budgets

Existing `credits` requests keep their fixed-price behaviour. For a dynamic rendering or agent job, send `billing: { mode: "metered", budgetCredits: 20, pricingPolicyId: "standard-v1" }` instead of `credits`. The server owns policies in `packages/application/src/workflows/pricing.ts`. The example policy uses 1,000 credits per USD and a 20% markup. Choose your product's units and version a new policy when changing prices. Existing balances and fixed job prices are not rescaled.

The worker reserves the initial budget before it hands the job to Temporal. A frozen policy and original deadline are stored with the budget. Every paid provider call needs a stable action ID, operation and conservative maximum credit allocation. Parallel allocations use an atomic database condition so they cannot overspend the funded limit.

Worker handlers receive `paid`, `checkpoint`, `saveCheckpoint`, cancellation and heartbeat helpers. Register them in `apps/worker/src/registry.ts`. `metered-smoke` demonstrates three fake calls without contacting a provider. A successful paid call returns a provider reference, exact decimal USD cost and a bounded JSON result. Server-side pricing records the evidence and caches the result for retries. Never use a new action ID just because an activity retried.

Intermediate provider costs remain decimal values. Per-action credit accrual rounds upward conservatively for budget admission. Final job settlement adds exact provider costs, applies the frozen markup once, rounds the final credit amount upward and adds explicitly reconciled charges. Unused funds are returned. Verified usage is charged on success, failure and cancellation.

If the next call does not fit, `paid` writes a durable budget request and checkpoint, then returns a paused outcome. The Temporal activity ends. The workflow waits for `budget-approved` between activities, with the original deadline unchanged. Approval reserves the increase before publishing a durable `native.resumed` event. Postgres uses LISTEN/NOTIFY with durable recovery. Duplicate signals do not repeat completed paid calls.

If a process crashes after a provider call may have started, the action cannot be claimed again automatically. The full allocation remains held for reconciliation. An administrator must inspect provider evidence and record verified credits, including zero if the provider confirms no cost. The normal reservation expiry sweep excludes metered funding holds. These holds are visible through the budget API and require operational follow-up; never automatically refund ambiguous usage.

The Native jobs screen shows job status, deadline, budget, accrued usage, outstanding allocations and requests. Administrators can approve/reject budgets and reconcile usage. The same operations are generated for API, CLI, SDK and MCP:

- `native budget`: inspect one job's budget, actions and approval history.
- `native approve`: provide request ID, expected revision and new total budget.
- `native reject`: reject the request and cancel the job.
- `native reconcile`: provide action ID, verified credits and an auditable evidence reference.

Permissions and tenant placement are checked by the application catalog. Claim tokens are absent from the public budget response. Credit ledger, usage, funding records and final action evidence are immutable. Oxlint enforces audit writer ownership and bans audit-row mutation; database triggers protect against bypasses.

Pi is the intended coding runtime for custom agent workloads. Effect 4's OpenRouter adapter can support direct model generation separately. Neither adapter nor any real paid model/media provider is enabled by the example handler. Add provider-specific cost verification and serialization tests before registering paid integrations.
