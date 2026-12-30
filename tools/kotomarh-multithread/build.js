'use strict';
// Сборка Kotomarh Multithread: компилирует Java-агент под Java 8 (class file 52)
// и упаковывает его в src/main/assets/KotomarhMultithread-<version>.jar.
// Внутрь jar также кладутся классы ASM (asm + asm-tree) для трансформации F3-экрана.
// Запуск: node tools/kotomarh-multithread/build.js

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const VERSION = '1.1.0';
const ASM_VERSION = '9.7.1';
const ROOT = __dirname;
const REPO = path.resolve(ROOT, '..', '..');
const SRC = path.join(ROOT, 'src');
const LIB = path.join(ROOT, 'lib');
const BUILD = path.join(ROOT, 'build');
const CLASSES = path.join(BUILD, 'classes');
const OUT = path.join(REPO, 'src', 'main', 'assets', `KotomarhMultithread-${VERSION}.jar`);
const ASM_JARS = [
  path.join(LIB, `asm-${ASM_VERSION}.jar`),
  path.join(LIB, `asm-tree-${ASM_VERSION}.jar`),
];
const AdmZip = require(path.join(REPO, 'node_modules', 'adm-zip'));

function findJdkBin() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin'));
  candidates.push('C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.13.10002-hotspot\\bin');
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'javac.exe')) && fs.existsSync(path.join(dir, 'jar.exe'))) return dir;
  }
  throw new Error('Не найден JDK (javac.exe/jar.exe). Укажите JAVA_HOME.');
}

function walk(dir, ext, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

for (const jar of ASM_JARS) {
  if (!fs.existsSync(jar)) throw new Error(`Не найден ${jar}`);
}

const bin = findJdkBin();
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(CLASSES, { recursive: true });
const sources = walk(SRC, '.java');
execFileSync(path.join(bin, 'javac.exe'), ['--release', '8', '-encoding', 'UTF-8', '-Xlint:all', '-cp', ASM_JARS.join(path.delimiter), '-d', CLASSES, ...sources], { stdio: 'inherit' });

// Копируем классы ASM в общие classes (без module-info.class и META-INF).
for (const jarPath of ASM_JARS) {
  const zip = new AdmZip(jarPath);
  for (const entry of zip.getEntries()) {
    const name = entry.entryName.replace(/\\/g, '/');
    if (!name.endsWith('.class') || name === 'module-info.class' || name.startsWith('META-INF/')) continue;
    const dest = path.join(CLASSES, ...name.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
  }
}

const manifest = path.join(BUILD, 'MANIFEST.MF');
fs.writeFileSync(
  manifest,
  [
    'Manifest-Version: 1.0',
    'Premain-Class: kotomarh.multithread.Agent',
    'Agent-Class: kotomarh.multithread.Agent',
    'Can-Redefine-Classes: false',
    'Can-Retransform-Classes: false',
    `Implementation-Title: Kotomarh Multithread`,
    `Implementation-Version: ${VERSION}`,
    '',
  ].join('\r\n'),
  'utf8'
);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.rmSync(OUT, { force: true });
execFileSync(path.join(bin, 'jar.exe'), ['cfm', OUT, manifest, '-C', CLASSES, '.'], { stdio: 'inherit' });

// Внутрь агента кладём отдельный маленький jar только с фабрикой потоков:
// его агент добавляет в bootstrap-загрузчик, чтобы ForkJoinPool.common.threadFactory
// находился и на Java 8 (commonPool ищет фабрику через bootstrap).
const bootJar = new AdmZip();
const factoryPrefix = path.join(CLASSES, 'kotomarh', 'multithread');
for (const name of fs.readdirSync(factoryPrefix)) {
  if (!name.startsWith('PriorityForkJoinWorkerThreadFactory') || !name.endsWith('.class')) continue;
  bootJar.addLocalFile(path.join(factoryPrefix, name), 'kotomarh/multithread');
}
const mainJar = new AdmZip(OUT);
mainJar.addFile('META-INF/kotomarh/bootstrap.jar', bootJar.toBuffer());
mainJar.writeZip(OUT);
fs.rmSync(BUILD, { recursive: true, force: true });
console.log('Built', OUT, fs.statSync(OUT).size, 'bytes');
