import { networkInterfaces } from 'node:os'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const lan = Object.values(networkInterfaces()).flat().find(
    (iface) => iface?.family === 'IPv4' && !iface.internal,
  )

  return {
    plugins: [react()],
    define: {
      'import.meta.env.VITE_CONVERSATION_LAN_IP': JSON.stringify(lan?.address ?? ''),
    },
    server: {
      proxy: {
        '/api/conversation': {
          target: env.VITE_API_URL || 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      },
    },
  }
})
