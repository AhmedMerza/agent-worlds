/** The live phone screen's pure parts: codec string, pointer position, key mapping. PhoneScreen.vue does the I/O. */

/** WebCodecs' codec string ("avc1.PPCCLL") from the SPS in scrcpy's H.264 config packet; null when there is none. */
export function avcCodec(config: Uint8Array): string | null {
  for (let i = 0; i + 4 < config.length; i++) {
    const start = config[i] === 0 && config[i + 1] === 0 && (config[i + 2] === 1 ? 3 : config[i + 2] === 0 && config[i + 3] === 1 ? 4 : 0)
    if (!start) continue
    const n = i + start
    if ((config[n] & 0x1f) === 7 && n + 3 < config.length) {
      const hex = (b: number) => b.toString(16).padStart(2, '0')
      return `avc1.${hex(config[n + 1])}${hex(config[n + 2])}${hex(config[n + 3])}`
    }
  }
  return null
}

/**
 * A pointer on the drawn screen, in the phone's video pixels (clamped to the frame). The picture is fitted inside the
 * element (object-fit: contain, as in full screen), so bars around it are measured out.
 */
export function toVideo(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }, w: number, h: number): { x: number; y: number } {
  const scale = Math.min(rect.width / w, rect.height / h)
  const left = rect.left + (rect.width - w * scale) / 2, top = rect.top + (rect.height - h * scale) / 2
  const clamp = (v: number, max: number) => Math.min(max - 1, Math.max(0, Math.round(v)))
  return { x: clamp((clientX - left) / scale, w), y: clamp((clientY - top) / scale, h) }
}

export type ControlMsg = { t: 'touch'; a: 0 | 1 | 2; x: number; y: number } | { t: 'key'; k: string } | { t: 'text'; s: string } | { t: 'back' } | { t: 'rotate' }

const KEYS: Record<string, string> = { Enter: 'enter', Backspace: 'del', Delete: 'forwardDel', Tab: 'tab', Escape: 'back', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
/** A key typed while the screen has focus: characters become text, editing and arrow keys become Android keys. */
export function keyMessage(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): ControlMsg | null {
  // Leave browser shortcuts (copy, paste, reload) alone; Ctrl+Alt is AltGr on Windows and Linux, which types @ € { [.
  if ((e.ctrlKey && !e.altKey) || e.metaKey) return null
  if (e.key === 'Escape') return { t: 'back' }
  if (KEYS[e.key]) return { t: 'key', k: KEYS[e.key] }
  if ([...e.key].length === 1) return { t: 'text', s: e.key }
  return null
}

/** Flags byte the server puts before each video packet. */
export const CONFIG = 1, KEY = 2
