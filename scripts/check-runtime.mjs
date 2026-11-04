import assert from 'node:assert/strict';

assert.equal(process.versions.node.split('.')[0], '24',
  `Ambassadors requires Node.js 24; found ${process.version}. Run nvm use or select Node 24 before continuing.`);
