import type { LedgerEntryRecord } from "@tx-agent-kit/application/api";
import type { Html } from "effect/ui/html";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export function LedgerTable<Msg>(
  h: Html.H<Msg>,
  entries: ReadonlyArray<LedgerEntryRecord>,
) {
  return Table(h).children(
    TableHeader(h).children(
      TableRow(h).children(
        TableHead(h).children("Kind"),
        TableHead(h).children("Reference"),
        TableHead(h).children("Date"),
        TableHead(h, { class: "text-right" }).children("Credits"),
      ),
    ),
    TableBody(h).children(
      entries.map((row) =>
        TableRow(h)
          .key(row.id)
          .children(
            TableCell(h).children(
              Badge(h, {
                variant: "secondary",
                class: "capitalize",
              }).children(row.kind.replaceAll("_", " ")),
            ),
            TableCell(h, { class: "font-mono text-xs" }).children(
              row.reference,
            ),
            TableCell(h).children(
              new Date(row.createdAt).toLocaleString(),
            ),
            TableCell(h, {
              class: "text-right font-mono tabular-nums",
            }).children(
              `${row.amount > 0 ? "+" : ""}${row.amount.toLocaleString()}`,
            ),
          ),
      ),
    ),
  );
}
