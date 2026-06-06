// A real Express + SQLite service, the secure back end.
// =====================================================
// This is a normal source file (installed deps + run by the runtime). It is the
// reference for "secure DB calls": every value that touches SQL is bound as a
// PARAMETER, never concatenated into the query string, so a project name like
//   Robert'); DROP TABLE projects;--
// is stored as literal text and can never alter the statement. The front end
// posts JSON here; we validate it, write it with bound parameters, persist the
// SQLite file to /project/projects.db, and read it back the same way.
const fs = require("fs");
const path = require("path");
const express = require("express");
const initSqlJs = require("sql.js");

const DB_PATH = "/project/projects.db";
const STATUSES = ["planning", "active", "done"]; // allow-list, never trust client input

(async () => {
  // sql.js needs its wasm; init once at boot, then the DB API is synchronous.
  const SQL = await initSqlJs({ wasmBinary: fs.readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) });
  fs.mkdirSync("/project", { recursive: true });

  // Load the existing database file if we have one (data survives across
  // requests), else start a fresh in-memory DB.
  const db = fs.existsSync(DB_PATH) ? new SQL.Database(fs.readFileSync(DB_PATH)) : new SQL.Database();
  db.run(`CREATE TABLE IF NOT EXISTS projects (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'planning',
    created_at  TEXT NOT NULL
  )`);

  // Flush the in-memory DB to the VFS so it persists between requests/boots.
  const persist = () => fs.writeFileSync(DB_PATH, Buffer.from(db.export()));

  // Read all projects with a *parameterless* prepared statement and map each
  // row to a plain object (so the front end gets clean JSON, not sql.js tuples).
  const listProjects = () => {
    const stmt = db.prepare("SELECT id, name, description, status, created_at FROM projects ORDER BY id DESC");
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  };

  const app = express();
  // Parse JSON bodies, but cap the size, an unbounded body is a trivial DoS.
  app.use(express.json({ limit: "16kb" }));

  // Serve the static front end (a normal .html file in the VFS). Read FRESH on
  // each request so an edit to the file shows up on the next load.
  const PAGE = path.join(__dirname, "public", "index.html");
  app.get("/", (_req, res) => res.type("html").send(fs.readFileSync(PAGE, "utf8")));

  // --- Live reload (no framework) -----------------------------------------
  // An SSE channel the page subscribes to; fs.watch fires on every edit to the
  // page (the host rewrites it in the VFS), and we tell open clients to reload.
  const clients = new Set();
  app.get("/__livereload", (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write("data: connected\n\n");
    clients.add(res);
    res.on("close", () => clients.delete(res));
  });
  fs.watch(PAGE, () => {
    for (const res of clients) res.write("data: reload\n\n");
  });

  // READ, return every project as JSON.
  app.get("/api/projects", (_req, res) => {
    res.json({ projects: listProjects() });
  });

  // CREATE, validate, then INSERT with bound parameters.
  app.post("/api/projects", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const status = typeof body.status === "string" ? body.status : "planning";

    // Server-side validation, never rely on the browser's checks alone.
    const errors = [];
    if (!name) errors.push("name is required");
    if (name.length > 80) errors.push("name must be 80 characters or fewer");
    if (description.length > 280) errors.push("description must be 280 characters or fewer");
    if (!STATUSES.includes(status)) errors.push(`status must be one of: ${STATUSES.join(", ")}`);
    if (errors.length) return res.status(400).json({ errors });

    // Parameterized INSERT, `?` placeholders, values bound separately. This is
    // the line that makes the call injection-proof.
    db.run("INSERT INTO projects (name, description, status, created_at) VALUES (?, ?, ?, ?)", [
      name,
      description,
      status,
      new Date().toISOString(),
    ]);
    persist();
    res.status(201).json({ projects: listProjects() });
  });

  // DELETE, remove a project by id (parameterized, safe from injection).
  app.delete("/api/projects/:id", (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ errors: ["invalid id"] });
    db.run("DELETE FROM projects WHERE id = ?", [id]);
    persist();
    res.json({ projects: listProjects() });
  });

  app.listen(3000, () => console.log("html+express+sqlite listening on :3000, db at " + DB_PATH));
})().catch((err) => {
  console.error("server failed to start:", (err && err.stack) || err);
  process.exitCode = 1;
});
