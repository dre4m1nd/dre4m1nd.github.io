import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

// 作用：AUTO_SPLIT=0 时关掉自动代码分割，用于对比分包结果
const autoCodeSplitting = process.env.AUTO_SPLIT !== '0'

export default defineConfig({
  plugins: [
    // 作用：TanStack Router 插件要在 react() 之前，负责生成 routeTree.gen.ts
    tanstackRouter({ target: 'react', autoCodeSplitting }),
    react(),
  ],
})
