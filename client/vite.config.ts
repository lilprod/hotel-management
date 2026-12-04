import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: `http://localhost:${process.env['API_PORT'] ?? 4000}`, changeOrigin: true },
      '/socket.io': {
        target: `http://localhost:${process.env['API_PORT'] ?? 4000}`,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': { target: `http://localhost:${process.env['API_PORT'] ?? 4000}`, changeOrigin: true },
      '/socket.io': {
        target: `http://localhost:${process.env['API_PORT'] ?? 4000}`,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // Ant Design forms are slow to render while the whole monorepo tests in parallel (turbo).
    testTimeout: 20_000,
    server: { deps: { inline: [/antd/, /@ant-design/, /@hm\/ui/] } },
  },
});
