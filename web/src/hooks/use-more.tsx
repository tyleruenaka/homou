import { useEffect, useRef, useState } from 'react'

const STEP = 50
export function useMore(total: number, about = '', openAt = -1) {
  const [drawn, setDrawn] = useState({ about, n: STEP }), n = drawn.about === about ? drawn.n : STEP, more = total > n
  if (openAt >= n) setDrawn({ about, n: openAt + STEP })
  const near = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more) return
    const watch = new IntersectionObserver(([e]) => { if (e.isIntersecting) setDrawn({ about, n: n + STEP }) })
    watch.observe(near.current!)
    return () => watch.disconnect()
  }, [more, about, n])
  // It reaches up over what is drawn already, so the next piece is there before the last one ends.
  return { n, end: more && <div aria-hidden className="relative"><div ref={near} className="pointer-events-none absolute bottom-0 h-[1000px] w-px" /></div> }
}
