import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

/**
 * 后端地址。默认 3000，可用 `VITE_API_TARGET=http://127.0.0.1:3001` 覆盖：
 * 本机 3000 常被其他项目占用，改环境变量即可，不必改代码。
 */
const apiTarget = process.env.VITE_API_TARGET || 'http://127.0.0.1:3000';

export default defineConfig(() => ({
  // 后台挂载在「站点根 + /admin/」子路径（域名或 IP 都一样），资源与路由都以此为 base
  base: '/admin/',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@photo/shared': fileURLToPath(new URL('../../packages/shared/src', import.meta.url)),
    },
  },
  server: {
    port: 5174,
    /**
     * Windows 上必须忽略编辑器的「原子写」临时目录。
     *
     * 很多编辑器保存文件时先写 `.Xxx.vue.<pid>.<uuid>.tmpdir/Xxx.vue.tmp` 再改名覆盖，
     * chokidar 会去 watch 这个瞬间存在的目录，等它被删掉时抛
     * `EBUSY: resource busy or locked, watch '...tmpdir\...tmp'` 直接把 dev server 打死。
     * 表现就是「改一次 .vue，后台就崩一次」，必须从 watcher 层面排除。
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
