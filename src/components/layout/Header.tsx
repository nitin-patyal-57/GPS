import { useState, useEffect } from 'react'
import { Menu, RefreshCw, Sun, Moon, Search, Wifi, Plus, Clock, LogOut } from 'lucide-react'
import { useTheme } from '@/context/ThemeContext'
import { useRefresh } from '@/context/RefreshContext'
import { useAuth } from '@/context/AuthContext'
import { useNavigate } from 'react-router-dom'
import { useGpsDevices } from '@/hooks/useGpsDevices'
import AddDeviceModal from '@/components/devices/AddDeviceModal'

interface HeaderProps {
  onToggleSidebar: () => void
}

export function Header({ onToggleSidebar }: HeaderProps) {
  const { isDark, toggleTheme } = useTheme()
  const { triggerRefresh } = useRefresh()
  const { user, logout } = useAuth()
  const { addDevice } = useGpsDevices()
  const [search, setSearch] = useState('')
  const [isAddOpen, setIsAddOpen] = useState(false)
  const [now, setNow] = useState(new Date())
  const navigate = useNavigate()

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date())
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (search.trim()) {
      navigate(`/devices?search=${encodeURIComponent(search.trim())}`)
    }
  }

  return (
    <>
      <header className="sticky top-0 z-30 flex h-16 w-full items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-4 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-900/90 sm:px-6">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            onClick={onToggleSidebar}
            className="flex-shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          <form onSubmit={handleSearchSubmit} className="relative hidden sm:block w-full max-w-xs">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search IMEI or Model..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-9 pr-3 text-xs text-slate-900 placeholder-slate-400 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </form>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {/* Quick Register Tracker */}
          <button
            onClick={() => setIsAddOpen(true)}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-500 transition"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Add Tracker</span>
          </button>

          {/* Live Clock Badge */}
          <div className="hidden sm:flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
            <Clock className="h-3 w-3 text-emerald-500 animate-pulse" />
            <span className="font-mono text-[11px] font-semibold">{now.toLocaleTimeString()}</span>
          </div>

          {/* Live MQTT status badge */}
          <div className="hidden md:flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            <Wifi className="h-3 w-3" />
            <span>MQTT LIVE</span>
          </div>

          <button
            onClick={triggerRefresh}
            title="Refresh Telemetry"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition"
          >
            <RefreshCw className="h-4 w-4" />
          </button>

          <button
            onClick={toggleTheme}
            title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 transition"
          >
            {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-500" />}
          </button>

          {/* Authenticated User & Logout */}
          <div className="flex items-center gap-1.5 border-l border-slate-200 dark:border-slate-800 pl-2.5 ml-1">
            <div className="hidden xl:flex flex-col text-right max-w-[160px]">
              <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200 leading-tight truncate">
                {user?.name || 'Administrator'}
              </span>
              <span className="text-[9px] text-slate-400 font-mono leading-tight truncate">
                {user?.email || 'admin@walnutmedical.in'}
              </span>
            </div>
            <button
              onClick={logout}
              title="Sign Out"
              className="rounded-lg p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 transition"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <AddDeviceModal
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        onDeviceAdded={(dev) => {
          navigate(`/devices/${dev.deviceId}`)
        }}
        addDeviceFn={addDevice}
      />
    </>
  )
}
