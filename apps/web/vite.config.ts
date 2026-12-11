import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const sharedSrc = fileURLToPath(new URL('../../packages/shared/src', import.meta.url));
/** 后端端口在本机可能被别人占用（默认 3000），用环境变量指到实际在跑的那个 */
const apiTarget = process.env.VITE_API_TARGET ?? 'http://127.0.0.1:3000';

export default defineConfig(() => ({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@photo/shared': sharedSrc,
    },
  },
  build: {
    /**
     * 动效库（motion-v + gsap）单独成 chunk：
     * 它们首屏就要用到，但几乎不随业务代码变，拆出来能让业务 chunk 的缓存更持久。
     */
    rollupOptions: {
      output: {
        manualChunks: {
          motion: ['motion-v', 'gsap'],
        },
      },
    },
  },
  server: {
    port: 5173,
    /**
     * Windows 上必须忽略编辑器的「原子写」临时目录（同 admin）。
     * 编辑器保存时的 `.Xxx.vue.<pid>.<uuid>.tmpdir/` 会被 chokidar 盯上，
     * 目录消失时抛 EBUSY 直接打死 dev server。
     */
    watch: {
      ignored: ['**/*.tmpdir/**', '**/.*.tmp', '**/.git/**'],
    },
    // 生产由 Nginx 直接从磁盘提供 /uploads/，本地 dev 没有这层，
    // 需要把 /uploads 一并代理到后端，否则上传的图片在页面上全部裂图。
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
      '/uploads': { target: apiTarget, changeOrigin: true },
    },
  },
}));
