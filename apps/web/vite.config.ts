import { execSync } from 'node:child_process'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, type PluginOption } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

import tailwindcss from '@tailwindcss/vite';

/** Build id published to version.json so running pages can detect newer deploys. */
function resolveBuildId(): string {
  let commit = '';
  try {
    commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    // Git metadata may be unavailable (e.g. shallow CI export); fall back to a timestamp id.
  }
  const date = new Date().toISOString().slice(0, 10);
  return `${date}.${commit || Date.now().toString(36)}`;
}

/** Emits dist/version.json and defines __APP_BUILD_ID__ for runtime update checks. */
function appVersionPlugin(): PluginOption {
  const buildId = resolveBuildId();
  return {
    name: 'app-version-meta',
    config() {
      return { define: { __APP_BUILD_ID__: JSON.stringify(buildId) } };
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ id: buildId, builtAt: new Date().toISOString() }, null, 2)}\n`,
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  const plugins: PluginOption[] = [vue(), tailwindcss(), appVersionPlugin()]

  if (command === 'serve') {
    plugins.splice(1, 0, vueDevTools())
  }

  return {
    base: '/leafer-flow/',
    plugins,
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return
            if (id.includes('vue')) return 'vendor-vue'
            if (id.includes('dagre') || id.includes('graphlib')) return 'vendor-graph'
            if (id.includes('marked')) return 'vendor-markdown'
            if (id.includes('leafer-x-')) return 'vendor-leafer-plugins'
            if (id.includes('leafer') || id.includes('@leafer')) return 'vendor-leafer'
            return 'vendor'
          },
        },
      },
    },
    resolve: {
      dedupe: ['vue', 'leafer', 'leafer-ui'],
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url))
      },
    },
  }
})
