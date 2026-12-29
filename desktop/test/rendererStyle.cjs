const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Vite also emits lazy editor and terminal styles. Directory order does not tell
// us which stylesheet the app loads on startup. Use the built entry document.
module.exports = function rendererStyle(assets) {
  const html = readFileSync(join(assets, '..', 'index.html'), 'utf8');
  const entry = html.match(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="\.\/assets\/(index-[\w-]+\.css)"/);
  if (!entry) throw new Error('Missing renderer stylesheet. Run npm --prefix desktop run build:renderer first.');
  return entry[1];
};
