import '@testing-library/jest-dom/vitest'

const frameQueue = new Map<number, FrameRequestCallback>()
let nextFrameId = 0
let frameTs = 1000

const g = globalThis as unknown as Record<string, unknown>
g.requestAnimationFrame = (cb: FrameRequestCallback): number => {
  const id = ++nextFrameId
  frameQueue.set(id, cb)
  return id
}
g.cancelAnimationFrame = (id: number): void => {
  frameQueue.delete(id)
}

declare global {
  interface Window {
    __pumpReveal: (maxFrames?: number) => void
    __frameQueueSize: () => number
    __setAutoPump: (on: boolean) => void
  }
}
window.__frameQueueSize = (): number => frameQueue.size
window.__pumpReveal = (maxFrames = 120): void => {
  for (let i = 0; i < maxFrames && frameQueue.size > 0; i++) {
    const batch = [...frameQueue.values()]
    frameQueue.clear()
    frameTs += 16.7
    try {
      batch.forEach((cb) => cb(frameTs))
    } catch (err) {
      // eslint-disable-next-line no-console
      console.log('[pump-probe] frame error:', (err as Error)?.message)
    }
  }
}

let autoPump = true
window.__setAutoPump = (on: boolean): void => {
  autoPump = on
}
const mo = new MutationObserver(() => {
  if (autoPump) window.__pumpReveal()
})
mo.observe(document.body, {childList: true, characterData: true, subtree: true})
