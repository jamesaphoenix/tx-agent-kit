// @vitest-environment happy-dom
import { describe, it } from "@effect/vitest";
import { failureResponse } from "@tx-agent-kit/runtime/errors";
import { Effect } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import {
  budgetRequest,
  waitingBudget,
  waitingJob,
} from "@/features/native-jobs/testing";
import { UiError } from "@/lib/errors";
import { AppRoute } from "@/lib/routes";
import {
  defaultTestSession,
  type EdgeTestState,
  makeWebTestEnv,
} from "@/testing";
import { App } from "./app";

const reason = "The server refuses this.";
const refused = new UiError({ code: "conflict", message: reason });
const createdAt = 1_700_000_000_000;
const createdOn = "2026-10-01T10:00:00.000Z";

/** What someone does on a page: type into a labelled field, pick an option, or press a button. */
type Step =
  | { readonly type: string; readonly text: string }
  | { readonly pick: string; readonly option: string }
  | { readonly press: string }
  /** The button that asks "are you sure?" and the one that answers it have the same name. */
  | { readonly pressTwice: string };

const pages: ReadonlyArray<{
  readonly url: string;
  readonly edge?: Partial<EdgeTestState>;
  /** An action beside the page's form. */
  readonly action?: ReadonlyArray<Step>;
  readonly form: ReadonlyArray<Step>;
}> = [
  {
    url: "/features",
    edge: {
      features: [
        {
          id: "feat-1",
          tenantId: "org-1",
          title: "Alpha",
          description: "",
          status: "open",
          userId: "user-1",
          createdAt,
        },
      ],
    },
    action: [{ press: "Vote for Alpha" }],
    form: [{ type: "Feature title", text: "Beta" }, { press: "Create feature" }],
  },
  {
    url: "/feedback-admin",
    edge: {
      feedback: [
        {
          id: "fb-1",
          title: "Webhooks",
          description: "",
          status: "open",
          userId: "user-1",
          createdAt,
          voteCount: 0,
        },
      ],
    },
    action: [{ press: "Vote for Webhooks" }],
    form: [{ type: "Feedback title", text: "Search" }, { press: "Submit feedback" }],
  },
  {
    url: "/automations",
    edge: {
      automations: [
        {
          id: "auto-1",
          tenantId: "org-1",
          name: "Hourly",
          action: "notification",
          intervalMs: 60_000,
          enabled: true,
          nextRunAt: createdAt,
          createdAt,
        },
      ],
    },
    action: [{ press: "Pause" }],
    form: [{ type: "Automation name", text: "Daily" }, { press: "Schedule notification" }],
  },
  {
    url: "/campaigns",
    edge: {
      campaigns: [
        {
          id: "camp-1",
          tenantId: "org-1",
          name: "Welcome",
          trigger: "user.signed_up",
          steps: [{ delayMs: 0, subject: "Hi", body: "Welcome" }],
          createdAt,
          cancelledAt: null,
        },
      ],
    },
    action: [
      { type: "Recipient email for Welcome", text: "customer@example.test" },
      { press: "Enroll" },
    ],
    form: [
      { type: "Campaign name", text: "Winback" },
      { type: "Trigger key", text: "user.inactive" },
      { type: "Email subject", text: "Come back" },
      { type: "Email body", text: "We miss you." },
      { press: "Create campaign" },
    ],
  },
  {
    url: "/settings/members",
    edge: {
      members: [
        {
          id: "mem-2",
          organizationId: "org-1",
          userId: "user-2",
          role: "member",
          createdAt: createdOn,
          name: "Ann",
          email: "ann@example.test",
        },
      ],
    },
    action: [{ pick: "Role for ann@example.test", option: "admin" }],
    form: [{ type: "Email address", text: "new@example.test" }, { press: "Invite member" }],
  },
  {
    url: "/settings/workspaces",
    action: [
      { press: "Rename" },
      { type: "Rename workspace", text: "Base" },
      { press: "Save" },
    ],
    form: [{ type: "New workspace name", text: "Labs" }, { press: "Create workspace" }],
  },
  {
    url: "/settings/organization",
    action: [{ pressTwice: "Delete organization" }],
    form: [{ press: "Save name" }],
  },
  {
    url: "/settings/api-keys",
    edge: {
      apiKeys: [
        {
          id: "key-1",
          name: "CI",
          prefix: null,
          expiresAt: null,
          enabled: true,
          createdAt: createdOn,
        },
      ],
    },
    action: [{ pressTwice: "Revoke key" }],
    form: [{ type: "Key name", text: "Laptop" }, { press: "Create key" }],
  },
  {
    url: "/settings/security",
    action: [{ press: "Sign out" }],
    form: [
      { type: "Current password", text: "old-password-1234" },
      { type: "New password", text: "brand-new-password-1234" },
      { press: "Update password" },
    ],
  },
  {
    url: "/native-jobs?jobId=nj-1",
    edge: {
      nativeJobs: [waitingJob],
      nativeBudgets: {
        "nj-1": { budget: waitingBudget, actions: [], requests: [budgetRequest] },
      },
    },
    action: [{ press: "Reject and cancel" }],
    form: [{ press: "Reserve and resume" }],
  },
  {
    url: "/billing",
    action: [{ press: "Manage subscription" }],
    form: [{ press: "Save recharge settings" }],
  },
  { url: "/credits", form: [{ press: "Save spending cap" }] },
  { url: "/settings/profile", form: [{ press: "Save changes" }] },
];

describe("An action that the server refuses", () => {
  const main = Locator.tag("main");
  const attempt = (steps: ReadonlyArray<Step>) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      const inPage = (locator: Locator.Locator) => locator.pipe(Locator.inside(main));
      for (const step of steps) {
        if ("type" in step) yield* play.type(inPage(HtmlLocator.label(step.type)), step.text);
        else if ("pick" in step)
          yield* play.change(
            inPage(HtmlLocator.role("combobox", { name: step.pick })),
            step.option,
          );
        else if ("press" in step)
          yield* play.click(inPage(HtmlLocator.role("button", { name: step.press })));
        else {
          yield* play.click(inPage(HtmlLocator.role("button", { name: step.pressTwice })));
          yield* play.click(
            HtmlLocator.role("button", { name: step.pressTwice }).pipe(
              Locator.inside(HtmlLocator.role("alertdialog")),
            ),
          );
        }
      }
      return play;
    });

  const env = (page: (typeof pages)[number]) =>
    makeWebTestEnv({
      url: page.url,
      edge: page.edge,
      auth: {
        changePassword: () => refused,
        updateUser: () => refused,
        revokeSession: () => refused,
        listSessions: () =>
          Effect.succeed([
            defaultTestSession.session,
            {
              id: "sess-2",
              token: "tok-other-device",
              updatedAt: "2026-10-01T12:00:00.000Z",
              activeOrganizationId: "org-1",
            },
          ]),
      },
      customResponder: (request) =>
        request.method === "GET"
          ? new Response(null, { status: 418 })
          : failureResponse("conflict", reason),
    });

  for (const page of pages) {
    const { action } = page;
    if (action)
      it.effect(`says why once, in a toast, for an action on ${page.url}`, () =>
        Effect.gen(function* () {
          const play = yield* attempt(action);
          yield* play.expect(Locator.text(reason)).toHaveCount(1);
          yield* play
            .expect(Locator.text(reason).pipe(Locator.inside(Locator.attr("data-slot", "sonner"))))
            .toHaveCount(1);
        }).pipe(env(page).provide),
      );

    it.effect(`says why once, in the form, for the form on ${page.url}`, () =>
      Effect.gen(function* () {
        const play = yield* attempt(page.form);
        yield* play.expect(Locator.text(reason)).toHaveCount(1);
        yield* play
          .expect(Locator.text(reason).pipe(Locator.inside(Locator.tag("form"))))
          .toHaveCount(1);
      }).pipe(env(page).provide),
    );
  }
});
