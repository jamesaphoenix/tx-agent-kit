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
