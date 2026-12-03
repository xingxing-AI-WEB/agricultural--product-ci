import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      // 仅在 VITE_USE_MOCK=false 时生效
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
      // 商品 / Banner / 专区封面等图片与小程序端共用一批文件，由后端提供
      '/assets': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
      // 运营端上传的图片（客服二维码等）落在 /uploads 下。
      // 缺这条代理时，本地开发环境的预览图一律断链，
      // 只有生产同源部署才正常，很容易被误判成上传失败。
      '/uploads': {
        target: 'http://localhost:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/echarts')) return 'echarts'
          if (id.includes('node_modules/element-plus')) return 'element'
          return undefined
        },
      },
    },
  },
})
