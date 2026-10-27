'use strict';

// Playback-mix capture only. Windows uses WASAPI loopback (loopback-capture's
// startSystemAudio). Linux records the default sink's monitor with pw-record
// or parec. This module never calls a per-process API, never opens cs2.exe,
// and never reads game memory.

const { spawn, spawnSync } = require('child_process');

function loadLoopback(loader) {
  const load = loader || (() => require('loopback-capture'));
  let mod;
  try {
    mod = load();
  } catch (error) {
    const wrapped = new Error('System loopback capture is not installed. From support/chasterstrike/zeus-shock run: npm install loopback-capture');
    wrapped.cause = error;
    throw wrapped;
  }
  const LoopbackCapture = mod.LoopbackCapture
    || (mod.default && mod.default.LoopbackCapture)
    || null;
  if (!LoopbackCapture) {
    throw new Error('loopback-capture did not export LoopbackCapture');
  }
  return LoopbackCapture;
}

function startSystemLoopback({ onChunk, loader }) {
  const LoopbackCapture = loadLoopback(loader);
  const capture = new LoopbackCapture();
  if (typeof capture.startSystemAudio !== 'function') {
    throw new Error('loopback-capture has no startSystemAudio(); refusing per-process capture');
  }
  capture.startSystemAudio((chunk) => {
    if (chunk && chunk.length) onChunk(chunk);
  });
  return {
    stop() {
      try { capture.stop(); } catch (_) { /* already stopped */ }
    },
    label: 'WASAPI loopback of the default playback device'
  };
}

function whichOnPath(name) {
  const command = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(command, [name], { encoding: 'utf8' });
  if (result.status !== 0) return '';
  return String(result.stdout || '').split(/\r?\n/).map((item) => item.trim()).find(Boolean) || '';
}

function linuxCaptureSpec(backend, lookup) {
  const find = lookup || whichOnPath;
  const wantPipewire = backend === 'pipewire' || backend === 'auto' || !backend;
  const wantPulse = backend === 'pulse' || backend === 'auto' || !backend;
  if (wantPipewire) {
    const pw = find('pw-record');
    if (pw) {
      return {
        backend: 'pipewire',
        command: pw,
        args: ['--target', '@DEFAULT_MONITOR@', '--format', 's16', '--rate', '48000', '--channels', '2', '-'],
        label: 'PipeWire default sink monitor (pw-record)'
      };
    }
    if (backend === 'pipewire') {
      throw new Error('PipeWire capture was requested, but pw-record is not on PATH.');
    }
  }
  if (wantPulse) {
    const parec = find('parec');
    if (parec) {
      return {
        backend: 'pulse',
        command: parec,
        args: ['--device=@DEFAULT_MONITOR@', '--format=s16le', '--rate=48000', '--channels=2'],
        label: 'PulseAudio default sink monitor (parec)'
      };
    }
    if (backend === 'pulse') {
      throw new Error('PulseAudio capture was requested, but parec is not on PATH.');
    }
  }
  throw new Error('No Linux playback monitor found. Install PipeWire (pw-record) or PulseAudio (parec). Neither command is on PATH.');
}

function startLinuxCapture({ onChunk, which, spawnImpl, backend }) {
  const spec = linuxCaptureSpec(backend || 'auto', which);
  const launch = spawnImpl || spawn;
  const child = launch(spec.command, spec.args, { stdio: ['ignore', 'pipe', 'pipe'] });
  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      if (chunk && chunk.length) onChunk(chunk);
    });
  }
  if (child.stderr) child.stderr.on('data', () => {});
  if (typeof child.on === 'function') child.on('error', () => {});
  return {
    stop() {
      try { child.kill('SIGTERM'); } catch (_) { /* already stopped */ }
    },
    label: spec.label,
    command: spec.command,
    args: spec.args
  };
}

function startPlaybackCapture({ platform, backend, onChunk, loader, which, spawnImpl }) {
  const osName = platform || process.platform;
  const choice = String(backend || 'auto').trim().toLowerCase() || 'auto';
  if (choice === 'wasapi' || (choice === 'auto' && osName === 'win32')) {
    return startSystemLoopback({ onChunk, loader });
  }
  if (choice === 'pipewire' || choice === 'pulse' || (choice === 'auto' && osName === 'linux')) {
    return startLinuxCapture({
      onChunk,
      which,
      spawnImpl,
      backend: choice === 'auto' ? 'auto' : choice
    });
  }
  throw new Error('Playback capture supports Windows (WASAPI loopback) and Linux (PipeWire pw-record or PulseAudio parec).');
}

module.exports = {
  linuxCaptureSpec,
  loadLoopback,
  startLinuxCapture,
  startPlaybackCapture,
  startSystemLoopback
};
