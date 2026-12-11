import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

/** One id per production build; the scanner compares it with /version.json to spot a redeploy. */
const BUILD_ID = new Date().toISOString();

function versionFile(): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ build: BUILD_ID }),
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [react(), versionFile()],
  define: {
    // 'dev' turns the update check and the service worker off under `vite dev`.
    __BUILD_ID__: JSON.stringify(command === 'build' ? BUILD_ID : 'dev'),
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        ticket: resolve(__dirname, 'ticket.html'),
        admin: resolve(__dirname, 'admin.html'),
        manage: resolve(__dirname, 'manage.html'),
      },
    },
  },
}));
