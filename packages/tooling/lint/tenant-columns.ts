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

/** The part of Drizzle's `getTableConfig` that says how a row can be found. */
export interface TableLookups {
  readonly name: string;
  readonly columns: readonly {
    readonly name: string;
    readonly primary: boolean;
  }[];
  readonly primaryKeys: readonly { readonly columns: readonly object[] }[];
  readonly indexes: readonly {
    readonly config: { readonly columns: readonly object[] };
  }[];
}

const startsWithTenant = ([first]: readonly object[]) =>
  first !== undefined && "name" in first && first.name === "tenant_id";

/** Every query of an organization names it, so each table needs a quick way to its rows. */
export const checkTenantIndexes = (tables: readonly TableLookups[]) =>
  tables
    .filter(({ columns }) => columns.some(({ name }) => name === "tenant_id"))
    .filter(
      ({ columns, primaryKeys, indexes }) =>
        ![
          columns.filter(({ primary }) => primary),
          ...primaryKeys.map((key) => key.columns),
          ...indexes.map((index) => index.config.columns),
        ].some(startsWithTenant),
    )
    .map(
      ({ name }) =>
        `${name}: add an index that starts with tenantId. Without it, a query for one organization reads the rows of all of them`,
    );
