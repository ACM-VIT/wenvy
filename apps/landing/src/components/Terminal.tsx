import { useEffect, useRef, useState } from 'react'
import { useInView } from 'framer-motion'

import { demoCommands } from '../../../../packages/terminal-client/src/demo'

type Seg = readonly [string, string]
const SCRIPT: Seg[] = demoCommands.flatMap<Seg>(command => [
  ['$ ', 'dim'], [command + '\n', command.startsWith('wenvy') ? 'p' : ''],
])

export function Terminal() {
  const host = useRef<HTMLDivElement>(null)
  const inView = useInView(host, { once: true, amount: 0.35 })
  const [{ si, ci }, setPos] = useState({ si: 0, ci: 0 })

  useEffect(() => {
    if (!inView) return
    let timer: ReturnType<typeof setTimeout>
    let alive = true

    function step(si: number, ci: number) {
      if (!alive) return
      if (si >= SCRIPT.length) {
        timer = setTimeout(() => { setPos({ si: 0, ci: 0 }); step(0, 0) }, 4200)
        return
      }
      const [text, cls] = SCRIPT[si]
      const nextCi = ci + 1
      if (nextCi > text.length) {
        setPos({ si: si + 1, ci: 0 })
        step(si + 1, 0)
        return
      }
      setPos({ si, ci: nextCi })
      const fast = cls === 'dim' || cls === '' || cls === 'ok'
      timer = setTimeout(() => step(si, nextCi), (fast ? 9 : 42) + Math.random() * 18)
    }

    step(0, 0)
    return () => { alive = false; clearTimeout(timer) }
  }, [inView])

  const segs: Seg[] = []
  for (let i = 0; i < si; i++) segs.push(SCRIPT[i])
  if (si < SCRIPT.length) {
    const [t, c] = SCRIPT[si]
    segs.push([t.slice(0, ci), c])
  }

  return (
    <div className="term" ref={host} role="img" aria-label={demoCommands.join('\n')}>
      <div className="term__bar"><span /><span /><span /><b>wenvy · Bash</b></div>
      <pre className="term__body">
        {segs.map(([t, c], i) => (c ? <span key={i} className={c}>{t}</span> : <span key={i}>{t}</span>))}
        <span className="term__caret" />
      </pre>
    </div>
  )
}
