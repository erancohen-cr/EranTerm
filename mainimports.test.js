// A bad merge once dropped a require from main.js and the released app would not start.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

test('main.js declares every local module export it uses', () => {
  const src = fs.readFileSync(`${__dirname}/main.js`, 'utf8').replace(/\/\/.*$/gm, '');
  const decl = [...src.matchAll(/\b(?:const|let|var)\s+(\{[^}]*\}|\w+)|\bfunction\s+(\w+)/g)].map(m => m[1] || m[2]).join(' ');
  for (const mod of ['releasenotes', 'util', 'inventory', 'deploy', 'vncviewer', 'clusteryaml']) {
    for (const name of Object.keys(require(`./${mod}`))) {
      if (new RegExp(`(?<![.\\w'"])${name}\\(|\\.\\.\\.${name}\\b`).test(src)) assert.match(decl, new RegExp(`\\b${name}\\b`), `${name} (./${mod}) is used but not imported`);
    }
  }
});
