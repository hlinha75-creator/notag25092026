const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const { createTotalBackup } = require('../../src/web/totalBackup.service');

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-bktotal-large-'));
  const databasePath = path.join(directory, 'large.sqlite');
  const db = new Database(databasePath);
  let backup;
  try {
    db.exec('CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, type TEXT, target_id TEXT, actor_id TEXT, metadata TEXT)');
    db.exec("CREATE TABLE users (discord_id TEXT PRIMARY KEY, discord_name TEXT, albion_name TEXT); INSERT INTO users VALUES ('fixture', 'Fixture', 'Fixture')");
    const insert = db.prepare("INSERT INTO audit_logs (type, target_id, actor_id, metadata) VALUES ('fixture', NULL, 'fixture', ?)");
    const fill = db.transaction(() => {
      const suffix = 'x'.repeat(2048);
      for (let index = 0; index < 60_000; index += 1) insert.run(`${index}:${suffix}`);
    });
    fill();
    backup = await createTotalBackup({ db, actorId: 'fixture' });
    const descriptor = fs.openSync(backup.filePath, 'r');
    const signature = Buffer.alloc(2);
    fs.readSync(descriptor, signature, 0, 2, 0);
    fs.closeSync(descriptor);
    process.stdout.write(JSON.stringify({
      archiveBytes: backup.size,
      databaseBytes: fs.statSync(databasePath).size,
      signature: signature.toString('ascii')
    }));
  } finally {
    backup?.cleanup();
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
