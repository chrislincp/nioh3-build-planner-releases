import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    // Cargo can lock executables during a Windows build, which stops Vite's watcher.
    watch: { ignored: ['**/target/**'] },
  },
});
