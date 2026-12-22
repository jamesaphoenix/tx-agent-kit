import type { DatabaseClient } from "@tx-agent-kit/runtime";
import { notifications } from "./schema";

/** Inserts a notification as part of the caller's batch. A repeated id changes nothing. */
export const notificationQuery = (
  db: DatabaseClient,
  notification: typeof notifications.$inferInsert,
) => db.insert(notifications).values(notification).onConflictDoNothing();
