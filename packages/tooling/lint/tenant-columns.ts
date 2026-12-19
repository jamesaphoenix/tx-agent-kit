import { getTableColumns, getTableName } from "drizzle-orm";
import type { Table } from "drizzle-orm";

export const checkTenantColumns = (
  ownership: Readonly<Record<string, Readonly<Record<string, Table>>>>,
): string[] =>
  Object.entries(ownership).flatMap(([owner, tables]) =>
    Object.values(tables).flatMap((table) => {
      const columns = getTableColumns(table);
      const tenantId = columns.tenantId;
      if (!tenantId) {
        return [`${owner}.${getTableName(table)}: tenantId is missing`];
      }
      if (tenantId.notNull !== true) {
        return [`${owner}.${getTableName(table)}: tenantId must be NOT NULL`];
      }
      return [];
    }),
  );
