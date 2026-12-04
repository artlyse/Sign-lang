import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

/**
 * IP de esta computadora en la red Wi-Fi/LAN, para el QR de la conversación compartida.
 * Se pregunta al sistema por qué interfaz saldría hacia Internet (no envía nada), así se
 * evitan adaptadores virtuales como VirtualBox (192.168.56.x), VMware o WSL.
 */
function routedLanIp(): Promise<string> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4')
    const done = (ip: string) => {
      try { socket.close() } catch { /* ya cerrado */ }
      resolve(ip)
    }
    socket.on('error', () => done(''))
    try {
      socket.connect(53, '8.8.8.8', () => {
        try { done(socket.address().address) } catch { done('') }
      })
    } catch {
      done('')
    }
  })
}

function firstLanIp() {
  return Object.values(networkInterfaces()).flat().find(
    (iface) => iface?.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.'),
  )?.address ?? ''
}

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // VITE_CONVERSATION_LAN_IP en frontend/.env fuerza una IP concreta si la detección falla.
  const lanIp = env.VITE_CONVERSATION_LAN_IP || (await routedLanIp()) || firstLanIp()

  return {
    plugins: [react()],
    define: {
      'import.meta.env.VITE_CONVERSATION_LAN_IP': JSON.stringify(lanIp),
    },
    server: {
      // Escucha también en la red local para que el celular abra el QR de la conversación compartida.
      host: true,
      proxy: {
        '/api/conversation': {
          target: env.VITE_API_URL || 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      },
    },
  }
})
