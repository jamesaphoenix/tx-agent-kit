import { Cause, Effect, Logger, LogLevel, Stream, SubscriptionRef } from "effect";
import type { Html } from "effect/ui/html";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Icon } from "@/lib/icon";
import { AlertCircleIcon } from "@/lib/icons";
import { initializeWebSentry } from "@/lib/sentry";

// Effect UI goes on without a component that crashed: it logs the error and leaves the component's
// place empty. So the log is where the app and Sentry can hear of it.

const count = Effect.runSync(SubscriptionRef.make(0));

/** Emits for every crash, and at once when there has been one. */
export const crashes = SubscriptionRef.changes(count).pipe(Stream.filter((crashed) => crashed > 0));

/** Reports a crash as an uncaught error of the page, which Sentry and PostHog send on. */
export const crashLogger = Logger.make(({ cause, logLevel }) => {
  if (LogLevel.isLessThan(logLevel, "Error")) return;
  const errors = Cause.prettyErrors(cause);
  if (errors.length === 0) return;
  Effect.runSync(SubscriptionRef.update(count, (crashed) => crashed + 1));
  void initializeWebSentry().then(() => errors.forEach((error) => reportError(error)));
});

export const CrashNotice = <Msg>(h: Html.H<Msg>) =>
  Alert(h, {
    variant: "destructive",
    class: "fixed inset-x-4 bottom-4 z-50 mx-auto w-auto max-w-md shadow-lg",
  }).children(
    Icon(h, AlertCircleIcon),
    AlertTitle(h).children("Something went wrong on this page"),
    AlertDescription(h).children("Reload it to try again."),
  );
