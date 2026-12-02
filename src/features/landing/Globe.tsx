import { useEffect, useRef, useState } from 'react'
import { geoArea, geoContains, geoDistance, geoInterpolate, geoOrthographic, geoPath } from 'd3-geo'
import { feature } from 'topojson-client'
import type { Topology, GeometryCollection } from 'topojson-specification'
import type { Feature, FeatureCollection, Geometry, MultiPolygon } from 'geojson'
import pinUrl from '../../assets/brand/pin.png'

/**
 * The landing-page globe (spec: Figma "Globe page", James's reference), redrawn in the wander palette.
 * A cel-shaded orthographic globe on a <canvas>, styled after the wanda.com globe (sandy coastlines, dashed
 * latitude lines, a hard-edged shadow and a soft halo): spins on its own (≈48s a turn), a plane loops it on a
 * tilted, rolled dashed ring, puffy clouds drift slower than the land, destination pins show a tooltip on hover
 * and can be picked, country labels fade in on the side facing you, and it can be dragged to spin.
 * Callers can also put the crew on it — avatars, great-circle routes and little tags — and turn it to a place.
 */

export type LonLat = [number, number]
export type GlobePin = { id: string; name: string; emoji: string; at: LonLat }
export type GlobePerson = { key: string; at: LonLat; initial: string; tone: 'sunset' | 'sea' | 'ink' | 'sun' }
export type GlobeRoute = { key: string; from: LonLat; to: LonLat }
export type GlobeTag = { key: string; at: LonLat; text: string; strong?: boolean; nudge?: [number, number] }

type Props = {
  pins: GlobePin[]
  /** pins that pulse and stay orange; when set, every other pin turns gold */
  highlight?: string[]
  onPick?: (pin: GlobePin) => void
  plane?: 'jet' | 'pin'
  planeColor?: string
  people?: GlobePerson[]
  routes?: GlobeRoute[]
  tags?: GlobeTag[]
  /** turn the globe to face this place; auto-spin waits while set */
  focus?: LonLat | null
  /** country labels (off by default) */
  labels?: boolean
  className?: string
  ariaLabel?: string
}

const C = { sun: '#f8ebb5', cream: '#fffaea', sea: '#57b1a8', sunset: '#f37521', ink: '#422f0e', gold: '#e9b949' }
const TONE = { sunset: [C.sunset, C.cream], sea: [C.sea, C.ink], ink: [C.ink, C.sun], sun: [C.sun, C.ink] } as const

const SPIN_DEG_S = 360 / 48
const PLANE_S = 11
const CLOUD_RATIO = 48 / 120 // clouds turn at 2 min/turn vs the globe's 48s
const RING = 1.38
const RING_TILT = (24 * Math.PI) / 180
const RING_ROLL = -0.28 // the orbit is tipped up to the right, like the reference
const BASE_TILT = -18

// countries that get a label, anchored by hand (centroids drift for countries with far-off territories)
const LABELS: [string, LonLat][] = [
  ['usa', [-99, 39]], ['canada', [-106, 57]], ['mexico', [-102, 23.5]], ['brazil', [-52, -10]], ['argentina', [-65, -35]],
  ['greenland', [-41, 73]], ['europe', [12, 50]], ['africa', [20, 5]], ['russia', [96, 61]], ['china', [103, 35]],
  ['india', [79, 22]], ['japan', [138.5, 36.5]], ['indonesia', [117, -2]], ['australia', [134, -25]],
]
// a small seeded random, so clouds and trees land in the same places every visit
const seeded = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647
// eleven puffy clouds floating a little above the surface
const CLOUDS: { at: LonLat; s: number }[] = (() => {
  const rnd = seeded(11)
  return Array.from({ length: 11 }, () => ({ at: [rnd() * 360 - 180, -55 + rnd() * 110] as LonLat, s: 0.8 + rnd() * 0.5 }))
})()
const LATITUDES = [-60, -30, 0, 30, 60].map((lat) => ({ type: 'LineString' as const, coordinates: Array.from({ length: 73 }, (_, i) => [i * 5 - 180, lat]) }))
// islands smaller than about Iceland are left off, to keep the shapes simple
const MIN_ISLAND_SR = 0.002

type World = { land: Feature<Geometry>; trees: LonLat[] }
let worldPromise: Promise<World> | null = null
function loadWorld() {
  worldPromise ??= import('world-atlas/land-110m.json').then((mod) => {
    const topo = mod.default as unknown as Topology<{ land: GeometryCollection }>
    const land = feature(topo, topo.objects.land) as unknown as FeatureCollection
    const landF = land.features[0] as Feature<MultiPolygon>
    const big = landF.geometry.coordinates.filter((poly) => geoArea({ type: 'Polygon', coordinates: poly }) > MIN_ISLAND_SR)
    const landBig = { ...landF, geometry: { type: 'MultiPolygon', coordinates: big } } as Feature<Geometry>
    // little tree dots scattered over the land
    const rnd = seeded(7), trees: LonLat[] = []
    for (let i = 0; i < 1400 && trees.length < 420; i++) {
      const at: LonLat = [rnd() * 360 - 180, Math.asin(rnd() * 2 - 1) * (180 / Math.PI)]
      if (Math.abs(at[1]) < 72 && geoContains(landBig, at)) trees.push(at)
    }
    return { land: landBig, trees }
  })
  return worldPromise
}

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n))
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180

export function Globe(props: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  useEffect(() => { propsRef.current = props })
  const [world, setWorld] = useState<World | null>(null)
  const [hover, setHover] = useState<{ pin: GlobePin; x: number; y: number } | null>(null)

  useEffect(() => { let live = true; loadWorld().then((w) => live && setWorld(w)); return () => { live = false } }, [])

  useEffect(() => {
    const canvas = canvasRef.current, box = wrapRef.current
    if (!canvas || !box || !world) return
    const ctx = canvas.getContext('2d')!
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const speed = reduced ? 0.15 : 1
    const pinImg = new Image(); pinImg.src = pinUrl

    let size = 0 // css px (pre-zoom)
    const resize = () => {
      size = box.clientWidth
      const k = (box.getBoundingClientRect().width / size || 1) * Math.min(2, devicePixelRatio || 1)
      canvas.width = Math.round(size * k); canvas.height = Math.round(size * k)
      ctx.setTransform(k, 0, 0, k, 0, 0)
    }
    resize()
    const ro = new ResizeObserver(resize); ro.observe(box)

    // rotation state
    let lambda = 20, phi = BASE_TILT, dragging = false, lastT = performance.now(), clock = 0, idleUntil = 0
    const born = new Map<string, number>() // when each person/route/tag first appeared, for grow-in
    let seen = new Set<string>()
    const age = (key: string) => { seen.add(key); if (!born.has(key)) born.set(key, clock); return clock - born.get(key)! }
    let tips: { pin: GlobePin; x: number; y: number }[] = []

    const proj = geoOrthographic().clipAngle(90).precision(0.4)
    const path = geoPath(proj, ctx)

    // project a surface point lifted `h` (fraction of R) off the globe; null when it faces away
    const lift = (p: LonLat, h: number, cx: number, cy: number) => {
      const center: LonLat = [-lambda, -phi]
      const d = geoDistance(p, center)
      if (d > Math.PI / 2) return null
      const [x, y] = proj(p)!
      return { x: cx + (x - cx) * (1 + h), y: cy + (y - cy) * (1 + h), d, fade: clamp((Math.PI / 2 - d) / 0.28, 0, 1) }
    }

    const drawJet = (L: number, color: string) => {
      const w = L * 0.13
      ctx.fillStyle = color; ctx.strokeStyle = C.ink; ctx.lineWidth = 1.2; ctx.lineJoin = 'round'
      const poly = (pts: number[][]) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * L, y * L) : ctx.moveTo(x * L, y * L))); ctx.closePath(); ctx.fill(); ctx.stroke() }
      for (const s of [1, -1]) {
        poly([[0.06, 0], [-0.2, 0.5 * s], [-0.3, 0.5 * s], [-0.14, 0]]) // swept wing
        poly([[-0.36, 0], [-0.5, 0.19 * s], [-0.56, 0.19 * s], [-0.48, 0]]) // tailplane
        ctx.beginPath(); ctx.ellipse(-0.09 * L, 0.22 * s * L, L * 0.07, L * 0.035, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke() // engine
      }
      ctx.beginPath(); ctx.roundRect(-0.52 * L, -w / 2, L, w, w / 2); ctx.fill(); ctx.stroke() // fuselage
      ctx.fillStyle = C.ink; ctx.beginPath(); ctx.ellipse(0.4 * L, 0, L * 0.05, w * 0.32, 0, 0, Math.PI * 2); ctx.fill() // cockpit
      ctx.fillStyle = C.cream
      for (const s of [1, -1]) for (let i = 0; i < 7; i++) { ctx.beginPath(); ctx.arc((0.28 - i * 0.075) * L, s * w * 0.24, L * 0.011, 0, Math.PI * 2); ctx.fill() } // windows
    }

    // map-style city label: small caps, letter-spaced ink with a thin cream edge so it reads on land or sea
    const label = (x: number, y: number, text: string, strong: boolean, alpha: number, grow: number) => {
      ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y); ctx.scale(grow, grow)
      ctx.font = `700 ${strong ? 15 : 13}px "Fredoka Variable", system-ui, sans-serif`
      ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '1.4px'
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'
      const t = text.toUpperCase()
      ctx.lineWidth = 3.5; ctx.strokeStyle = C.cream; ctx.strokeText(t, 0, 0)
      ctx.fillStyle = C.ink; ctx.fillText(t, 0, 0); ctx.restore()
    }

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now
      if (!visible) return
      clock += dt * speed
      const p = propsRef.current
      if (!dragging) {
        if (p.focus) {
          lambda += wrap(-p.focus[0] - lambda) * Math.min(1, dt * 3)
          phi += (clamp(-p.focus[1], -50, 30) - phi) * Math.min(1, dt * 3)
        } else if (now > idleUntil) {
          lambda += SPIN_DEG_S * dt * speed
          phi += (BASE_TILT - phi) * Math.min(1, dt * 0.8)
        }
      }

      const s = size, cx = s / 2, cy = s / 2, R = s * 0.32
      proj.translate([cx, cy]).scale(R).rotate([lambda, phi])
      ctx.clearRect(0, 0, s, s)

      // plane position on its tilted ring
      const th = (clock / PLANE_S) * Math.PI * 2, Rr = R * RING
      const z = Rr * Math.sin(th)
      const lx = Rr * Math.cos(th), ly = z * Math.sin(RING_TILT) + Math.sin(clock * 2.3) * R * 0.025
      const px = cx + lx * Math.cos(RING_ROLL) - ly * Math.sin(RING_ROLL), py = cy + lx * Math.sin(RING_ROLL) + ly * Math.cos(RING_ROLL)
      const heading = Math.atan2(Math.cos(th) * Math.sin(RING_TILT), -Math.sin(th)) + RING_ROLL
      const plane = () => {
        const depth = 0.85 + 0.15 * (z / Rr)
        ctx.save(); ctx.translate(px, py)
        if (p.plane === 'pin') {
          if (pinImg.complete) { const h = R * 0.42 * depth; const w = h * (360 / 527); ctx.scale(Math.cos(heading) < 0 ? -1 : 1, 1); ctx.rotate(Math.sin(heading) * 0.25); ctx.drawImage(pinImg, -w / 2, -h * 0.6, w, h) }
        } else {
          ctx.rotate(heading); ctx.scale(depth, depth * 0.92)
          drawJet(R * 0.56, p.planeColor ?? C.sunset)
        }
        ctx.restore()
      }
      const ring = (from: number, to: number) => {
        ctx.save(); ctx.strokeStyle = 'rgba(255,250,234,0.95)'; ctx.lineWidth = 2.4; ctx.setLineDash([7, 8])
        ctx.beginPath(); ctx.ellipse(cx, cy, Rr, Rr * Math.sin(RING_TILT), RING_ROLL, from, to); ctx.stroke(); ctx.restore()
      }

      // back half of the flight path (and the plane when it's behind)
      ring(Math.PI, Math.PI * 2)
      if (z < 0) plane()

      // soft halo just outside the globe
      ctx.fillStyle = 'rgba(66,47,14,0.13)'; ctx.beginPath(); ctx.arc(cx, cy, R * 1.075, 0, Math.PI * 2); ctx.fill()

      // ocean with dashed latitude lines
      ctx.fillStyle = C.sea; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill()
      ctx.save(); ctx.strokeStyle = 'rgba(255,250,234,0.4)'; ctx.lineWidth = 1.6; ctx.setLineDash([5, 8])
      for (const l of LATITUDES) { ctx.beginPath(); path(l); ctx.stroke() }
      ctx.restore()

      // land: a sandy beach band, an ink coastline, then the land itself dotted with little trees
      ctx.lineJoin = 'round'
      ctx.beginPath(); path(world.land)
      ctx.strokeStyle = C.cream; ctx.lineWidth = 9; ctx.stroke()
      ctx.strokeStyle = C.ink; ctx.lineWidth = 2.4; ctx.stroke()
      ctx.fillStyle = C.sun; ctx.fill()
      ctx.fillStyle = 'rgba(233,185,73,0.55)'
      const treeR = R * 0.011
      for (const t of world.trees) {
        const q = lift(t, 0, cx, cy)
        if (!q || q.d > 1.45) continue
        ctx.beginPath(); ctx.arc(q.x, q.y, treeR * (1 + (Math.abs(t[0] * 7) % 1) * 0.8), 0, Math.PI * 2); ctx.fill()
      }

      // cel shading: a hard-edged shadow crescent on the lower right and a soft light on the upper left
      ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip()
      ctx.fillStyle = 'rgba(66,47,14,0.17)'; ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.arc(cx - R * 0.24, cy - R * 0.28, R * 1.12, 0, Math.PI * 2, true); ctx.fill()
      const shine = ctx.createRadialGradient(cx - R * 0.45, cy - R * 0.5, 0, cx - R * 0.45, cy - R * 0.5, R * 0.9)
      shine.addColorStop(0, 'rgba(255,250,234,0.32)'); shine.addColorStop(1, 'rgba(255,250,234,0)')
      ctx.fillStyle = shine; ctx.fillRect(cx - R, cy - R, R * 2, R * 2)
      ctx.restore()
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.strokeStyle = C.ink; ctx.lineWidth = 2.5; ctx.stroke()

      // crew routes (great circles, drawn in over ~1.2s)
      for (const r of p.routes ?? []) {
        const k = clamp(age(r.key) / 1.2, 0, 1), f = geoInterpolate(r.from, r.to)
        const n = Math.max(2, Math.round(48 * k))
        const pts = Array.from({ length: n }, (_, i) => f((i / (n - 1)) * k))
        ctx.save(); ctx.strokeStyle = C.sunset; ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.setLineDash([2, 6])
        ctx.beginPath(); path({ type: 'LineString', coordinates: pts }); ctx.stroke(); ctx.restore()
      }

      // country labels: fade in facing you, nearest wins when they'd overlap
      if (p.labels) {
        ctx.save(); ctx.font = '600 12px "Fredoka Variable", system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
        ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '1.2px'
        const placed: number[][] = []
        const seen = LABELS.map(([n, at]) => ({ n, q: lift(at, 0, cx, cy) })).filter((l) => l.q && l.q.d < 1.15).sort((a, b) => a.q!.d - b.q!.d)
        for (const { n, q } of seen) {
          const t = n.toUpperCase(), w = ctx.measureText(t).width + 12, box = [q!.x - w / 2, q!.y - 8, q!.x + w / 2, q!.y + 8]
          if (placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue
          placed.push(box)
          ctx.globalAlpha = clamp((1.15 - q!.d) / 0.35, 0, 1)
          ctx.fillStyle = C.ink; ctx.fillText(t, q!.x, q!.y)
        }
        ctx.restore()
      }

      // clouds drift slower than the land, just above the surface
      const cl = lambda * CLOUD_RATIO
      for (const c of CLOUDS) {
        const q = lift([c.at[0] + cl - lambda, c.at[1]], 0.13, cx, cy)
        if (!q) continue
        const r = R * 0.062 * c.s
        const puff = (dy: number) => {
          ctx.beginPath()
          for (const [ox, oy, rr] of [[-1.1, 0.25, 0.75], [0, -0.2, 1], [1.05, 0.2, 0.8], [0.3, 0.45, 0.7]]) { ctx.moveTo(q.x + ox * r + rr * r, q.y + oy * r + dy); ctx.arc(q.x + ox * r, q.y + oy * r + dy, rr * r, 0, Math.PI * 2) }
          ctx.fill()
        }
        ctx.save(); ctx.globalAlpha = q.fade
        ctx.fillStyle = 'rgba(66,47,14,0.16)'; puff(r * 0.32) // shaded underside
        ctx.fillStyle = '#ffffff'; puff(0)
        ctx.restore()
      }

      // pins stand straight out of the surface (back ones first), each a stick with a shaded ball on top
      const hi = p.highlight ?? []
      tips = []
      const standing = p.pins
        .map((pin) => ({ pin, base: lift(pin.at, 0, cx, cy), tip: lift(pin.at, 0.2, cx, cy) }))
        .filter((x) => x.base && x.tip)
        .sort((a, b) => b.base!.d - a.base!.d)
      for (const { pin, base, tip } of standing) {
        const on = hi.includes(pin.id), tx = tip!.x, ty = tip!.y - R * 0.015
        const r = R * 0.036 * (on ? 1.45 + Math.sin(clock * 5) * 0.12 : 1)
        const [lit, mid, dark] = hi.length && !on ? ['#fbe3a0', C.gold, '#b8871c'] : ['#ffb37d', C.sunset, '#b9500d']
        ctx.save(); ctx.globalAlpha = base!.fade
        ctx.fillStyle = 'rgba(66,47,14,0.25)'; ctx.beginPath(); ctx.ellipse(base!.x, base!.y, r * 0.55, r * 0.3, 0, 0, Math.PI * 2); ctx.fill()
        ctx.strokeStyle = C.ink; ctx.lineWidth = 2.4; ctx.lineCap = 'round'
        ctx.beginPath(); ctx.moveTo(base!.x, base!.y); ctx.lineTo(tx, ty); ctx.stroke()
        const ball = ctx.createRadialGradient(tx - r * 0.35, ty - r * 0.4, r * 0.1, tx, ty, r)
        ball.addColorStop(0, lit); ball.addColorStop(0.55, mid); ball.addColorStop(1, dark)
        ctx.fillStyle = ball; ctx.beginPath(); ctx.arc(tx, ty, r, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = 'rgba(255,250,234,0.85)'; ctx.beginPath(); ctx.ellipse(tx - r * 0.35, ty - r * 0.4, r * 0.28, r * 0.18, -0.6, 0, Math.PI * 2); ctx.fill()
        ctx.restore()
        if (base!.fade > 0.5) tips.push({ pin, x: tx, y: ty })
      }

      // the crew, standing in their home cities
      for (const m of p.people ?? []) {
        const q = lift(m.at, 0.05, cx, cy)
        if (!q) continue
        const g = clamp(age(m.key) / 0.35, 0, 1), r = R * 0.055 * (g < 1 ? 1.25 - 0.25 * g : 1) * g
        const [bg, fg] = TONE[m.tone]
        ctx.save(); ctx.globalAlpha = q.fade
        ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2); ctx.fill()
        ctx.strokeStyle = C.cream; ctx.lineWidth = 2; ctx.stroke()
        ctx.fillStyle = fg; ctx.font = `600 ${Math.round(r * 1.05)}px "Fredoka Variable", system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
        ctx.fillText(m.initial, q.x, q.y + 1); ctx.restore()
      }

      for (const t of p.tags ?? []) {
        const q = lift(t.at, 0, cx, cy)
        if (q) label(q.x + (t.nudge?.[0] ?? 0), q.y + R * 0.11 + (t.nudge?.[1] ?? 0), t.text, !!t.strong, q.fade, 0.6 + 0.4 * clamp(age(t.key) / 0.3, 0, 1))
      }

      ring(0, Math.PI)
      if (z >= 0) plane()
      // forget anything that left the scene, so it grows in again when it comes back
      for (const k of born.keys()) if (!seen.has(k)) born.delete(k)
      seen = new Set()
    }

    // drag to spin; a click (no real movement) on a pin picks it
    const local = (e: PointerEvent) => { const b = canvas.getBoundingClientRect(); const k = size / b.width; return { x: (e.clientX - b.left) * k, y: (e.clientY - b.top) * k } }
    const near = (x: number, y: number) => {
      let best: (typeof tips)[number] | null = null, bd = (size * 0.04) ** 2
      for (const t of tips) { const d = (t.x - x) ** 2 + (t.y - y) ** 2; if (d < bd) { bd = d; best = t } }
      return best
    }
    let down: { x: number; y: number; moved: number } | null = null
    const onDown = (e: PointerEvent) => { down = { ...local(e), moved: 0 }; canvas.setPointerCapture(e.pointerId) }
    const onMove = (e: PointerEvent) => {
      const at = local(e)
      if (down) {
        const dx = at.x - down.x, dy = at.y - down.y
        down.moved += Math.abs(dx) + Math.abs(dy)
        if (down.moved > 4) { dragging = true; setHover(null); lambda += dx * (180 / size); phi = clamp(phi - dy * (120 / size), -55, 35) }
        down.x = at.x; down.y = at.y
        return
      }
      const t = near(at.x, at.y)
      setHover((h) => (t ? (h?.pin.id === t.pin.id && Math.abs(h.x - t.x) < 1 && Math.abs(h.y - t.y) < 1 ? h : { ...t }) : null))
      canvas.style.cursor = t && propsRef.current.onPick ? 'pointer' : 'grab'
    }
    const onUp = (e: PointerEvent) => {
      if (down && down.moved <= 4) { const t = near(down.x, down.y); if (t) propsRef.current.onPick?.(t.pin) }
      if (dragging) idleUntil = performance.now() + 1500
      dragging = false; down = null
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)
    }
    const onLeave = () => { if (!down) setHover(null) }
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp); canvas.addEventListener('pointerleave', onLeave)

    // only animate while on screen
    let visible = true
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting })
    io.observe(canvas)
    let raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect()
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp); canvas.removeEventListener('pointerleave', onLeave)
    }
  }, [world])

  return (
    <div ref={wrapRef} className={`relative aspect-square w-full select-none ${props.className ?? ''}`}>
      <canvas ref={canvasRef} role="img" aria-label={props.ariaLabel ?? 'a spinning globe with a plane looping around it'} className="absolute inset-0 size-full touch-none" style={{ cursor: 'grab' }} />
      {hover && (
        <span className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-pill bg-cream px-3 py-1 text-sm font-semibold whitespace-nowrap shadow-[0_6px_16px_rgb(66_47_14/0.25)]" style={{ left: hover.x, top: hover.y - 12 }}>
          {hover.pin.emoji} {hover.pin.name}
        </span>
      )}
    </div>
  )
}
