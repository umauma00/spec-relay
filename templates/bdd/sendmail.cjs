// A stand-in for sendmail for the scenarios: keeps the mail a system hands
// over in a folder as an .eml file, where the kit reads it (a "mail"
// dependency of stubs.json with that folder). For PHP, in the php.ini of the
// test copy (or with -d):
//
//   sendmail_path = "node C:/path/to/repo/tests/bdd/sendmail.cjs C:/path/to/repo/migration/.work/mail"
//
// It works the same on Windows and Linux; the mail goes nowhere else.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = process.argv[2];
if (!dir) { process.stderr.write('usage: node sendmail.cjs <folder> (sendmail options after it are ignored)\n'); process.exit(2); }
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  fs.mkdirSync(dir, { recursive: true });
  // The time first, so that the files sort in the order the mails came.
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(4).toString('hex')}.eml`;
  const tmp = path.join(dir, `${name}.part`);
  fs.writeFileSync(tmp, Buffer.concat(chunks));
  fs.renameSync(tmp, path.join(dir, name));
});
