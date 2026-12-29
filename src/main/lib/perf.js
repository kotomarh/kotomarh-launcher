'use strict';

/**
 * Аналитика производительности.
 *
 * Раз в секунду снимает нагрузку на процессор (os.cpus), память (os.freemem/totalmem)
 * и видеокарту NVIDIA (nvidia-smi: загрузка GPU, VRAM, температура, мощность).
 * Умеет вести запись сессии и сохранять её в userData/perf/recordings.
 * Состояние рассылается по шине: perf:state (сменился режим), perf:sample (новый замер),
 * perf:saved (запись сохранена).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const bus = require('./bus');
const settings = require('./settings');
const { readJson, writeJson, ensureDir, nowStamp } = require('./util');

const SAMPLE_MS = 1000;
const LIVE_MAX = 300; // последние 5 минут для графика в лаунчере
const REC_MAX = 21600; // до 6 часов записи при шаге 1 с
const GPU_RETRY_MS = 15000;
const GPU_FIELDS = ['name', 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw'];

const state = {
  live: false,
  overlay: false,
  overlayAuto: false,
  recording: false,
  startedAt: 0,
  recordStartedAt: 0,
  timer: null,
  liveSamples: [],
  recSamples: [],
  lastSample: null,
};

const gpu = {
  name: '',
  checkedAt: 0,
  lastError: '',
};
let lastGpu = null;
let gpuProc = null;
let gpuBuf = '';
let gpuRetryTimer = null;
let gpuNextRetryAt = 0;
let gpuGotData = false;
let cpuPrev = cpuSnapshot();

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function cpuSnapshot() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times || {};
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    idle += t.idle || 0;
  }
  return { idle, total };
}

function cpuPercent() {
  const now = cpuSnapshot();
  const dt = now.total - cpuPrev.total;
  const di = now.idle - cpuPrev.idle;
  cpuPrev = now;
  if (dt <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - di / dt) * 1000) / 10));
}

function systemInfo() {
  return {
    cpuModel: (os.cpus()[0]?.model || '').replace(/\s+/g, ' ').trim(),
    cores: os.cpus().length,
    ramTotalMb: Math.round(os.totalmem() / 1048576),
    platform: process.platform,
  };
}

// ---------- GPU (nvidia-smi) ----------
// Один долгоживущий процесс nvidia-smi --loop-ms=1000: строка раз в секунду без
// постоянного запуска новых процессов (запуск nvidia-smi каждую секунду заметно
// нагружал процессор и давал микро-рывки во время игры).

function gpuErrorText(err) {
  if (!err) return 'nvidia-smi недоступен';
  if (err.code === 'ENOENT') return 'nvidia-smi не найден';
  return 'nvidia-smi недоступен';
}

function parseGpuLine(line) {
  const p = line.split(',').map((s) => s.trim());
  const num = (s) => {
    const v = Number.parseFloat(String(s).replace(',', '.'));
    return Number.isFinite(v) ? v : null;
  };
  const util = num(p[1]);
  if (util == null) {
    gpu.lastError = 'видеокарта не сообщает загрузку GPU';
    if (!lastGpu || !lastGpu.available) lastGpu = { available: false };
    return;
  }
  gpuGotData = true;
  gpu.lastError = '';
  if (p[0]) gpu.name = p[0];
  lastGpu = {
    available: true,
    name: p[0] || gpu.name || '',
    util,
    memUsedMb: num(p[2]),
    memTotalMb: num(p[3]),
    tempC: num(p[4]),
    powerW: num(p[5]),
  };
}

function stopGpuStream() {
  if (gpuRetryTimer) { clearTimeout(gpuRetryTimer); gpuRetryTimer = null; }
  if (gpuProc) {
    const proc = gpuProc;
    gpuProc = null;
    try { proc.stdout && proc.stdout.removeAllListeners(); } catch {}
    try { proc.removeAllListeners(); } catch {}
    try { proc.kill(); } catch {}
  }
  gpuBuf = '';
}

function scheduleGpuRetry() {
  if (!state.live || gpuProc || gpuRetryTimer) return;
  const wait = Math.max(500, gpuNextRetryAt - Date.now());
  gpuRetryTimer = setTimeout(() => { gpuRetryTimer = null; startGpuStream(); }, wait);
  if (gpuRetryTimer.unref) gpuRetryTimer.unref();
}

function startGpuStream() {
  if (!state.live || gpuProc) return;
  if (Date.now() < gpuNextRetryAt) { scheduleGpuRetry(); return; }
  gpu.checkedAt = Date.now();
  gpuBuf = '';
  gpuGotData = false;
  let proc;
  try {
    proc = spawn(
      'nvidia-smi',
      [`--query-gpu=${GPU_FIELDS.join(',')}`, '--format=csv,noheader,nounits', '--loop-ms=1000'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
  } catch (err) {
    gpu.lastError = gpuErrorText(err);
    gpuNextRetryAt = Date.now() + GPU_RETRY_MS;
    scheduleGpuRetry();
    return;
  }
  gpuProc = proc;
  if (proc.stdout) {
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      if (gpuProc !== proc) return;
      gpuBuf += chunk;
      let idx;
      while ((idx = gpuBuf.indexOf('\n')) >= 0) {
        const line = gpuBuf.slice(0, idx).trim();
        gpuBuf = gpuBuf.slice(idx + 1);
        if (line) parseGpuLine(line);
      }
      if (gpuBuf.length > 4096) gpuBuf = '';
    });
  }
  proc.on('error', (err) => {
    if (gpuProc !== proc) return;
    gpuProc = null;
    gpu.lastError = gpuErrorText(err);
    if (!lastGpu || !lastGpu.available) lastGpu = { available: false };
    gpuNextRetryAt = Date.now() + GPU_RETRY_MS;
    scheduleGpuRetry();
  });
  proc.on('exit', () => {
    if (gpuProc !== proc) return;
    gpuProc = null;
    if (!state.live) return;
    if (!gpuGotData) {
      gpu.lastError = gpu.lastError || 'nvidia-smi не вернул данные';
      if (!lastGpu || !lastGpu.available) lastGpu = { available: false };
      gpuNextRetryAt = Date.now() + GPU_RETRY_MS;
    } else {
      // Поток неожиданно завершился — последние значения остаются, перезапускаем
      gpuNextRetryAt = Date.now() + 2500;
    }
    scheduleGpuRetry();
  });
}

// ---------- Замеры ----------

function gameRunning() {
  try {
    const st = require('./game').getStatus();
    return !!(st && (st.running || st.state === 'launching' || st.state === 'running'));
  } catch {
    return false;
  }
}

function gpuSnapshot() {
  if (lastGpu && lastGpu.available) {
    return {
      available: true,
      name: lastGpu.name || gpu.name || '',
      util: lastGpu.util,
      memUsedMb: lastGpu.memUsedMb,
      memTotalMb: lastGpu.memTotalMb,
      tempC: lastGpu.tempC,
      powerW: lastGpu.powerW,
    };
  }
  return { available: false, error: gpu.lastError || (state.live ? 'измерение…' : 'нет данных') };
}

function buildSample() {
  const cpu = cpuPercent();
  const ramTotalMb = Math.round(os.totalmem() / 1048576);
  const ramUsedMb = Math.round((os.totalmem() - os.freemem()) / 1048576);
  return {
    t: Date.now(),
    cpu,
    ramPct: ramTotalMb ? Math.round((ramUsedMb / ramTotalMb) * 1000) / 10 : null,
    ramUsedMb,
    ramTotalMb,
    gpu: gpuSnapshot(),
    gameRunning: gameRunning(),
  };
}

function tick() {
  if (!state.live) return;
  if (!state.overlay && !state.recording) {
    stopLiveInternal();
    return;
  }
  const sample = buildSample();
  state.lastSample = sample;
  state.liveSamples.push(sample);
  if (state.liveSamples.length > LIVE_MAX) state.liveSamples.splice(0, state.liveSamples.length - LIVE_MAX);
  if (state.recording) {
    state.recSamples.push(sample);
    if (state.recSamples.length > REC_MAX) state.recSamples.splice(0, state.recSamples.length - REC_MAX);
  }
  bus.emit('perf:sample', sampleEvent(sample));
}

function sampleEvent(sample) {
  return {
    sample,
    live: state.live,
    recording: state.recording,
    recordingElapsedMs: state.recording ? Math.max(0, Date.now() - state.recordStartedAt) : 0,
  };
}

function clearTimer() {
  if (state.timer) {
    clearTimeout(state.timer);
    clearInterval(state.timer);
    state.timer = null;
  }
}

function startLiveInternal() {
  if (state.live) return;
  state.live = true;
  state.startedAt = Date.now();
  state.liveSamples = [];
  state.lastSample = null;
  cpuPrev = cpuSnapshot();
  stopGpuStream();
  lastGpu = null;
  gpu.checkedAt = 0;
  gpu.lastError = '';
  gpuNextRetryAt = 0;
  startGpuStream();
  clearTimer();
  // Первый замер чуть раньше секунды — чтобы график и оверлей ожили сразу
  state.timer = setTimeout(() => {
    state.timer = null;
    if (!state.live) return;
    tick();
    if (!state.live) return;
    state.timer = setInterval(tick, SAMPLE_MS);
  }, 350);
}

function stopLiveInternal() {
  state.live = false;
  clearTimer();
  stopGpuStream();
  lastGpu = null;
  gpu.lastError = '';
  state.liveSamples = [];
  state.lastSample = null;
  state.startedAt = 0;
}

// ---------- Итоги и записи ----------

function avg(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
}

function round1(v) {
  return isNum(v) ? Math.round(v * 10) / 10 : null;
}

function summarize(samples, durationMs) {
  const list = Array.isArray(samples) ? samples : [];
  const cpu = list.map((s) => s.cpu).filter(isNum);
  const gpuSamples = list.filter((s) => s.gpu && s.gpu.available && isNum(s.gpu.util));
  const gpuVals = gpuSamples.map((s) => s.gpu.util);
  const temps = gpuSamples.map((s) => s.gpu.tempC).filter(isNum);
  const vrams = gpuSamples.map((s) => s.gpu.memUsedMb).filter(isNum);
  const rams = list.map((s) => s.ramPct).filter(isNum);
  const gameCount = list.filter((s) => s.gameRunning).length;
  const vramTotal = gpuSamples.map((s) => s.gpu.memTotalMb).find(isNum);
  return {
    sampleCount: list.length,
    durationMs: Math.max(0, Math.round(durationMs || 0)),
    cpuAvg: round1(avg(cpu)),
    cpuMax: cpu.length ? round1(Math.max(...cpu)) : null,
    cpuMin: cpu.length ? round1(Math.min(...cpu)) : null,
    gpuAvg: round1(avg(gpuVals)),
    gpuMax: gpuVals.length ? round1(Math.max(...gpuVals)) : null,
    gpuSamples: gpuVals.length,
    gpuTempMax: temps.length ? round1(Math.max(...temps)) : null,
    gpuTempAvg: round1(avg(temps)),
    vramMaxMb: vrams.length ? Math.round(Math.max(...vrams)) : null,
    vramTotalMb: isNum(vramTotal) ? Math.round(vramTotal) : null,
    ramAvgPct: round1(avg(rams)),
    ramMaxPct: rams.length ? round1(Math.max(...rams)) : null,
    gameShare: list.length ? Math.round((gameCount / list.length) * 100) : 0,
    startedAt: list.length ? list[0].t : null,
    endedAt: list.length ? list[list.length - 1].t : null,
  };
}

function recordingsDir() {
  return ensureDir(path.join(settings.getPaths().userData, 'perf', 'recordings'));
}

function recordIdValid(id) {
  return /^record-[0-9A-Za-z_-]+$/.test(String(id || ''));
}

function uniqueRecordId() {
  const base = `record-${nowStamp()}`;
  let id = base;
  let n = 2;
  while (fs.existsSync(path.join(recordingsDir(), id + '.json'))) {
    id = `${base}-${n}`;
    n++;
  }
  return id;
}

function listRecordings() {
  const dir = recordingsDir();
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => recordIdValid(f.replace(/\.json$/i, '')) && /\.json$/i.test(f));
  } catch {
    names = [];
  }
  for (const name of names) {
    const rec = readJson(path.join(dir, name), null);
    if (!rec || !rec.id || !rec.summary) continue;
    out.push({
      id: rec.id,
      createdAt: rec.createdAt || rec.endedAt || 0,
      durationMs: rec.durationMs || rec.summary.durationMs || 0,
      summary: rec.summary,
    });
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return out;
}

function getRecording(id) {
  if (!recordIdValid(id)) throw new Error('Некорректный идентификатор записи');
  const rec = readJson(path.join(recordingsDir(), id + '.json'), null);
  if (!rec) throw new Error('Запись не найдена');
  return rec;
}

function deleteRecording(id) {
  if (!recordIdValid(id)) throw new Error('Некорректный идентификатор записи');
  const file = path.join(recordingsDir(), id + '.json');
  if (!fs.existsSync(file)) throw new Error('Запись не найдена');
  fs.unlinkSync(file);
  return listRecordings();
}

// ---------- Состояние и управление ----------

function getStatus() {
  return {
    live: state.live,
    recording: state.recording,
    overlay: state.overlay,
    startedAt: state.startedAt,
    recordStartedAt: state.recordStartedAt,
    recordingElapsedMs: state.recording ? Math.max(0, Date.now() - state.recordStartedAt) : 0,
    liveSamples: state.liveSamples.slice(),
    recordSamples: state.recording ? state.recSamples.slice() : [],
    recordSummary: state.recording ? summarize(state.recSamples, Date.now() - state.recordStartedAt) : null,
    lastSample: state.lastSample,
    gpu: {
      available: !!(lastGpu && lastGpu.available),
      name: (lastGpu && lastGpu.name) || gpu.name || '',
      error: gpu.lastError || '',
      probing: !!(gpuProc && (!lastGpu || !lastGpu.available)),
    },
    system: systemInfo(),
  };
}

function emitState() {
  bus.emit('perf:state', getStatus());
}

function startRecording() {
  if (state.recording) return getStatus();
  if (!state.live) startLiveInternal();
  if (!state.overlay) {
    state.overlay = true;
    state.overlayAuto = true;
  }
  state.recording = true;
  state.recordStartedAt = Date.now();
  state.recSamples = [];
  emitState();
  return getStatus();
}

function stopRecording(opts = {}) {
  if (!state.recording) throw new Error('Запись не идёт');
  if (!state.recSamples.length && state.live) tick();
  const endedAt = Date.now();
  const startedAt = state.recordStartedAt || endedAt;
  const durationMs = Math.max(1000, endedAt - startedAt);
  const summary = summarize(state.recSamples, durationMs);
  const id = uniqueRecordId();
  const record = {
    id,
    createdAt: endedAt,
    startedAt,
    endedAt,
    durationMs,
    sampleIntervalMs: SAMPLE_MS,
    samples: state.recSamples.slice(),
    summary,
  };
  writeJson(path.join(recordingsDir(), id + '.json'), record);
  const saved = { id, createdAt: endedAt, durationMs, summary };

  state.recording = false;
  state.recordStartedAt = 0;
  state.recSamples = [];
  if (state.overlayAuto || opts.hideOverlay) {
    state.overlay = false;
    state.overlayAuto = false;
  }
  if (!state.overlay) stopLiveInternal();
  emitState();
  bus.emit('perf:saved', saved);
  return saved;
}

function setOverlay(on) {
  on = !!on;
  if (on) {
    state.overlayAuto = false;
    if (!state.overlay || !state.live) {
      state.overlay = true;
      if (!state.live) startLiveInternal();
      emitState();
    }
    return getStatus();
  }
  if (!state.overlay) return getStatus();
  state.overlay = false;
  state.overlayAuto = false;
  if (!state.recording) stopLiveInternal();
  emitState();
  return getStatus();
}

/** Аккуратно завершить всё при выходе из приложения (недописанная запись сохраняется). */
function shutdown() {
  try {
    if (state.recording) stopRecording({ hideOverlay: true });
  } catch {}
  state.overlay = false;
  state.overlayAuto = false;
  if (!state.recording) stopLiveInternal();
}

module.exports = {
  getStatus,
  startRecording,
  stopRecording,
  setOverlay,
  listRecordings,
  getRecording,
  deleteRecording,
  recordingsDir,
  summarize,
  shutdown,
};
