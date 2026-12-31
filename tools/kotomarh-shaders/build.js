'use strict';

/**
 * Собирает Kotomarh Shaders в src/main/assets/Kotomarh Shaders.zip.
 * Запуск из корня репозитория: node tools/kotomarh-shaders/build.js
 */

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const root = __dirname;
const shadersDir = path.join(root, 'shaders');
const outDir = path.resolve(root, '..', '..', 'src', 'main', 'assets');
const outFile = path.join(outDir, 'Kotomarh Shaders.zip');

function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.posix.join(base, e.name);
    if (e.isDirectory()) walk(full, rel, out);
    else if (e.isFile()) out.push({ full, rel });
  }
}

if (!fs.existsSync(path.join(shadersDir, 'shaders.properties'))) {
  throw new Error('Не найдена папка shaders/ с shaders.properties');
}
const files = [];
walk(shadersDir, 'shaders', files);
files.sort((a, b) => a.rel.localeCompare(b.rel));

const zip = new AdmZip();
for (const f of files) zip.addLocalFile(f.full, path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel), path.posix.basename(f.rel));
zip.writeZip(outFile);

const st = fs.statSync(outFile);
console.log(`Kotomarh Shaders.zip: ${files.length} files, ${st.size} bytes -> ${outFile}`);
for (const f of files) console.log('  ' + f.rel);
