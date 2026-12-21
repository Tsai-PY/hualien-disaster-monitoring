import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jsDir = path.join(__dirname, 'js');
const files = [
  'projection.js',
  'hualien-boundary.js',
  'hualien-rivers.js',
  'kaohsiung-data.js',
  'flood-engine.js',
  'river-sim-engine.js',
  'cwa-api.js',
  'hazard-api.js',
  'app.js',
];

let out = '(function () {\n  "use strict";\n\n';
for (const file of files) {
  let code = fs.readFileSync(path.join(jsDir, file), 'utf8');
  code = code.replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
  code = code.replace(/^export\s+(async\s+)?(function|const|let|var|class)\s+/gm, '$1$2 ');
  out += `// ==================== ${file} ====================\n${code}\n\n`;
}
out += '})();\n';

const target = path.join(jsDir, 'bundle.js');
fs.writeFileSync(target, out, 'utf8');
console.log(`Built ${target} (${out.length} bytes)`);
