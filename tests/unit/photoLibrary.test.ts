import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, protocol: {}, net: {}, screen: {} }))

import { createPhotoLibrary } from '../../src/main/kiosk/photoLibrary'

function fakeSettings(all: Record<string, unknown>) {
  const state = { ...all }
  return {
    getAll: () => state,
    set: vi.fn((patch: Record<string, unknown>) => Object.assign(state, patch))
  } as never
}

describe('photoLibrary migrateLegacy', () => {
  it('folds the old screensaver folder and single cloud link into sources', () => {
    const settings = fakeSettings({
      screensaver: { folder: '/pics', idleMinutes: 5 },
      photos: { source: 'onedrive', link: 'https://1drv.ms/f/x', keepCopies: false, quality: 'display' }
    })
    createPhotoLibrary(settings).migrateLegacy()
    const s = (settings as never as { getAll: () => any }).getAll()
    expect(s.photos.sources.map((x: any) => [x.type, x.location])).toEqual([
      ['folder', '/pics'],
      ['onedrive', 'https://1drv.ms/f/x']
    ])
    expect(s.screensaver.folder).toBeNull()
  })

  it('leaves existing sources alone', () => {
    const settings = fakeSettings({
      screensaver: { folder: null, idleMinutes: 5 },
      photos: { sources: [{ id: 'a', type: 'gdrive', location: 'L' }], keepCopies: false, quality: 'display', shuffle: true }
    })
    createPhotoLibrary(settings).migrateLegacy()
    expect((settings as any).set).not.toHaveBeenCalled()
  })
})
