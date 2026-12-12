import { defineConfig, loadEnv } from 'vite';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    // 默认根路径；GitHub Pages 子路径用 BASE_PATH=/repo/ 覆盖
    base: process.env.BASE_PATH || '/',

    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'src'),
      },
    },

    // 构建期常量替换：值必须自己 JSON.stringify
    define: {
      __BUILD_CHANNEL__: JSON.stringify(env.VITE_CHANNEL || 'unknown'),
    },

    server: {
      port: 5173,
      strictPort: true,
      // 只在 dev server 生效；生产要靠 Nginx/网关
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8787',
          changeOrigin: true,
          rewrite: p => p.replace(/^\/api/, ''),
        },
      },
    },

    build: {
      outDir: 'dist',
      assetsInlineLimit: 1024,
      // Vite 8: rollupOptions 改名为 rolldownOptions
      rolldownOptions: {
        output: {
          // Vite 8: object 形式的 manualChunks 已移除
          codeSplitting: {
            groups: [
              { name: 'vendor', test: /[\\/]vendor[\\/]/ },
            ],
          },
        },
      },
    },
  };
});
