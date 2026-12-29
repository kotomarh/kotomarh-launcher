'use strict';

/* Kotomarh Launcher — оверлей аналитики (левый верхний угол экрана, поверх игры) */

(() => {
  const api = window.api;
  const $ = (sel) => document.querySelector(sel);

  const hud = $('#hud');
  const hudState = $('#hudState');
  const hudTime = $('#hudTime');
  const hudRec = $('#hudRec');
  const hudClose = $('#hudClose');
  const hudCpu = $('#hudCpu');
  const hudGpu = $('#hudGpu');
  const hudCpuBar = $('#hudCpuBar');
  const hudGpuBar = $('#hudGpuBar');
  const hudCpuExtra = $('#hudCpuExtra');
  const hudGpuExtra = $('#hudGpuExtra');
  const hudGpuMetric = $('#hudGpuMetric');
  const hudCpuSparkPath = $('#hudCpuSparkPath');
  const hudGpuSparkPath = $('#hudGpuSparkPath');
  const hudMem = $('#hudMem');
  const hudVram = $('#hudVram');
  const hudGame = $('#hudGame');

  const MAX_POINTS = 36;
  const state = {
    live: false,
    recording: false,
    elapsedMs: 0,
    cores: 0,
    sparks: { cpu: [], gpu: [] },
  };

  const clampPct = (v) => Math.max(0, Math.min(100, Number(v) || 0));

  function fmtElapsed(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function pushSpark(key, value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    const arr = state.sparks[key];
    arr.push(value);
    if (arr.length > MAX_POINTS) arr.splice(0, arr.length - MAX_POINTS);
  }

  function sparkPath(vals) {
    if (!vals.length) return '';
    const W = 96;
    const H = 26;
    const pad = 2.5;
    const n = vals.length;
    const y = (v) => H - pad - (clampPct(v) / 100) * (H - pad * 2);
    if (n === 1) {
      const yy = y(vals[0]).toFixed(1);
      return `M0 ${yy} L${W} ${yy}`;
    }
    return vals
      .map((v, i) => {
        const x = (W * i) / (n - 1);
        return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y(v).toFixed(1)}`;
      })
      .join(' ');
  }

  function drawSparks() {
    hudCpuSparkPath.setAttribute('d', sparkPath(state.sparks.cpu));
    hudGpuSparkPath.setAttribute('d', sparkPath(state.sparks.gpu));
  }

  function renderHead() {
    hud.classList.toggle('live', state.live);
    hud.classList.toggle('recording', state.recording);
    hudState.textContent = state.recording ? 'Запись' : 'Мониторинг';
    hudTime.textContent = fmtElapsed(state.elapsedMs);
    hudTime.style.display = state.recording ? '' : 'none';
    hudRec.title = state.recording ? 'Остановить запись' : 'Начать запись';
    hudRec.innerHTML = state.recording
      ? '<svg viewBox="0 0 24 24" class="ic"><rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor" stroke="none"/></svg>'
      : '<svg viewBox="0 0 24 24" class="ic"><circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/></svg>';
  }

  function applySample(s, collect = true) {
    if (!s) return;

    // CPU
    const cpu = typeof s.cpu === 'number' ? s.cpu : null;
    if (collect) pushSpark('cpu', cpu);
    hudCpu.innerHTML = cpu == null ? '—' : `${Math.round(cpu)}<small>%</small>`;
    hudCpuBar.style.width = `${clampPct(cpu)}%`;
    hudCpuBar.classList.toggle('hot', cpu != null && cpu >= 85);
    hudCpuExtra.textContent = state.cores ? `${state.cores} потоков` : '';

    // GPU
    const g = s.gpu || {};
    const gpuOk = !!(g.available && typeof g.util === 'number');
    if (collect) pushSpark('gpu', gpuOk ? g.util : null);
    hudGpu.innerHTML = gpuOk ? `${Math.round(g.util)}<small>%</small>` : '—';
    hudGpuBar.style.width = gpuOk ? `${clampPct(g.util)}%` : '0%';
    hudGpuBar.classList.toggle('hot', gpuOk && g.util >= 90);
    hudGpuExtra.textContent = gpuOk
      ? typeof g.tempC === 'number'
        ? `${Math.round(g.tempC)}°C`
        : ''
      : 'н/д';
    hudGpuMetric.title = gpuOk ? g.name || '' : `${g.error || 'нет данных nvidia-smi'} — нагрузка GPU доступна только для видеокарт NVIDIA`;

    // Нижняя строка
    hudMem.textContent = typeof s.ramPct === 'number' ? `ОЗУ ${Math.round(s.ramPct)}%` : 'ОЗУ —';
    if (gpuOk && typeof g.memUsedMb === 'number' && typeof g.memTotalMb === 'number' && g.memTotalMb > 0) {
      hudVram.textContent = `VRAM ${(g.memUsedMb / 1024).toFixed(1)}/${(g.memTotalMb / 1024).toFixed(1)} ГБ`;
    } else {
      hudVram.textContent = 'VRAM —';
    }
    hudGame.textContent = s.gameRunning ? 'Игра запущена' : 'Игра не запущена';
    hudGame.classList.toggle('on', !!s.gameRunning);

    drawSparks();
  }

  // Пока окно скрыто, не трогаем DOM: копим последнее состояние и рисуем при показе.
  let pendingState = null;
  let pendingSample = null;

  function applyState(st) {
    if (!st) return;
    if (document.hidden) { pendingState = st; return; }
    pendingState = null;
    const wasLive = state.live;
    state.live = !!st.live;
    state.recording = !!st.recording;
    state.elapsedMs = st.recordingElapsedMs || 0;
    if (st.system && st.system.cores) state.cores = st.system.cores;

    if (!state.live) {
      pendingSample = null;
      state.sparks.cpu = [];
      state.sparks.gpu = [];
      drawSparks();
    } else if (!wasLive && Array.isArray(st.liveSamples)) {
      state.sparks.cpu = [];
      state.sparks.gpu = [];
      for (const s of st.liveSamples.slice(-MAX_POINTS)) {
        pushSpark('cpu', s.cpu);
        if (s.gpu && s.gpu.available) pushSpark('gpu', s.gpu.util);
      }
      const last = st.lastSample || st.liveSamples[st.liveSamples.length - 1];
      if (last) applySample(last, false);
      drawSparks();
    }
    renderHead();
  }

  function onSample(evt) {
    if (!evt || !evt.sample) return;
    if (document.hidden) { pendingSample = evt; return; }
    if (evt.live !== undefined) state.live = !!evt.live;
    if (evt.recording !== undefined) state.recording = !!evt.recording;
    if (evt.recordingElapsedMs !== undefined) state.elapsedMs = evt.recordingElapsedMs;
    applySample(evt.sample);
    renderHead();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (pendingState) { applyState(pendingState); pendingState = null; }
    if (pendingSample) { onSample(pendingSample); pendingSample = null; }
  });

  // Клики по оверлею: окно «прозрачно» для мыши везде, кроме кнопок
  let interactive = false;
  function setInteractive(on) {
    if (on === interactive) return;
    interactive = on;
    try { api.perf.overlayInteractive(on).catch(() => {}); } catch {}
  }
  window.addEventListener('mousemove', (e) => {
    const hot = !!(e.target && e.target.closest && e.target.closest('.ov-interactive'));
    setInteractive(hot);
  });
  document.addEventListener('mouseleave', () => setInteractive(false));
  window.addEventListener('blur', () => setInteractive(false));

  hudRec.addEventListener('click', async () => {
    try {
      if (state.recording) await api.perf.stopRecord();
      else await api.perf.startRecord();
    } catch (e) {
      // Тихо: состояние всё равно придёт по perf:state
    }
  });

  hudClose.addEventListener('click', async () => {
    try { await api.perf.setOverlay(false); } catch {}
  });

  api.on('perf:sample', onSample);
  api.on('perf:state', applyState);

  (async () => {
    try {
      const st = await api.perf.status();
      applyState(st);
    } catch {
      renderHead();
    }
  })();
})();
