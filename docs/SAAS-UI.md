# SaaS UI reference

These images were supplied on 1 October 2026 as the visual reference for our SaaS application. Preserve the originals below when refining the interface.

## Layout

![SaaS layout wireframe showing a left rail, contextual sidebar, tabs, main content, right sidebar and bottom bar](references/saas-ui/layout-wireframe.jpeg)

## Annotated dashboard

![Annotated SaaS dashboard with a global header, search, navigation, dashboard cards and contextual right sidebar](references/saas-ui/annotated-dashboard.jpeg)

## Application direction

- Use a compact global header, narrow navigation rail and contextual sidebar. Keep the workspace picker in the sidebar and the organization picker in the header. Put the close control at the top-right of the sidebar, with a reopen control in the rail when collapsed.
- Put section tabs immediately above the content. The application fills the viewport, with square outer edges and no inset margin, padding or shadow around the main surface. Individual content sections have readable internal spacing.
- Keep billing, notifications, usage, workspaces, API keys, CLI/MCP and account preferences within settings. Place feedback near the bottom of navigation.
- Use a contextual right panel for useful workspace details and next actions. Stack it below the main content on smaller screens.
- Search and every visible action must work. Show real account, membership and credit data with honest empty states and `Skeleton` loading states.
- The second image includes humorous annotations. Its invented metrics, mystery icons, upsells and AI assistant are not product requirements. Add controls only when the product has a useful capability behind them.

Original filenames: `HTj24uwbkAAbffz.jpeg` and `HTj9Dvoa8AADbBe.jpeg`. Creator and original publication URL were not supplied.

## Implemented workbench

The application is built with pure `effect/ui`, `effect/ui/html`, `effect/ui/kit`, `shadcn-effect` primitives, and Tailwind CSS. It implements working navigation, organization switching in the header, workspace switching in the contextual sidebar, keyboard search (`Cmd/Ctrl+K`), section tabs and a compact footer. The overview shows real credits, subscription status, members and activity. Its right panel stacks beneath the content below desktop widths. Settings has its own sidebar and contextual tabs.

Verification: `pnpm test:frontend` exercises pages, navigation, search, forms, and error states through `@effect/vitest`, `HtmlPlay`/`HtmlScene`/`Story`, and `makeWebTestEnv` in happy-dom with deterministic typed service layers (no MSW or React). `pnpm test:browser` checks the real local application on desktop, tablet and mobile, sidebar collapse, signup/settings/account journeys and loading states. During `pnpm dev`, Vite mounts `@effect/ui-devtools` so agents and developers can inspect live DOM trees and signals over MCP.

## `shadcn-effect` components

The application consumes `shadcn-effect` primitives under `apps/web/src/components/ui` styled with semantic Tailwind tokens (`apps/web/src/style.css`). Keep component primitives and `@/*` aliases under `apps/web`.

Add a component with `pnpm --filter @tx-agent-kit/web exec shadcn add @shadcn-effect/<name>`, and say no when it wants to overwrite a file. Then change `effect` in `apps/web/package.json` back to `catalog:` and run `pnpm install`. `src/lib/icon.ts` and `src/lib/icons.ts` come from the same registry, so an icon that a new component needs is already there.

- `Card`, header/content/footer compositions, `Field` and `Label` standardize dashboard cards and forms.
- `Command` handles keyboard search and grouped results. `DropdownMenu`, `Avatar`, `Badge` and `Kbd` handle identity, menus, status and shortcuts.
- `Tabs` separates account profile, security and sessions, preserving hash URLs.
- `Empty`, `Alert`, `FieldError`, `Sonner`, `Skeleton` and `AlertDialog` handle empty states, failures, toast notifications, loading placeholders and asynchronous destructive confirmations.
- Say why something failed once. A form shows it below its own fields; any other action shows it in a toast. `apps/web/src/app/failures.play.test.ts` checks this for every page in its table, so add a page that has a form.
- Keep semantic page headings, native form submission and `Router` navigation. Use Tailwind for the workbench layout and preserve its full-screen, square outer surface.

Billing groups subscription and credit balances, payment actions, spending limits and automatic recharge into separate cards. Fields use explicit labels with consistent gaps, and controls stack on mobile.

Generated browser screenshots stay in ignored `state/ui-verification` and are not committed to documentation.
