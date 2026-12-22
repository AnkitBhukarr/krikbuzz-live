import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = `localhost:${process.env.PORT || 8080}`;

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    proxy: {
      '/api': `http://${server}`,
      '/ws': { target: `ws://${server}`, ws: true },
    },
  },
});
