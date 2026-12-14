import { schemaStatements } from "./schema.js";

/** Create tables and add columns that came later. Safe to run on every start. */
export async function migrate(db) {
  for (const statement of schemaStatements()) await db.exec(statement);
  const cols = await db.query("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "permissions")) await db.exec("ALTER TABLE users ADD COLUMN permissions TEXT");
  if (!cols.some((c) => c.name === "dashboard_hidden")) {
    await db.exec("ALTER TABLE users ADD COLUMN dashboard_hidden TEXT NOT NULL DEFAULT ''");
  }
  await db
    .query("UPDATE users SET permissions = 'appointments,tasks,contacts,cash,team' WHERE role = 'office_manager' AND permissions IS NULL")
    .run();
  await db.query("UPDATE users SET permissions = 'appointments,tasks' WHERE role = 'team' AND permissions IS NULL").run();
  const apptCols = await db.query("PRAGMA table_info(appointments)").all();
  if (!apptCols.some((c) => c.name === "needs_approval")) {
    await db.exec("ALTER TABLE appointments ADD COLUMN needs_approval INTEGER NOT NULL DEFAULT 0");
  }
}
