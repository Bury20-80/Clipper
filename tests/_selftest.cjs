const fs = require('node:fs');
fs.writeFileSync(__dirname + '/out/selftest.txt', 'node works ' + process.version + ' ' + new Date().toISOString());
