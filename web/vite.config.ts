import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import schemas from '../contracts/unified-account/schemas.json' with { type: 'json' }

export default defineConfig({
  plugins: [vue()],
  define: {
    __AUTH_PLATFORM_CAPABILITIES__: JSON.stringify(schemas.$defs.PlatformCapability.enum),
  },
  // The HTML URLs and the files served by Cloudflare Assets use the same path.
  base: '/',
  build: {
    outDir: 'dist',
    sourcemap: false,
    rolldownOptions: {
      output: {
        entryFileNames: 'auth-ui/assets/[name]-[hash:8].js',
        chunkFileNames: 'auth-ui/assets/[name]-[hash:8].js',
        assetFileNames: 'auth-ui/assets/[name]-[hash:8].[ext]',
        codeSplitting: {
          groups: [{
            name: 'console-shared',
            test: /\/shared\/(?:format\/(?:date|clipboard|role-label)|composables\/create-required-context)\.ts$/,
            includeDependenciesRecursively: false,
          }, {
            name: 'cursor-collection',
            test: /\/(?:shared\/api\/cursor-collection|features\/platform\/use-platform-task)\.ts$/,
            includeDependenciesRecursively: false,
          }],
        },
      },
    },
  },
  // This server is for UI-only iteration. Full same-origin cookie tests use root npm run dev on 8787.
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8787' } },
})
