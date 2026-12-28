import { useState, useMemo, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useGpsDevices, useGpsAlerts } from '@/hooks/useGpsDevices'
import Card from '@/components/ui/Card'
import StatusBadge from '@/components/ui/StatusBadge'
import BatteryIndicator from '@/components/ui/BatteryIndicator'
import SignalIndicator from '@/components/ui/SignalIndicator'
import LoadingSpinner from '@/components/ui/LoadingSpinner'
import ErrorState from '@/components/ui/ErrorState'
import OfflineDeviceModal from '@/components/devices/OfflineDeviceModal'
import type { GpsDevice } from '@/types/gps'
import {
  Navigation,
  Satellite,
  Gauge,
  Activity,
  AlertTriangle,
  Radio,
  Zap,
  Clock,
  Compass,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts'
import { formatTimeSafe, formatRelativeTime, getHeadingDirection, isDeviceMqttOnline } from '@/utils/helpers'

export default function OverviewPage() {
  const { devices, loading, error, refetch } = useGpsDevices()
  const { alerts } = useGpsAlerts()
  const navigate = useNavigate()
  const [offlineModalDevice, setOfflineModalDevice] = useState<GpsDevice | null>(null)
  const [tick, setTick] = useState(0)

  // Re-evaluate live online/offline status every 3s even if no new packet arrives
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 3000)
    return () => clearInterval(timer)
  }, [])

  const handleDeviceClick = (device: GpsDevice) => {
    const isOnline = isDeviceMqttOnline(device.lastSeen)
    if (!isOnline) {
      setOfflineModalDevice(device)
    } else {
      navigate(`/devices/${device.deviceId}`)
    }
  }

  const stats = useMemo(() => {
    const total = devices.length
    const online = devices.filter((d) => isDeviceMqttOnline(d.lastSeen)).length
    const offline = total - online
    const moving = devices.filter((d) => isDeviceMqttOnline(d.lastSeen) && ((d.gps?.speedKmph || 0) > 1.5 || d.motionState === 'moving')).length
    const lowBat = devices.filter((d) => d.power?.isLowBattery || d.power?.batteryPercentage < 20).length
    return { total, online, offline, moving, lowBat }
  }, [devices, tick])

  const batteryData = useMemo(() => {
    return devices.map((d) => ({
      name: d.deviceId.slice(-6),
      battery: d.power.batteryPercentage,
    }))
  }, [devices])

  if (loading) return <LoadingSpinner message="Loading GPS fleet telemetry..." className="min-h-[60vh]" />
  if (error) return <ErrorState message={error} onRetry={refetch} />

  const kpis = [
    {
      label: 'Total GPS Trackers',
      value: stats.total,
      icon: <Navigation className="h-5 w-5" />,
      gradient: 'from-blue-500/10 to-indigo-500/10',
      iconColor: 'text-blue-500',
    },
    {
      label: 'Online Trackers',
      value: stats.online,
      icon: <Wifi className="h-5 w-5" />,
      gradient: 'from-emerald-500/10 to-teal-500/10',
      iconColor: 'text-emerald-500',
    },
    {
      label: 'Offline Trackers',
      value: stats.offline,
      icon: <WifiOff className="h-5 w-5" />,
      gradient: 'from-rose-500/10 to-red-500/10',
      iconColor: 'text-rose-500',
    },
    {
      label: 'Active Alerts',
      value: alerts.filter((a) => !a.acknowledged).length,
      icon: <AlertTriangle className="h-5 w-5" />,
      gradient: 'from-amber-500/10 to-orange-500/10',
      iconColor: 'text-amber-500',
    },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
            Fleet GPS Telemetry Overview
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Real-time GNSS positioning, cellular signal, and 3-axis motion dynamics
          </p>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label} padding="md">
            <div className={`rounded-xl bg-gradient-to-br ${kpi.gradient} p-4`}>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                    {kpi.label}
                  </p>
                  <p className="mt-1 text-3xl font-black text-slate-900 dark:text-slate-100">
                    {kpi.value}
                  </p>
                </div>
                <div className={`flex-shrink-0 rounded-xl bg-white/80 p-3 shadow-xs dark:bg-slate-800/80 ${kpi.iconColor}`}>
                  {kpi.icon}
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {/* Grid: Battery Chart & Recent Telemetry */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card padding="md">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider flex items-center gap-2">
              <Zap className="h-4 w-4 text-emerald-500" />
              Device Battery Levels (%)
            </h2>
          </div>
          {batteryData.length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={batteryData}>
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #334155',
                    borderRadius: '8px',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                  formatter={(val) => [`${val}%`, 'Battery']}
                />
                <Bar dataKey="battery" radius={[6, 6, 0, 0]} maxBarSize={36}>
                  {batteryData.map((e, idx) => (
                    <Cell key={idx} fill={e.battery > 50 ? '#10b981' : e.battery > 20 ? '#f59e0b' : '#ef4444'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="py-8 text-center text-xs text-slate-400">No telemetry data</p>
          )}
        </Card>

        {/* Live Satellite & GNSS Fix Status */}
        <Card padding="md">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider flex items-center gap-2 mb-4">
            <Satellite className="h-4 w-4 text-blue-500" />
            GNSS Fix & Satellite Matrix
          </h2>
          <div className="space-y-3">
            {devices.map((device) => {
              const speed = device.gps?.speedKmph || 0
              const isMoving = speed > 1.5
              const isOnline = isDeviceMqttOnline(device.lastSeen)
              return (
                <div
                  key={device.deviceId}
                  onClick={() => handleDeviceClick(device)}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer border border-slate-200/60 dark:border-slate-700/60"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`flex-shrink-0 rounded-lg p-2 ${isOnline ? 'bg-blue-500/10 text-blue-500' : 'bg-rose-500/10 text-rose-500'}`}>
                      <Satellite className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                        {device.deviceName}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 truncate">
                        Lat: {device.gps?.latitude?.toFixed(4)}, Lon: {device.gps?.longitude?.toFixed(4)}
                      </p>
                    </div>
                  </div>
                  <div className="text-right flex-shrink-0">
                    {isOnline ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-blue-500/15 px-2 py-0.5 text-[11px] font-bold text-blue-500 dark:text-blue-400">
                        {device.gps?.satellites ?? 0} Sats ({device.gps?.fixType ?? '3D'})
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2 py-0.5 text-[11px] font-bold text-rose-600 dark:text-rose-400">
                        Offline
                      </span>
                    )}
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {!isOnline ? 'Offline' : isMoving ? `Online · ${speed.toFixed(1)} km/h` : 'Online'} &middot; {formatRelativeTime(device.lastSeen)}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>
        </Card>
      </div>

      {/* Fleet Live List */}
      <Card padding="md">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 uppercase tracking-wider flex items-center gap-2">
            <Radio className="h-4 w-4 text-purple-500" />
            Active GPS Trackers
          </h2>
          <button
            onClick={() => navigate('/devices')}
            className="text-xs font-bold text-emerald-600 hover:text-emerald-500 dark:text-emerald-400"
          >
            View All ({devices.length}) →
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {devices.map((device) => {
            const speed = device.gps?.speedKmph || 0
            const heading = device.gps?.headingDeg || 0
            const isMoving = speed > 1.5
            const isOnline = isDeviceMqttOnline(device.lastSeen)

            return (
              <div
                key={device.deviceId}
                onClick={() => handleDeviceClick(device)}
                className={`rounded-xl border p-4 transition-all hover:shadow-md cursor-pointer flex flex-col justify-between ${
                  isOnline
                    ? 'border-slate-200 bg-white dark:border-slate-700/80 dark:bg-slate-800/80'
                    : 'border-rose-200/80 bg-white/80 dark:border-rose-900/40 dark:bg-slate-900/70'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                        {device.deviceName}
                      </p>
                      <p className="font-mono text-xs text-slate-400 truncate">
                        IMEI: {device.deviceId}
                      </p>
                    </div>
                    <div className="flex-shrink-0">
                      {isOnline ? (
                        <StatusBadge
                          label="Online"
                          variant="success"
                          pulse
                        />
                      ) : (
                        <StatusBadge label="Offline" variant="danger" />
                      )}
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-700/40">
                      <span className="text-[10px] text-slate-400 block">Speed</span>
                      <span className="font-bold font-mono text-slate-800 dark:text-slate-200">
                        {isOnline ? `${speed.toFixed(1)} km/h` : '--'}
                      </span>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-700/40">
                      <span className="text-[10px] text-slate-400 block">Heading</span>
                      <span className="font-bold font-mono text-slate-800 dark:text-slate-200 flex items-center gap-1">
                        <Compass className={`h-3 w-3 ${isOnline ? 'text-blue-400' : 'text-slate-400'}`} />
                        {isOnline ? `${Math.round(heading)}° ${getHeadingDirection(heading)}` : '--'}
                      </span>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between text-[11px] rounded-lg bg-slate-50/80 dark:bg-slate-700/30 px-2 py-1 text-slate-400">
                    <span className="flex items-center gap-1">
                      <Clock className={`h-3 w-3 ${isOnline ? 'text-emerald-500' : 'text-rose-500'}`} />
                      <span>{formatRelativeTime(device.lastSeen)}</span>
                    </span>
                    <span className="font-mono text-[10px]">{formatTimeSafe(device.lastSeen, 'HH:mm:ss')}</span>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-700 flex items-center justify-between text-xs">
                  <BatteryIndicator
                    level={device.power.batteryPercentage}
                    isCharging={device.power.isCharging}
                    voltage={device.power.batteryVoltage}
                    offline={!isOnline}
                    size="sm"
                    showLabel
                  />
                  <SignalIndicator
                    rssi={device.cellular.rssi}
                    signalQuality={device.cellular.signalQuality}
                    signalText={device.cellular.signal}
                    offline={!isOnline}
                    size="sm"
                    showText
                  />
                </div>
              </div>
            )
          })}
        </div>
      </Card>

      {/* Offline Device Modal Notification */}
      <OfflineDeviceModal
        device={offlineModalDevice}
        isOpen={Boolean(offlineModalDevice)}
        onClose={() => setOfflineModalDevice(null)}
        onProceed={() => {
          if (offlineModalDevice) {
            navigate(`/devices/${offlineModalDevice.deviceId}`)
          }
        }}
      />
    </div>
  )
}
