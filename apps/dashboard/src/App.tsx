import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Rail } from './components/Rail'
import { Top } from './components/Top'
import { Overview } from './views/Overview'
import { Repos } from './views/Repos'
import { Access } from './views/Access'
import { Keys } from './views/Keys'
import { Rotations } from './views/Rotations'
import { Service } from './views/Service'
import { Account } from './views/Account'
import { Audit } from './views/Audit'
import type { ViewId } from './data'
import { useApiStatus, type ApiStatusState } from './use-api-status'
import { useCliSync, type CliSyncController } from './use-cli-sync'

interface ViewProps {
  readonly api: ApiStatusState
  readonly sync: CliSyncController
}

const VIEWS: Record<Exclude<ViewId, 'account'>, (props: ViewProps) => JSX.Element> = {
  overview: Overview,
  repos: Repos,
  access: Access,
  keys: Keys,
  rotations: Rotations,
  service: Service,
  audit: Audit,
}

export default function App() {
  const [view, setView] = useState<ViewId>(location.hash.startsWith('#login=') ? 'account' : 'overview')
  useEffect(() => {
    // Opening a link in an existing tab can be a fragment-only navigation.
    const openLogin = () => {
      if (location.hash.startsWith('#login=')) location.reload()
    }
    window.addEventListener('hashchange', openLogin)
    return () => window.removeEventListener('hashchange', openLogin)
  }, [])
  const api = useApiStatus()
  const [identity, setIdentity] = useState(0)
  const lastSession = useRef<string | null | undefined>(undefined)
  const resetSync = useCallback(() => {
    sessionStorage.removeItem("wenvy.dashboard.sync")
    setIdentity(n => n + 1)
  }, [])
  const onSession = useCallback((session: string | null) => {
    const previous = lastSession.current
    lastSession.current = session
    if (previous !== undefined && previous !== session) resetSync()
  }, [resetSync])
  const onSignIn = useCallback(() => {
    lastSession.current = undefined
    resetSync()
  }, [resetSync])
  const sync = useCliSync(identity)
  const Active = view === 'account' ? null : VIEWS[view]

  return (
    <div className="shell">
      <Rail view={view} onNavigate={setView} />
      <main className="main">
        <Top view={view} api={api} sync={sync.state} />
        <AnimatePresence mode="wait">
          <motion.section
            key={view}
            className="view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
          >
            {Active ? <Active api={api} sync={sync} /> : <Account onSession={onSession} onSignIn={onSignIn} />}
          </motion.section>
        </AnimatePresence>
      </main>
    </div>
  )
}
