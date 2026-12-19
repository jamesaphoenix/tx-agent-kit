import type { RuleTester } from "oxlint/plugins-dev";
export type Rule = Parameters<RuleTester["run"]>[1];
export type RuleContext = Parameters<NonNullable<Rule["create"]>>[0];
export type AstNode = NonNullable<
  ReturnType<RuleContext["sourceCode"]["getNodeByRangeIndex"]>
>;
