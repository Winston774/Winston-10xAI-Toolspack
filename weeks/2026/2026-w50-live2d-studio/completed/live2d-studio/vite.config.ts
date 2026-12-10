import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5273,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5274',
        changeOrigin: true,
      },
      '/projects': {
        target: 'http://127.0.0.1:5274',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:5274',
        ws: true,
      },
    },
  },
});
