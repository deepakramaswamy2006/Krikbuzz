import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, '');
  const apiPort = process.env.PORT || env.PORT || '5001';
  const webPort = Number(process.env.WEB_PORT || env.WEB_PORT || '5173');
  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: webPort,
      strictPort: true,
      proxy: {
        '/api': `http://127.0.0.1:${apiPort}`,
        '/ws': {
          target: `http://127.0.0.1:${apiPort}`,
          ws: true,
        },
      },
    },
  };
});
