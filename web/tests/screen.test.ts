import { describe, expect, it } from 'vitest'
import { avcCodec, keyMessage, toVideo } from '../src/screen'

describe('avcCodec', () => {
  it('reads profile, constraints and level from the SPS after a 4- or 3-byte start code', () => {
    // SPS (type 7) High profile 0x64, constraints 0x00, level 0x28 (4.0), then a PPS
    expect(avcCodec(new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac, 0, 0, 0, 1, 0x68, 0xee]))).toBe('avc1.640028')
    expect(avcCodec(new Uint8Array([0, 0, 1, 0x27, 0x42, 0xc0, 0x1f, 0x9a]))).toBe('avc1.42c01f')
  })
  it('skips other NAL units and returns null without an SPS', () => {
    expect(avcCodec(new Uint8Array([0, 0, 0, 1, 0x68, 0xee, 0, 0, 0, 1, 0x67, 0x4d, 0x40, 0x1e]))).toBe('avc1.4d401e')
    expect(avcCodec(new Uint8Array([0, 0, 0, 1, 0x65, 1, 2, 3]))).toBeNull()
    expect(avcCodec(new Uint8Array([0, 0, 0, 1, 0x67, 0x64]))).toBeNull()
  })
})

describe('toVideo', () => {
  const rect = { left: 100, top: 50, width: 360, height: 800 }
  it('scales the drawn size to the phone frame', () => {
    expect(toVideo(100 + 180, 50 + 400, rect, 1080, 2400)).toEqual({ x: 540, y: 1200 })
  })
  it('measures out the bars when the picture is fitted into a wider box (full screen)', () => {
    // 1080×2400 fitted into 1600×900: drawn 405×900, starting 597.5 px in
    expect(toVideo(597.5 + 202.5, 450, { left: 0, top: 0, width: 1600, height: 900 }, 1080, 2400)).toEqual({ x: 540, y: 1200 })
    expect(toVideo(100, 450, { left: 0, top: 0, width: 1600, height: 900 }, 1080, 2400).x).toBe(0)
  })
  it('clamps a drag that leaves the screen', () => {
    expect(toVideo(0, 2000, rect, 1080, 2400)).toEqual({ x: 0, y: 2399 })
  })
})

describe('keyMessage', () => {
  const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => keyMessage({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods })
  it('types characters, including non-Latin ones', () => {
    expect(k('a')).toEqual({ t: 'text', s: 'a' })
    expect(k('ب')).toEqual({ t: 'text', s: 'ب' })
  })
  it('maps editing keys and Escape to Back', () => {
    expect(k('Backspace')).toEqual({ t: 'key', k: 'del' })
    expect(k('Enter')).toEqual({ t: 'key', k: 'enter' })
    expect(k('Escape')).toEqual({ t: 'back' })
  })
  it('leaves browser shortcuts and lone modifiers alone', () => {
    expect(k('c', { metaKey: true })).toBeNull()
    expect(k('v', { ctrlKey: true })).toBeNull()
    expect(k('Shift')).toBeNull()
  })
  it('types AltGr characters (Ctrl+Alt on Windows and Linux)', () => {
    expect(k('@', { ctrlKey: true, altKey: true })).toEqual({ t: 'text', s: '@' })
  })
})
