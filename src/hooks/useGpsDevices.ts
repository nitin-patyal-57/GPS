import { useState, useEffect, useCallback } from 'react'
import type { GpsDevice, GpsAlert, LocationHistoryEntry } from '@/types/gps'
import {
  gpsService,
  isIgnoredDevice,
  getDeletedDeviceIds,
  getCustomDevicesFromStorage,
} from '@/services/gpsService'
import { realtimeGpsService } from '@/services/websocket'
import { useRefresh } from '@/context/RefreshContext'

export function useGpsDevices() {
  const [devices, setDevices] = useState<GpsDevice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { refreshCount } = useRefresh()

  const fetchDevices = useCallback(async () => {
    try {
      const data = await gpsService.getDevices()
      const deleted = getDeletedDeviceIds()
      const clean = data.filter(
        (d) => d && d.deviceId && !isIgnoredDevice(d.deviceId) && !deleted.has(d.deviceId)
      )
      setDevices((prev) => {
        if (prev.length === 0) return clean
        // Preserve fresher in-memory WebSocket updates instead of letting an older fetch overwrite them
        const prevMap = new Map(prev.map((d) => [d.deviceId, d]))
        const merged = clean.map((serverDev) => {
          const existing = prevMap.get(serverDev.deviceId)
          if (!existing) return serverDev
          const existingMs = new Date(existing.lastSeen || 0).getTime()
          const serverMs = new Date(serverDev.lastSeen || 0).getTime()
          return existingMs > serverMs ? existing : serverDev
        })
        merged.sort((a, b) => new Date(b.lastSeen || 0).getTime() - new Date(a.lastSeen || 0).getTime())
        return merged
      })
      setError(null)
    } catch (err: any) {
      setError(err.message || 'Failed to load GPS devices')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchDevices()
  }, [fetchDevices, refreshCount])

  // Real-time WebSocket updates + resilient polling fallback
  useEffect(() => {
    const unsubscribe = realtimeGpsService.subscribeToDeviceUpdates((deviceId, updatedDevice) => {
      // Strictly ignore decommissioned demo devices and user-deleted devices
      if (!deviceId || isIgnoredDevice(deviceId)) return
      const deleted = getDeletedDeviceIds()
      if (deleted.has(deviceId)) return

      setDevices((prev) => {
        // Strip out any ignored/soundbox devices or deleted items
        const cleanPrev = prev.filter(
          (d) => d && d.deviceId && !isIgnoredDevice(d.deviceId) && !deleted.has(d.deviceId)
        )
        const index = cleanPrev.findIndex((d) => d.deviceId === deviceId)
        let next: GpsDevice[]
        if (index >= 0) {
          next = [...cleanPrev]
          next[index] = { ...next[index], ...updatedDevice }
        } else {
          // Auto-add any incoming active tracker that is not ignored or deleted
          next = [updatedDevice, ...cleanPrev]
        }
        // Keep active transmitting devices at the top
        next.sort((a, b) => new Date(b.lastSeen || 0).getTime() - new Date(a.lastSeen || 0).getTime())
        return next
      })
    })

    const unsubscribeConnect = realtimeGpsService.subscribeToConnection(() => {
      fetchDevices()
    })

    const pollInterval = setInterval(() => {
      if (!realtimeGpsService.getStatus().connected) {
        fetchDevices()
      }
    }, 4000)

    return () => {
      unsubscribe()
      unsubscribeConnect()
      clearInterval(pollInterval)
    }
  }, [fetchDevices])

  const addDevice = useCallback(
    async (params: { imei: string; deviceName?: string; modelId?: string }) => {
      const newDev = await gpsService.addDevice(params)
      setDevices((prev) => {
        const deleted = getDeletedDeviceIds()
        const cleanPrev = prev.filter(
          (d) => d && d.deviceId && !isIgnoredDevice(d.deviceId) && !deleted.has(d.deviceId)
        )
        const existing = cleanPrev.findIndex((d) => d.deviceId === newDev.deviceId)
        if (existing >= 0) {
          const next = [...cleanPrev]
          next[existing] = newDev
          return next
        }
        return [newDev, ...cleanPrev]
      })
      return newDev
    },
    []
  )

  const deleteDevice = useCallback(async (deviceId: string) => {
    await gpsService.deleteDevice(deviceId)
    setDevices((prev) => prev.filter((d) => d.deviceId !== deviceId))
    return true
  }, [])

  return { devices, loading, error, refetch: fetchDevices, addDevice, deleteDevice }
}

export function useGpsDevice(deviceId: string) {
  const [device, setDevice] = useState<GpsDevice | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { refreshCount } = useRefresh()

  const fetchDevice = useCallback(async () => {
    if (!deviceId || isIgnoredDevice(deviceId) || getDeletedDeviceIds().has(deviceId)) {
      setDevice(null)
      setError(`Device ${deviceId} not found`)
      setLoading(false)
      return
    }

    try {
      const data = await gpsService.getDeviceById(deviceId)
      if (data && !isIgnoredDevice(data.deviceId)) {
        setDevice(data)
        setError(null)
      } else {
        setError(`Device ${deviceId} not found`)
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch device')
    } finally {
      setLoading(false)
    }
  }, [deviceId])

  useEffect(() => {
    fetchDevice()
  }, [fetchDevice, refreshCount])

  // Real-time device update + resilient polling fallback
  useEffect(() => {
    if (!deviceId || isIgnoredDevice(deviceId)) return
    const unsubscribe = realtimeGpsService.subscribeToDeviceUpdates((id, updatedDevice) => {
      if (id === deviceId && !getDeletedDeviceIds().has(id)) {
        setDevice((prev) => (prev ? { ...prev, ...updatedDevice } : updatedDevice))
      }
    })
    const unsubscribeConnect = realtimeGpsService.subscribeToConnection(() => {
      fetchDevice()
    })
    const pollInterval = setInterval(() => {
      if (!realtimeGpsService.getStatus().connected) {
        fetchDevice()
      }
    }, 4000)
    return () => {
      unsubscribe()
      unsubscribeConnect()
      clearInterval(pollInterval)
    }
  }, [deviceId, fetchDevice])

  return { device, loading, error, refetch: fetchDevice }
}

export function useLocationHistory(deviceId: string, from?: string, to?: string) {
  const [history, setHistory] = useState<LocationHistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchHistory = useCallback(async () => {
    if (!deviceId || isIgnoredDevice(deviceId) || getDeletedDeviceIds().has(deviceId)) {
      setHistory([])
      return
    }
    setLoading(true)
    try {
      const data = await gpsService.getLocationHistory(deviceId, from, to)
      setHistory(data)
      setError(null)
    } catch (err: any) {
      setError(err.message || 'Failed to fetch location history')
    } finally {
      setLoading(false)
    }
  }, [deviceId, from, to])

  useEffect(() => {
    fetchHistory()
  }, [fetchHistory])

  return { history, loading, error, refetch: fetchHistory }
}

export function useGpsAlerts() {
  const [alerts, setAlerts] = useState<GpsAlert[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { refreshCount } = useRefresh()

  const fetchAlerts = useCallback(async () => {
    try {
      const data = await gpsService.getAlerts()
      const deleted = getDeletedDeviceIds()
      setAlerts(data.filter((a) => !isIgnoredDevice(a.deviceId) && !deleted.has(a.deviceId)))
      setError(null)
    } catch (err: any) {
      setError(err.message || 'Failed to load alerts')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchAlerts()
  }, [fetchAlerts, refreshCount])

  useEffect(() => {
    const unsubscribe = realtimeGpsService.subscribeToAlerts((alert) => {
      if (isIgnoredDevice(alert.deviceId) || getDeletedDeviceIds().has(alert.deviceId)) return
      setAlerts((prev) => [alert, ...prev.filter((a) => a.id !== alert.id)])
    })
    return () => unsubscribe()
  }, [])

  const acknowledgeAlert = useCallback(async (alertId: string) => {
    const ok = await gpsService.acknowledgeAlert(alertId)
    if (ok) {
      setAlerts((prev) =>
        prev.map((a) => (a.id === alertId ? { ...a, acknowledged: true } : a))
      )
    }
  }, [])

  const acknowledgeAllAlerts = useCallback(async () => {
    setAlerts((prev) => prev.map((a) => ({ ...a, acknowledged: true })))
  }, [])

  return { alerts, loading, error, refetch: fetchAlerts, acknowledgeAlert, acknowledgeAllAlerts }
}
