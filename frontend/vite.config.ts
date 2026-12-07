import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const proxyTarget = env.VITE_API_PROXY_TARGET || 'http://localhost:3000'

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/docs': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: proxyTarget,
          changeOrigin: true,
          ws: true,
        },
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalizedId = id.replace(/\\/g, '/')
            if (!normalizedId.includes('/node_modules/')) return undefined
            if (
              /\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(
                normalizedId,
              )
            ) {
              return 'react-vendor'
            }
            if (/\/node_modules\/katex\//.test(normalizedId)) {
              return 'katex'
            }
            if (/\/node_modules\/(highlight\.js|lowlight)\//.test(normalizedId)) {
              return 'highlight'
            }
            if (
              /\/node_modules\/(react-markdown|remark-|rehype-|unified|micromark|mdast-|hast-|unist-|vfile|property-information|comma-separated-tokens|space-separated-tokens|devlop|decode-named-character-reference|character-entities|bail|trough|is-plain-obj|trim-lines|zwitch|longest-streak|markdown-table|ccount|escape-string-regexp|html-url-attributes|style-to-js|style-to-object|inline-style-parser)/.test(
                normalizedId,
              )
            ) {
              return 'markdown'
            }
            if (/\/node_modules\/lucide-react\//.test(normalizedId)) {
              return 'icons'
            }
            if (/\/node_modules\/axios\//.test(normalizedId)) {
              return 'http'
            }
            return undefined
          },
        },
      },
    },
  }
})
