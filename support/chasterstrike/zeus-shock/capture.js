'use strict';

// Playback-mix capture only. On Windows, loopback-capture opens the default
// render endpoint with AUDCLNT_STREAMFLAGS_LOOPBACK. On Linux it records the
// default PipeWire sink. This module never calls the per-process API, never
// opens cs2.exe, and never reads game memory.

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
    }
  };
}

module.exports = {
  loadLoopback,
  startSystemLoopback
};
