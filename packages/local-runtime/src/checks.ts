export type DoctorCheckStatus = "pass" | "warn" | "fail";

/** One line of a doctor's report. */
export interface DoctorCheck {
  readonly id: string;
  readonly status: DoctorCheckStatus;
  readonly message: string;
  /** What to do about it. */
  readonly detail?: string | undefined;
}

export const pass = (id: string, message: string): DoctorCheck => ({
  id,
  status: "pass",
  message,
});
export const warn = (id: string, message: string, detail?: string): DoctorCheck => ({
  id,
  status: "warn",
  message,
  detail,
});
export const fail = (id: string, message: string, detail?: string): DoctorCheck => ({
  id,
  status: "fail",
  message,
  detail,
});

/** The report of several checks. A warning does not make it a bad one. */
export const report = (checks: readonly DoctorCheck[]) => {
  const count = (status: DoctorCheckStatus) =>
    checks.filter((check) => check.status === status).length;
  const summary = { pass: count("pass"), warn: count("warn"), fail: count("fail") };
  return { ok: summary.fail === 0, checks, summary };
};
export type CheckReport = ReturnType<typeof report>;
