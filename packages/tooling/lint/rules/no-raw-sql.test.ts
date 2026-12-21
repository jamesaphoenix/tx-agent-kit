import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { resolve } from "node:path";
import rule from "./no-raw-sql.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
const root = process.cwd();
const app = resolve(root, "packages/application/src/operations/notes.ts");
const route = resolve(root, "apps/api/src/notes.ts");
const domain = resolve(root, "packages/domains/notes/src/service.ts");
const legacyFile = "packages/application/src/legacy-jobs.ts";

new RuleTester({ cwd: root }).run("no-raw-sql", rule, {
  valid: [
    { filename: domain, code: "db.run(`UPDATE notes SET status = ? WHERE id = ?`, [s, id]);" },
    { filename: domain, code: "import { DatabaseSync } from 'node:sqlite';" },
    { filename: app, code: "const message = 'Delete the schedule first'; const t = `Update ${name}`;" },
    { filename: app, code: "const label = 'SELECT a workspace';" },
    { filename: resolve(root, legacyFile), code: "db.get(`SELECT id FROM notes WHERE id = ?`, [id]);", options: [{ legacy: [legacyFile] }] },
    { filename: resolve(root, "apps/api/src/notes.test.ts"), code: "db.raw.prepare(`SELECT id FROM notes`).all();" },
  ],
  invalid: [
    { filename: app, code: "db.get(`SELECT id, status FROM notes WHERE id = ?`, [id]);", errors: 1 },
    { filename: route, code: "raw.prepare('INSERT INTO audit_log (id) VALUES (?)').run(id);", errors: 1 },
    { filename: app, code: "const SQL = `\n  UPDATE notes SET status = 'x' WHERE id = ?`;", errors: 1 },
    { filename: app, code: "raw.exec('BEGIN IMMEDIATE');", errors: 1 },
    { filename: route, code: "import { DatabaseSync } from 'node:sqlite';", errors: 1 },
    { filename: app, code: "db.all(`WITH latest AS (SELECT 1) SELECT * FROM latest`);", errors: 1 },
  ],
});
