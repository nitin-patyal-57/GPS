import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useGpsDevice } from '@/hooks/useGpsDevices'
import { gpsService } from '@/services/gpsService'
import { GpsLiveMapCard } from '@/components/map/GpsLiveMapCard'
import Card from '@/components/ui/Card'
import StatusBadge from '@/components/ui/StatusBadge'
import BatteryIndicator from '@/components/ui/BatteryIndicator'
import SignalIndicator from '@/components/ui/SignalIndicator'
import LoadingSpinner from '@/components/ui/LoadingSpinner'
import ErrorState from '@/components/ui/ErrorState'
import {
  ArrowLeft,
  Satellite,
  Gauge,
  Compass,
  Radio,
  Zap,
  Activity,
  Cpu,
  Clock,
  Layers,
  Sparkles,
  RefreshCw,
  Power,
  WifiOff,
} from 'lucide-react'
import { formatTimeSafe, formatRelativeTime, formatUptime, getHeadingDirection, parseDateSafe, isDeviceMqttOnline } from '@/utils/helpers'

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs py-1.5 border-b border-slate-100 dark:border-slate-800 last:border-none">
      <span className="text-slate-400 font-medium flex-shrink-0">{label}</span>
      <span className="font-semibold text-slate-800 dark:text-slate-200 text-right min-w-0 break-words">{value}</span>
    </div>
  )
}

function AxisBar({ label, value, color }: { label: string; value?: number; color: string }) {
  const safeValue = Number(value) || 0
  const pct = Math.min(100, Math.max(0, ((safeValue + 2) / 4) * 100))
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px]">
        <span className="font-mono text-slate-400">{label}:</span>
        <span className="font-mono font-bold">{safeValue.toFixed(3)}g</span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 relative overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export default function GpsDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { device, loading, error, refetch } = useGpsDevice(id || '')
  const [actionStatus, setActionStatus] = useState<string | null>(null)
  const [, setTick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 3000)
    return () => clearInterval(timer)
  }, [])

  const handleQueryStatus = async () => {
    if (!id) return
    setActionStatus('Requesting status via MQTT...')
    const res = await gpsService.queryDeviceStatus(id)
    if (res.success) {
      setActionStatus('Status query sent! Awaiting device metrics.')
    } else {
      setActionStatus(res.error || 'Failed to send query')
    }
    setTimeout(() => setActionStatus(null), 4000)
  }

  const handleLed = async (led: 'red' | 'green' | 'blue', state: 'blink' | 'on' | 'off') => {
    if (!id) return
    setActionStatus(`Sending LED ${led.toUpperCase()} ${state}...`)
    const res = await gpsService.sendLedCommand(id, led, state, 15)
    if (res.success) {
      setActionStatus(`LED ${led.toUpperCase()} command published!`)
    } else {
      setActionStatus(res.error || 'Failed to send LED command')
    }
    setTimeout(() => setActionStatus(null), 4000)
  }

  if (loading) return <LoadingSpinner message="Loading telemetry packet..." className="min-h-[60vh]" />
  if (error || !device) return <ErrorState message={error || 'Device not found'} onRetry={refetch} />

  const isMoving = (device.gps?.speedKmph || 0) > 1.5

  const isMqttConnected = isDeviceMqttOnline(device.lastSeen)

  return (
    <div className="space-y-6">
      {/* Offline Status Alert Banner */}
      {!isMqttConnected && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200 animate-in fade-in duration-200">
          <WifiOff className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="font-bold text-amber-900 dark:text-amber-100 text-sm">Device is Offline (No Live Connection)</p>
            <p className="mt-1 text-slate-600 dark:text-slate-300 leading-relaxed">
              This GPS tracker is not transmitting live MQTT data (no packet received in over 60 seconds). The data shown below reflects the last recorded telemetry from <span className="font-mono font-semibold">{formatTimeSafe(device.lastSeen)}</span> ({formatRelativeTime(device.lastSeen)}). Real-time commands may be queued until the device reconnects.
            </p>
          </div>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="rounded-xl border border-slate-200 p-2 text-slate-500 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-black text-slate-900 dark:text-slate-100 tracking-tight truncate">
                {device.deviceName}
              </h1>
              {isMqttConnected ? (
                <StatusBadge
                  label="Online"
                  variant="success"
                  pulse
                />
              ) : (
                <StatusBadge label="Offline" variant="danger" />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400 mt-1">
              <span className="font-mono">IMEI: {device.deviceId} &middot; Model: {device.device.modelId}</span>
              <span
                className={`inline-flex items-center gap-1 font-medium px-2 py-0.5 rounded-full border ${
                  isMqttConnected
                    ? 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20'
                    : 'text-rose-500 bg-rose-500/10 border-rose-500/20'
                }`}
              >
                <Clock className={`h-3 w-3 ${isMqttConnected ? 'animate-pulse' : ''}`} />
                <span>
                  {isMqttConnected ? 'Live Telemetry' : 'Offline · Last Telemetry'}: {formatRelativeTime(device.lastSeen)} ({formatTimeSafe(device.lastSeen, 'HH:mm:ss')})
                </span>
              </span>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2">
          <button
            onClick={handleQueryStatus}
            className="flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 transition"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Query Telemetry
          </button>
        </div>
      </div>

      {actionStatus && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-2.5 text-xs font-semibold text-emerald-500">
          {actionStatus}
        </div>
      )}

      {/* Live Map Card */}
      <GpsLiveMapCard device={device} height="h-[460px]" />

      {/* Telemetry Detail Grid */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
        {/* 1. GNSS & GPS Satellite Metrics */}
        <Card padding="md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
            <Satellite className="h-4 w-4 text-blue-500" />
            GPS / GNSS Telemetry
          </h3>
          <div className="space-y-1">
            <InfoRow label="Fix Status" value={<span className="font-bold text-emerald-500">{device.gps?.status || 'NO_FIX'} ({device.gps?.fixType || 'NONE'})</span>} />
            <InfoRow label="Latitude" value={`${(device.gps?.latitude ?? 0).toFixed(6)}°`} />
            <InfoRow label="Longitude" value={`${(device.gps?.longitude ?? 0).toFixed(6)}°`} />
            <InfoRow label="Speed" value={<span className="font-mono font-bold">{(device.gps?.speedKmph ?? 0).toFixed(1)} km/h</span>} />
            <InfoRow label="Heading" value={`${device.gps?.headingDeg ?? 0}° (${getHeadingDirection(device.gps?.headingDeg ?? 0)})`} />
            <InfoRow label="Altitude" value={`${(device.gps?.altitudeM ?? 0).toFixed(1)} m`} />
            <InfoRow label="Satellites Tracked" value={<span className="font-bold text-blue-400">{device.gps?.satellites ?? 0} Satellites</span>} />
            <InfoRow label="HDOP Precision" value={device.gps?.hdop ?? 1.0} />
            <InfoRow label="Accuracy" value={`±${device.gps?.accuracyM ?? 3.0} m`} />
            <InfoRow label="Last Fix Time" value={formatTimeSafe(device.gps?.lastFix)} />
          </div>
        </Card>

        {/* 2. Cellular & RF Telemetry */}
        <Card padding="md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
            <Radio className="h-4 w-4 text-purple-500" />
            Cellular & Carrier Link
          </h3>
          <div className="space-y-1">
            <InfoRow label="Mobile Operator" value={<span className="font-bold text-purple-400">{device.cellular.operator}</span>} />
            <InfoRow label="Network Type" value={`${device.cellular.networkType} (Band ${device.cellular.band})`} />
            <InfoRow label="Signal Rating" value={<span className="text-emerald-400 font-bold">{device.cellular.signal}</span>} />
            <InfoRow label="RSSI / RSRP" value={`${device.cellular.rssi} dBm / ${device.cellular.rsrp} dBm`} />
            <InfoRow label="RSRQ / SINR" value={`${device.cellular.rsrq} dB / ${device.cellular.sinr} dB`} />
            <InfoRow label="Cell ID / TAC" value={`${device.cellular.cellId} / ${device.cellular.tac}`} />
            <InfoRow label="MCC / MNC" value={`${device.cellular.mcc} / ${device.cellular.mnc}`} />
            <InfoRow label="IPv4 Address" value={<span className="font-mono text-[11px]">{device.cellular.ip4}</span>} />
            <InfoRow label="IMSI" value={<span className="font-mono text-[11px]">{device.cellular.imsi}</span>} />
          </div>
        </Card>

        {/* 3. Power & Battery Management */}
        <Card padding="md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
            <Zap className="h-4 w-4 text-amber-500" />
            Power & Battery State
          </h3>
          <div className="space-y-1">
            <InfoRow
              label="Battery Level"
              value={
                <BatteryIndicator
                  level={device.power.batteryPercentage}
                  isCharging={device.power.isCharging}
                  size="sm"
                  showLabel
                />
              }
            />
            <InfoRow label="Battery Voltage" value={`${device.power.batteryVoltage} V (${device.power.batteryMv} mV)`} />
            <InfoRow label="Charging State" value={device.power.isCharging ? 'Charging (Active)' : 'Not Charging'} />
            <InfoRow label="USB Power Connection" value={device.power.isUsbConnected ? 'Connected (Y)' : 'Disconnected'} />
            <InfoRow label="External 12V/24V Power" value={device.power.isExternalPower ? 'Active (Y)' : 'Off'} />
            <InfoRow label="Low Battery Alert" value={device.power.isLowBattery ? <span className="text-red-500 font-bold">YES</span> : 'Normal'} />
          </div>
        </Card>

        {/* 4. Accelerometer & Driving Dynamics */}
        <Card padding="md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
            <Activity className="h-4 w-4 text-emerald-500" />
            3-Axis G-Force & Motion
          </h3>
          <div className="space-y-2 mb-3">
            <AxisBar label="X-Axis (Lateral Tilt)" value={device.accelerometer.xG} color="bg-blue-500" />
            <AxisBar label="Y-Axis (Pitch / Accel)" value={device.accelerometer.yG} color="bg-emerald-500" />
            <AxisBar label="Z-Axis (Vertical G)" value={device.accelerometer.zG} color="bg-purple-500" />
          </div>
          <div className="space-y-1">
            <InfoRow label="Motion State" value={device.accelerometer.motion ? 'Active Motion' : 'Stationary'} />
            <InfoRow label="Harsh Braking Events" value={device.accelerometer.harshBrakingCount} />
            <InfoRow label="Harsh Acceleration Events" value={device.accelerometer.harshAccelerationCount} />
            <InfoRow label="Sharp Turn Events" value={device.accelerometer.sharpTurnCount} />
            <InfoRow label="Crash / Impact Events" value={device.accelerometer.impactCount} />
          </div>
        </Card>

        {/* 5. Device Hardware & Diagnostics */}
        <Card padding="md">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
            <Cpu className="h-4 w-4 text-slate-400" />
            Device Firmware & Hardware
          </h3>
          <div className="space-y-1">
            <InfoRow label="Model ID" value={device.device.modelId} />
            <InfoRow label="Hardware Version" value={device.device.hardwareVersion} />
            <InfoRow label="App Version" value={device.device.appVersion} />
            <InfoRow label="SDK Version" value={device.device.sdkVersion} />
            <InfoRow label="Boot Reason" value={device.device.bootReason} />
            <InfoRow label="Uptime" value={formatUptime(device.device.uptimeSec)} />
            <InfoRow label="RTC Synced Time" value={formatTimeSafe(device.rtc)} />
          </div>
        </Card>

        {/* 6. Diagnostic Controls - Only shown when device is connected to MQTT */}
        {isMqttConnected && (
          <Card padding="md">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3">
              <Sparkles className="h-4 w-4 text-emerald-500" />
              Device LED Diagnostics
            </h3>
            <p className="text-xs text-slate-400 mb-3">
              Send remote LED test blink commands to verify physical tracker indicators via MQTT.
            </p>
            <div className="grid grid-cols-3 gap-2">
              <button
                onClick={() => handleLed('green', 'blink')}
                className="rounded-lg bg-emerald-600/20 text-emerald-400 border border-emerald-500/30 py-2 text-xs font-bold hover:bg-emerald-600/30 transition"
              >
                Blink Green
              </button>
              <button
                onClick={() => handleLed('red', 'blink')}
                className="rounded-lg bg-red-600/20 text-red-400 border border-red-500/30 py-2 text-xs font-bold hover:bg-red-600/30 transition"
              >
                Blink Red
              </button>
              <button
                onClick={() => handleLed('blue', 'blink')}
                className="rounded-lg bg-blue-600/20 text-blue-400 border border-blue-500/30 py-2 text-xs font-bold hover:bg-blue-600/30 transition"
              >
                Blink Blue
              </button>
            </div>
          </Card>
        )}

        {/* 7. Live Raw NMEA Stream (shown when NMEA uplink topic data is present) */}
        {(device.gps?.rawNmea || device.gps?.sourceTopic) && (
          <Card padding="md" className="md:col-span-2 lg:col-span-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Radio className="h-4 w-4 text-emerald-500" />
                Live NMEA MQTT Stream
              </h3>
              <span className="font-mono text-[11px] rounded-md bg-emerald-500/10 px-2.5 py-1 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                Topic: {device.gps.sourceTopic || `wegw/${device.deviceId}/gps/nmea`}
              </span>
            </div>
            <pre className="rounded-xl bg-slate-950 p-3.5 text-[11px] font-mono text-emerald-400 overflow-x-auto whitespace-pre-wrap border border-slate-800 max-h-48 overflow-y-auto">
              {device.gps.rawNmea || 'Subscribed and awaiting live NMEA sentences ($GPGGA / $GPRMC / $GNGGA / $GNRMC)...'}
            </pre>
          </Card>
        )}
      </div>
    </div>
  )
}
