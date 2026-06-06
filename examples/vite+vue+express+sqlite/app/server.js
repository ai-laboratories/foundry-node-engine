// Worker 2, the Express + SQLite API. Runs on its OWN thread (a separate
// engine + server registry), independent of the Vite worker. Same secure-DB
// rules as the html+express+sqlite example: every value that touches SQL is
// bound as a PARAMETER (never concatenated), inputs are validated server-side,
// and the database is persisted to /project/projects.db.
const fs = require("fs");
const express = require("express");
const initSqlJs = require("sql.js");

const DB_PATH = "/project/projects.db";
const STATUSES = ["planning", "active", "done"]; // allow-list, never trust client input

(async () => {
  const SQL = await initSqlJs({ wasmBinary: fs.readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) });
  fs.mkdirSync("/project", { recursive: true });

  const db = fs.existsSync(DB_PATH) ? new SQL.Database(fs.readFileSync(DB_PATH)) : new SQL.Database();
  db.run(`CREATE TABLE IF NOT EXISTS projects (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'planning',
    created_at  TEXT NOT NULL
  )`);

  const persist = () => fs.writeFileSync(DB_PATH, Buffer.from(db.export()));

  const listProjects = () => {
    const stmt = db.prepare("SELECT id, name, description, status, created_at FROM projects ORDER BY id DESC");
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  };

  const app = express();
  app.use(express.json({ limit: "16kb" }));

  app.get("/api/projects", (_req, res) => {
    res.json({ projects: listProjects() });
  });

  app.post("/api/projects", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const status = typeof body.status === "string" ? body.status : "planning";

    const errors = [];
    if (!name) errors.push("name is required");
    if (name.length > 80) errors.push("name must be 80 characters or fewer");
    if (description.length > 280) errors.push("description must be 280 characters or fewer");
    if (!STATUSES.includes(status)) errors.push(`status must be one of: ${STATUSES.join(", ")}`);
    if (errors.length) return res.status(400).json({ errors });

    // Parameterized INSERT, bound values, injection-proof.
    db.run("INSERT INTO projects (name, description, status, created_at) VALUES (?, ?, ?, ?)", [
      name,
      description,
      status,
      new Date().toISOString(),
    ]);
    persist();
    res.status(201).json({ projects: listProjects() });
  });

  app.delete("/api/projects/:id", (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "invalid id" });
    db.run("DELETE FROM projects WHERE id = ?", [id]);
    persist();
    res.json({ projects: listProjects() });
  });

  app.listen(3000, () => console.log("[api] express listening on :3000, db at " + DB_PATH));
})().catch((err) => {
  console.error("[api] failed to start:", (err && err.stack) || err);
  process.exitCode = 1;
});
