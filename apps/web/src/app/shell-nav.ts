import { getNavItems } from "./navigation";
import type { PageShellProps } from "./shell-events";

/** The pages this member can open. */
export const shellNavItems = (props: PageShellProps) =>
  getNavItems({
    modules: props.modules,
    isAdmin: props.admin,
    isSystemAdmin: props.systemAdmin ?? false,
  });
