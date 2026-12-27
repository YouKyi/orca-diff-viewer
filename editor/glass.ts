/** One step of a critically damped spring: no bounce, and exact whatever the interval. */
export function step(x: number, v: number, target: number, seconds: number, response: number): [number, number] {
  const w = (2 * Math.PI) / response
  const d = x - target
  const c = v + w * d
  const decay = Math.exp(-w * seconds)
  return [target + (d + c * seconds) * decay, (v - w * c * seconds) * decay]
}

/** Animated value that can be redirected mid-flight: it keeps its position and velocity. */
export function spring(value: number, apply: (value: number) => void, response = 0.32) {
  let [x, v, target, last, frame] = [value, 0, value, 0, 0]
  const jump = (to: number) => {
    cancelAnimationFrame(frame)
    ;[x, v, target, frame] = [to, 0, to, 0]
    apply(x)
  }
  const tick = (now: number) => {
    ;[x, v] = step(x, v, target, Math.max(0, now - last) / 1000, response)
    last = now
    const near = Math.max(1, Math.abs(target)) * 0.001
    if (Math.abs(x - target) < near && Math.abs(v) < near * 10) return jump(target)
    apply(x)
    frame = requestAnimationFrame(tick)
  }
  const to = (next: number) => {
    // Hidden page: requestAnimationFrame is suspended, so go straight to the result.
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return jump(next)
    target = next
    if (frame) return
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }
  return { to, jump, get target() { return target } }
}

const SVG = 'http://www.w3.org/2000/svg'
const svg = (tag: string, attributes: Record<string, string | number>) => {
  const node = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

/** Displacement map of a rounded rectangle: neutral at the center, pulled inwards near the edge. */
export function lensMap(width: number, height: number, radius: number, bezel: number): Uint8ClampedArray<ArrayBuffer> {
  const map = new Uint8ClampedArray(width * height * 4)
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const px = x + 0.5 - width / 2
      const py = y + 0.5 - height / 2
      const qx = Math.abs(px) - width / 2 + radius
      const qy = Math.abs(py) - height / 2 + radius
      const corner = Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
      const inside = radius - corner - Math.min(Math.max(qx, qy), 0)
      const pull = inside >= bezel ? 0 : (1 - Math.max(0, inside) / bezel) ** 2
      const [nx, ny] = corner > 0 ? [Math.max(qx, 0) / corner, Math.max(qy, 0) / corner] : qx > qy ? [1, 0] : [0, 1]
      map[i] = 128 - Math.sign(px) * nx * pull * 127
      map[i + 1] = 128 - Math.sign(py) * ny * pull * 127
      map[i + 2] = 128
      map[i + 3] = 255
    }
  }
  return map
}

let defs: Element | undefined
let count = 0
/** Refracts what passes behind the edge of the element; the map is rebuilt once its size settles. */
export function lens(node: HTMLElement, strength = 36, bezel = 14): void {
  if (matchMedia('(prefers-reduced-transparency: reduce)').matches) return
  if (!defs) {
    defs = svg('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute' })
    document.body.append(defs)
  }
  const id = `lens-${++count}`
  const filter = svg('filter', { id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' })
  const image = svg('feImage', { x: 0, y: 0, result: 'map', preserveAspectRatio: 'none' })
  filter.append(image, svg('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: strength, xChannelSelector: 'R', yChannelSelector: 'G' }))
  defs.append(filter)
  const canvas = document.createElement('canvas')
  let timer = 0
  let size = ''
  new ResizeObserver(() => {
    const [width, height] = [node.offsetWidth, node.offsetHeight]
    if (!width || !height || size === `${width}x${height}`) return
    size = `${width}x${height}`
    node.style.removeProperty('--lens')
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      const radius = Math.min(parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0, width / 2, height / 2)
      Object.assign(canvas, { width, height })
      canvas.getContext('2d')!.putImageData(new ImageData(lensMap(width, height, radius, Math.min(bezel, height / 2)), width, height), 0, 0)
      image.setAttribute('width', String(width))
      image.setAttribute('height', String(height))
      image.setAttribute('href', canvas.toDataURL())
      node.style.setProperty('--lens', `url("#${id}")`)
    }, 80)
  }).observe(node)
}
