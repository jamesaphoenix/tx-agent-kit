// Every email leaves here: those of the sign-in library at once, the queued ones in a sweep.
import { attempt, failure } from "@tx-agent-kit/runtime";
import { Data, Effect, Schema } from "effect";

/** Resend answered, but did not take the email. The status tells whether another try makes sense. */
export class EmailRefused extends Data.TaggedError("EmailRefused")<{
  readonly status: number;
  readonly message: string;
}> {}

interface OutgoingEmail {
  /** For 24 hours, another try with the same key does not send the email twice. */
  readonly key: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const decodeAnswer = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);

/** Sends an email and returns the id that Resend gave it. */
export const sendWithResend = (
  { apiKey, from }: { readonly apiKey: string; readonly from: string },
  { key, ...email }: OutgoingEmail,
  transport: typeof fetch = fetch,
) =>
  Effect.gen(function* () {
    const response = yield* attempt(() =>
      transport("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ from, ...email }),
      }),
    );
    const { ok, status } = response;
    const answer = yield* attempt(() => response.text());
    if (!ok)
      return yield* new EmailRefused({ status, message: `Resend answered ${status}: ${answer}` });
    const { id } = yield* decodeAnswer(answer).pipe(
      Effect.mapError((error) => failure("unavailable", "Resend gave an email no id", error)),
    );
    return id;
  });
