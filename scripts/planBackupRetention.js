const path = require('node:path');
const env = require('../src/config/env');
const { planBackupRetention } = require('../src/database/backupRetention');

const backupDir = path.join(path.dirname(path.resolve(env.databasePath)), 'backups');
console.log(JSON.stringify(planBackupRetention(backupDir), null, 2));
