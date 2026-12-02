import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import typingUrl from '../../assets/landing/wander-typing.mp4'

/** a touch faster than the source clip so nobody's kept waiting (≈3.3s total with both ends trimmed) */
const SPEED = 1.2
/** skip this much of the typing at the start (clip seconds) */
const START_S = 0.5
/** the clip holds on the finished logo at the end; stop this many seconds (of clip time) early */
const END_TRIM_S = 1.6
/** if the video stalls, move on anyway */
const MAX_WAIT_MS = 7000

/**
 * Full-screen "getting your trip ready" moment shown after "Let's go!" or "Sign up":
 * the wander typing animation plays with a progress bar that follows it, then `onDone` runs.
 * The progress is cosmetic (nothing is actually loading).
 */
export function LaunchLoader({ onDone }: { onDone: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const done = useRef(onDone)
  useEffect(() => { done.current = onDone })

  useEffect(() => {
    const v = video.current
    if (!v) return
    let finished = false
    const finish = () => { if (!finished) { finished = true; done.current() } }

    v.muted = true
    v.playbackRate = SPEED
    v.play().catch(finish) // autoplay blocked: skip straight on
    // the bar fills over the trimmed length, so it moves a bit quicker and lands right as we leave
    let raf = requestAnimationFrame(function tick() {
      const end = v.duration ? Math.max(0.5, v.duration - END_TRIM_S) : 0
      const p = end ? Math.min(1, Math.max(0, (v.currentTime - START_S) / (end - START_S))) : 0
      if (bar.current) bar.current.style.transform = `scaleX(${p})`
      if (p >= 1) { finish(); return }
      raf = requestAnimationFrame(tick)
    })
    const giveUp = window.setTimeout(finish, MAX_WAIT_MS)
    v.addEventListener('ended', finish)
    v.addEventListener('error', finish)
    return () => {
      cancelAnimationFrame(raf); window.clearTimeout(giveUp)
      v.removeEventListener('ended', finish); v.removeEventListener('error', finish)
    }
  }, [])

  return createPortal(
    // background matches the clip's own, and the video's edges are feathered so no box shows
    <div role="status" aria-label="getting your trip ready" className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-6 bg-[#f5e9b4] px-6">
      <video ref={video} src={`${typingUrl}#t=${START_S}`} muted playsInline preload="auto" aria-hidden className="w-full max-w-[760px] [mask-image:radial-gradient(ellipse_at_center,black_45%,transparent_72%)]" />
      <div className="h-2.5 w-[min(420px,70vw)] overflow-hidden rounded-pill bg-ink/15">
        <div ref={bar} className="h-full w-full origin-left rounded-pill bg-sunset" style={{ transform: 'scaleX(0)' }} />
      </div>
    </div>,
    document.body,
  )
}
