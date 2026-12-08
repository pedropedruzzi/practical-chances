import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { coachPlugin } from './coach/plugin.ts';

// Stockfish multithreading needs SharedArrayBuffer, which browsers only expose
// to cross-origin isolated pages.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react(), tailwindcss(), coachPlugin({ repoRoot: path.resolve(import.meta.dirname, '../..') })],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  server: {
    headers: isolation,
    // Reachable through an ngrok tunnel (which adds a password wall); Vite rejects unknown hosts otherwise.
    allowedHosts: ['.ngrok-free.app', '.ngrok-free.dev', '.ngrok.app', '.ngrok.dev'],
  },
  preview: { headers: isolation },
  worker: { format: 'es' },
  optimizeDeps: {
    // onnxruntime-web resolves its WASM relative to its own module; keep it un-bundled.
    exclude: ['onnxruntime-web'],
  },
});
