import { expect, it } from "vitest";
import { parameterSql } from "./sql";
it("numbers parameters without rewriting quoted SQL or comments", () => {
  expect(parameterSql(`SELECT ?, 'why?', 'it''s ?', "?", ? -- ?\n/* ? */ WHERE id = ?`))
    .toBe(`SELECT $1, 'why?', 'it''s ?', "?", $2 -- ?\n/* ? */ WHERE id = $3`);
});
