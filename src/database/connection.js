const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const env = require('../config/env');

let db;

function getDatabase() {
  if (db) return db;

  const databasePath = path.resolve(env.databasePath);
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });

  db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

function transaction(fn) {
  let execute;
  return (...args) => {
    execute ??= getDatabase().transaction(fn).immediate;
    return execute(...args);
  };
}

module.exports = {
  getDatabase,
  transaction
};
