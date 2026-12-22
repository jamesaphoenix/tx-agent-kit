import { project } from "../../../project.config.ts";
export const publicPages = [
  { path: "/", title: project.name, description: project.description },
  { path: "/blog", title: "Blog", description: "Product updates and guides." },
  {
    path: "/blog/a-small-start",
    title: "Organizations and workspaces",
    description:
      "How organizations, workspaces and member permissions fit together.",
    article: true,
  },
  {
    path: "/feedback",
    title: "Product feedback",
    description: "Suggest improvements, vote and follow what’s being built.",
  },
  {
    path: "/roadmap",
    title: "Product roadmap",
    description: "See planned improvements and product progress.",
  },
  {
    path: "/pricing",
    title: "Pricing",
    description: "Plans and spending controls for your organization.",
  },
  {
    path: "/changelog",
    title: "Changelog",
    description: "The latest product updates.",
  },
  {
    path: "/terms",
    title: "Terms",
    description: "Terms for using the service.",
  },
  {
    path: "/privacy",
    title: "Privacy",
    description: "How your information is handled.",
  },
] as const;
export const canonicalUrl = (path: string) =>
  new URL(path, `https://${project.domain}`).href;

/**
 * First path segment of every web page that is not a public page. The API serves the web app for
 * these and answers 404 for anything else; apps/web/src/lib/routes.test.ts fails if a route is missing.
 */
const appPathSegments = new Set([
  "account",
  "admin",
  "app",
  "audit",
  "authorize",
  "automations",
  "billing",
  "campaigns",
  "credits",
  "dashboard",
  "data",
  "device",
  "email",
  "features",
  "feedback",
  "feedback-admin",
  "forgot-password",
  "invite",
  "native-jobs",
  "notifications",
  "oauth",
  "onboarding",
  "org",
  "reset-password",
  "roadmap",
  "settings",
  "sign-in",
  "sign-up",
  "unsubscribe",
]);

/** Public pages may appear in search results, app pages may not, and undefined is not a page. */
export const pageKind = (pathname: string): "public" | "app" | undefined => {
  const trimmed = pathname.replace(/\/$/, "") || "/";
  if (publicPages.some((page) => page.path === trimmed)) return "public";
  return appPathSegments.has(pathname.split("/")[1] ?? "") ? "app" : undefined;
};
