// Saves your Planning Center Personal Access Token to pco.json (ignored by git)
// and checks it works. Run: npm run pco-setup
//
// Make a token at https://api.planningcenteronline.com/oauth/applications
// under "Personal Access Tokens" → "Create one now". Copy the Application ID
// and the Secret (the secret is only shown once).

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createPcoClient } = require('../src/pco');

const file = path.join(__dirname, '..', 'pco.json');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((r) => rl.question(q, (a) => r(a.trim())));

(async () => {
  console.log('Planning Center setup\n');
  console.log('1. Open https://api.planningcenteronline.com/oauth/applications');
  console.log('2. Under "Personal Access Tokens", create one (any description).');
  console.log('3. Paste the Application ID and Secret below.\n');
  const appId = await ask('Application ID: ');
  const secret = await ask('Secret: ');
  rl.close();
  if (!appId || !secret) return console.log('\nNothing saved.');
  process.stdout.write('\nChecking… ');
  try {
    const types = await createPcoClient({ appId, secret }).serviceTypes();
    console.log(`works. Service types: ${types.map((t) => t.name).join(', ') || '(none)'}`);
  } catch (err) {
    console.log(`\n✗ ${err.message}\nNothing saved.`);
    process.exit(1);
  }
  fs.writeFileSync(file, JSON.stringify({ appId, secret }, null, 2) + '\n', { mode: 0o600 });
  console.log(`Saved to ${file} (only readable by you, never committed).`);
  console.log('Restart npm start to use it.');
})();
