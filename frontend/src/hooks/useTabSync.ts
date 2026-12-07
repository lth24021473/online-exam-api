import { useEffect, useRef, useState } from 'react'

export function useTabSync(onSyncCallback?: (silent: boolean) => void): number {
  const [tick, setTick] = useState(0)
  const callbackRef = useRef(onSyncCallback)
  const lastFocusSyncAt = useRef(0)

  useEffect(() => {
    callbackRef.current = onSyncCallback
  })

  useEffect(() => {
    const triggerImmediate = () => {
      setTick((t) => t + 1)
      callbackRef.current?.(true)
    }

    const triggerFocusSync = () => {
      const now = Date.now()
      if (now - lastFocusSyncAt.current < 1500) return
      lastFocusSyncAt.current = now
      triggerImmediate()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerFocusSync()
      }
    }

    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith('online-exam.profile.')) {
        triggerImmediate()
      }
    }

    window.addEventListener('focus', triggerFocusSync)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online-exam:profile-updated', triggerImmediate)
    window.addEventListener('storage', onStorage)

    return () => {
      window.removeEventListener('focus', triggerFocusSync)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online-exam:profile-updated', triggerImmediate)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  return tick
}
