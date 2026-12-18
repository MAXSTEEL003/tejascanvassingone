import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {isPreviewEnvironment, resolvePreviewFirebaseConfigFromEnv} from './src/utils/previewIsolation';

export default defineConfig({
  define: {
    'import.meta.env.VERCEL_ENV': JSON.stringify(process.env.VERCEL_ENV || ''),
    'import.meta.env.FORCE_PREVIEW_ISOLATION': JSON.stringify(process.env.FORCE_PREVIEW_ISOLATION || ''),
    ...(process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1' && process.env.VITE_FIREBASE_AUTH_EMULATOR_HOST
      ? { 'import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST': JSON.stringify(process.env.VITE_FIREBASE_AUTH_EMULATOR_HOST) }
      : {}),
    ...(process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1' && process.env.VITE_FIRESTORE_EMULATOR_HOST
      ? { 'import.meta.env.VITE_FIRESTORE_EMULATOR_HOST': JSON.stringify(process.env.VITE_FIRESTORE_EMULATOR_HOST) }
      : {}),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'preview-isolation-build-guard',
      configResolved() {
        if (isPreviewEnvironment(process.env)) {
          // Fails the Vercel Preview build immediately if staging Firebase env vars are missing
          // or point to Production ("tejascanavssingstore").
          resolvePreviewFirebaseConfigFromEnv(process.env);
        }
      },
    },
  ],
  resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) {
                return 'vendor-icons';
              }
              if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom)[\\/]/.test(id)) {
                return 'vendor-react';
              }
              if (id.includes('firebase')) {
                return 'vendor-firebase';
              }
              if (id.includes('three')) {
                return 'vendor-three';
              }
              if (id.includes('xlsx')) {
                return 'vendor-xlsx';
              }
              if (id.includes('jspdf') || id.includes('html2canvas')) {
                return 'vendor-pdf';
              }
              if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) {
                return 'vendor-charts';
              }
              if (id.includes('motion') || id.includes('framer-motion') || id.includes('gsap')) {
                return 'vendor-animation';
              }
            }
          },
        },
      },
    },
    server: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      },
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
});
