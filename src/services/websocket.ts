import { config, RENDER_WS_URL } from './config'
import type { GpsDevice, GpsAlert } from '@/types/gps'

type DeviceUpdateCallback = (deviceId: string, data: GpsDevice) => void
type AlertCallback = (alert: GpsAlert) => void
type OtaCallback = (data: any) => void
type ConnectCallback = () => void

class RealtimeGpsService {
  private ws: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private deviceCallbacks: Set<DeviceUpdateCallback> = new Set()
  private alertCallbacks: Set<AlertCallback> = new Set()
  private otaCallbacks: Set<OtaCallback> = new Set()
  private connectCallbacks: Set<ConnectCallback> = new Set()
  private isConnected = false
  private useRemoteFallback = false

  constructor() {
    this.connect()
  }

  private connect() {
    if (typeof window === 'undefined') return

    try {
      const wsUrl = this.useRemoteFallback ? RENDER_WS_URL : config.wsUrl
      let openedThisAttempt = false
      this.ws = new WebSocket(wsUrl)

      this.ws.onopen = () => {
        openedThisAttempt = true
        this.isConnected = true
        console.log(`[WebSocket] Connected to GPS Telemetry Server: ${wsUrl}`)
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer)
          this.reconnectTimer = null
        }
        this.connectCallbacks.forEach((cb) => cb())
      }

      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data)
          if (msg.event === 'device_update' && msg.data) {
            const { deviceId, data } = msg.data
            this.deviceCallbacks.forEach((cb) => cb(deviceId, data))
          } else if (msg.event === 'alert' && msg.data) {
            this.alertCallbacks.forEach((cb) => cb(msg.data))
          } else if ((msg.event === 'ota_ack' || msg.event === 'ota_dispatch') && msg.data) {
            this.otaCallbacks.forEach((cb) => cb({ event: msg.event, ...msg.data }))
          }
        } catch {
          // ignore non-json messages
        }
      }

      this.ws.onclose = () => {
        this.isConnected = false
        this.ws = null
        // If local ws://localhost:3001/ws failed before opening, fall back to Render WebSocket
        if (!openedThisAttempt && config.wsUrl.includes('localhost') && !this.useRemoteFallback) {
          this.useRemoteFallback = true
        }
        if (!this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null
            this.connect()
          }, 3000)
        }
      }

      this.ws.onerror = () => {
        if (this.ws) {
          this.ws.close()
        }
      }
    } catch {
      // Backend offline, fallback to graceful polling
    }
  }

  public subscribeToConnection(callback: ConnectCallback): () => void {
    this.connectCallbacks.add(callback)
    return () => {
      this.connectCallbacks.delete(callback)
    }
  }

  public subscribeToDeviceUpdates(callback: DeviceUpdateCallback): () => void {
    this.deviceCallbacks.add(callback)
    return () => {
      this.deviceCallbacks.delete(callback)
    }
  }

  public subscribeToAlerts(callback: AlertCallback): () => void {
    this.alertCallbacks.add(callback)
    return () => {
      this.alertCallbacks.delete(callback)
    }
  }

  public subscribeToOta(callback: OtaCallback): () => void {
    this.otaCallbacks.add(callback)
    return () => {
      this.otaCallbacks.delete(callback)
    }
  }

  public getStatus() {
    return {
      connected: this.isConnected,
      wsUrl: config.wsUrl,
    }
  }

  public disconnect() {
    this.deviceCallbacks.clear()
    this.alertCallbacks.clear()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
  }
}

export const realtimeGpsService = new RealtimeGpsService()
