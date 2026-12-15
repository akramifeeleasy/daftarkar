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
  if (!apptCols.some((c) => c.name === "contact_user_id")) {
    await db.exec("ALTER TABLE appointments ADD COLUMN contact_user_id INTEGER");
  }
  if (!apptCols.some((c) => c.name === "location")) {
    await db.exec("ALTER TABLE appointments ADD COLUMN location TEXT");
  }
  const taskCols = await db.query("PRAGMA table_info(tasks)").all();
  if (!taskCols.some((c) => c.name === "contact_user_id")) {
    await db.exec("ALTER TABLE tasks ADD COLUMN contact_user_id INTEGER");
  }
  if (!cols.some((c) => c.name === "login_attempts")) {
    await db.exec("ALTER TABLE users ADD COLUMN login_attempts INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.some((c) => c.name === "login_locked_until")) {
    await db.exec("ALTER TABLE users ADD COLUMN login_locked_until TEXT");
  }
  const resetCols = await db.query("PRAGMA table_info(password_resets)").all();
  if (!resetCols.some((c) => c.name === "attempts")) {
    await db.exec("ALTER TABLE password_resets ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
  }
  const notifCols = await db.query("PRAGMA table_info(notifications)").all();
  if (!notifCols.some((c) => c.name === "sms_sent_at")) {
    await db.exec("ALTER TABLE notifications ADD COLUMN sms_sent_at TEXT");
  }
}
