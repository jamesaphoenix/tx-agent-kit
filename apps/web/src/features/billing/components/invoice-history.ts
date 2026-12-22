import type { BillingInvoice } from "@tx-agent-kit/application/api";
import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { QueryView } from "@/components/shared/query-view";
import { SectionCard } from "@/components/shared/section-card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { KnownClientError } from "@/lib/errors";

export function InvoiceHistory<Msg, E extends KnownClientError>(
  h: Html.H<Msg>,
  invoices: AsyncResult.AsyncResult<ReadonlyArray<BillingInvoice>, E>,
) {
  return SectionCard(
    h,
    {
      title: "Invoice history",
      description: "Past invoices for this organization.",
    },
    QueryView(h, invoices, {
      isEmpty: (rows) => rows.length === 0,
      emptyTitle: "No invoices yet",
      emptyDescription:
        "Invoices will appear after your first payment.",
      render: (rows) =>
        Table(h).children(
          TableHeader(h).children(
            TableRow(h).children(
              TableHead(h).children("Date"),
              TableHead(h).children("Amount"),
              TableHead(h).children("Status"),
              TableHead(h).children("Invoice"),
            ),
          ),
          TableBody(h).children(
            rows.map((inv) =>
              TableRow(h)
                .key(inv.id)
                .children(
                  TableCell(h).children(
                    new Date(inv.createdAt).toLocaleDateString(),
                  ),
                  TableCell(h).children(
                    `${(inv.amount / 100).toFixed(2)} ${inv.currency.toUpperCase()}`,
                  ),
                  TableCell(h, { class: "capitalize" }).children(
                    inv.status ?? "unknown",
                  ),
                  TableCell(h).children(
                    inv.url
                      ? h.a
                          .class("text-primary underline")
                          .attrs({
                            href: inv.url,
                            target: "_blank",
                            rel: "noreferrer",
                          })
                          .children("View invoice")
                      : "-",
                  ),
                ),
            ),
          ),
        ),
    }),
  );
}
