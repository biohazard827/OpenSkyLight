import { mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PhotoCache,
  cacheFileName,
  copyBlockedReason,
  estimateCopyBytes,
  exifOrientation,
  keepExif,
  googleDriveFolderId,
  listGoogleDrive,
  listOneDrive,
  mirrorPhotos,
  oneDriveShareId,
  type FetchLike,
  type PhotoContext,
  type RemotePhoto
} from '../../src/main/kiosk/remotePhotos'

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
const ctxFor = (fetchFn: FetchLike): PhotoContext => ({ fetchFn, resize: (b, w) => Buffer.from(`fit${w}:${b.toString()}`) })
const photo = (id: string, size: number | null, ext = '.jpg'): RemotePhoto => ({
  id,
  originalExt: ext,
  size,
  load: async (fit) => Buffer.from(fit ? `fit-${id}` : `orig-${id}`)
})

describe('share links', () => {
  it('encodes a OneDrive link as a url-safe share id', () => {
    const id = oneDriveShareId('https://1drv.ms/f/s!abc?e=x/y+z')
    expect(id.startsWith('u!')).toBe(true)
    expect(id).not.toMatch(/[=/+]/)
  })

  it('extracts a Google Drive folder id', () => {
    expect(googleDriveFolderId('https://drive.google.com/drive/folders/1AbC-d_E?usp=sharing')).toBe('1AbC-d_E')
    expect(googleDriveFolderId('https://drive.google.com/open?id=1AbC-d_E')).toBe('1AbC-d_E')
    expect(googleDriveFolderId('https://example.com/nope')).toBeNull()
  })
})

describe('listing', () => {
  it('lists OneDrive images across pages with their original size', async () => {
    const pages: Record<string, unknown> = {
      first: {
        value: [
          { id: 'A!1', name: 'a.jpg', size: 100, file: { mimeType: 'image/jpeg' }, '@content.downloadUrl': 'https://d/a' },
          { id: 'A!2', name: 'doc.pdf', file: { mimeType: 'application/pdf' } },
          { id: 'A!3', name: 'p.heic', file: { mimeType: 'image/heic' }, '@content.downloadUrl': 'https://d/p' }
        ],
        '@odata.nextLink': 'https://next'
      },
      next: { value: [{ id: 'B!3', name: 'b.png', size: 50, file: { mimeType: 'image/png' }, '@content.downloadUrl': 'https://d/b' }] }
    }
    const photos = await listOneDrive(
      'https://1drv.ms/f/s!x',
      ctxFor(async (url) => (url.startsWith('https://d/') ? new Response('raw') : json(url === 'https://next' ? pages.next : pages.first)))
    )
    expect(photos.map((p) => [p.id, p.originalExt, p.size])).toEqual([
      ['A_1', '.jpg', 100],
      ['B_3', '.png', 50]
    ])
    expect((await photos[0].load(null)).toString()).toBe('raw')
    expect((await photos[0].load({ maxW: 1920, maxH: 1080 })).toString()).toBe('fit1920:raw')
  })

  it('opens a newer OneDrive link through its session cookie', async () => {
    const calls: string[] = []
    const fetchFn: FetchLike = async (url, init) => {
      calls.push(url)
      if (url.startsWith('https://api.onedrive.com')) return json({}, 401)
      if (url.startsWith('https://1drv.ms')) {
        return new Response(null, { status: 301, headers: { location: 'https://onedrive.live.com/s?x=1' } })
      }
      if (url === 'https://onedrive.live.com/s?x=1') {
        const headers = new Headers({ location: '/?spopath=/personal/abc/Documents/My%20Pics' })
        headers.append('set-cookie', 'FedAuth=tok123; path=/; secure')
        return new Response(null, { status: 302, headers })
      }
      if (url.startsWith('https://onedrive.live.com/?spopath')) return new Response('page')
      if (url.includes('/_api/web/GetFolderByServerRelativePath')) {
        expect(init?.headers?.cookie).toContain('FedAuth=tok123')
        expect(decodeURIComponent(url)).toContain("decodedurl='/personal/abc/Documents/My Pics'")
        return json({ value: [{ Name: 'a.jpg', Length: '2048', ServerRelativeUrl: '/personal/abc/Documents/My Pics/a.jpg', UniqueId: 'guid-1' }] })
      }
      return new Response('bytes')
    }
    const photos = await listOneDrive('https://1drv.ms/f/c/abc/xyz', ctxFor(fetchFn))
    expect(photos).toHaveLength(1)
    expect(photos[0].size).toBe(2048)
    expect((await photos[0].load(null)).toString()).toBe('bytes')
  })

  it('explains an inaccessible OneDrive link', async () => {
    await expect(listOneDrive('https://1drv.ms/f/x', ctxFor(async () => json({}, 403)))).rejects.toThrow(/Anyone with the link/)
  })

  it('lists Google Drive images (including HEIC) without an API key and sizes the request', async () => {
    const html =
      `<div id="entry-${'a'.repeat(25)}"><div class="x"><div class="flip-entry-title">IMG_1.HEIC</div></div></div>` +
      `<div id="entry-${'b'.repeat(25)}"><div class="flip-entry-title">notes.docx</div></div>`
    const urls: string[] = []
    const photos = await listGoogleDrive(
      'https://drive.google.com/drive/folders/FOLDER1',
      ctxFor(async (url) => {
        urls.push(url)
        return url.includes('embeddedfolderview') ? new Response(html) : new Response('img')
      })
    )
    expect(photos.map((p) => p.id)).toEqual(['a'.repeat(25)])
    await photos[0].load({ maxW: 1920, maxH: 1080 })
    await photos[0].load(null)
    expect(urls.at(-2)).toMatch(/=w1920-h1080$/)
    expect(urls.at(-1)).toMatch(/=s0$/)
  })
})

describe('copy mode', () => {
  it('estimates fitted copies far smaller than originals', () => {
    const list = [photo('a', 8_000_000), photo('b', null)]
    expect(estimateCopyBytes(list, true)).toBe(8_000_000 + 4 * 1024 * 1024)
    expect(estimateCopyBytes(list, false)).toBe(2 * 1024 * 1024)
  })

  it('blocks copies above half of the free space', () => {
    expect(copyBlockedReason(4e9, 10e9)).toBeNull()
    expect(copyBlockedReason(6e9, 10e9)).toMatch(/streaming instead/)
  })

  it('downloads new photos, keeps existing ones and removes stale files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'osl-photos-'))
    await writeFile(join(dir, 'old.jpg'), 'x')
    await writeFile(join(dir, 'keep.jpg'), 'x')
    const count = await mirrorPhotos([photo('keep', 1), photo('new', 1)], dir, { maxW: 100, maxH: 100 })
    expect(count).toBe(2)
    expect((await readdir(dir)).sort()).toEqual(['keep.jpg', 'new.jpg'])
  })

  it('keeps the original extension when saving full quality', () => {
    expect(cacheFileName(photo('p', 1, '.png'), true)).toBe('p.png')
    expect(cacheFileName(photo('p', 1, '.png'), false)).toBe('p.jpg')
  })
})

describe('PhotoCache', () => {
  it('evicts the least recently used photo beyond its item limit', () => {
    const cache = new PhotoCache(2, 1000)
    cache.set('a', Buffer.from('1'))
    cache.set('b', Buffer.from('2'))
    cache.get('a')
    cache.set('c', Buffer.from('3'))
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBeDefined()
  })

  it('evicts by total bytes', () => {
    const cache = new PhotoCache(10, 10)
    cache.set('a', Buffer.alloc(6))
    cache.set('b', Buffer.alloc(6))
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBeDefined()
  })
})

describe('EXIF rotation', () => {
  // SOI + APP1("Exif", big-endian TIFF, one IFD entry: Orientation=6) + SOS marker
  const tiff = Buffer.from('4d4d002a000000080001011200030000000100060000' + '00000000', 'hex')
  const app1Body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, app1Body.length + 2]), app1Body])
  const original = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0, 2])])
  const jfif = Buffer.from([0xff, 0xe0, 0, 4, 0x4a, 0x46])
  const encoded = Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, Buffer.from([0xff, 0xda, 0, 2])])

  it('reads the orientation, defaulting to upright', () => {
    expect(exifOrientation(original)).toBe(6)
    expect(exifOrientation(encoded)).toBe(1)
  })

  it('copies the EXIF block into a re-encoded JPEG after its JFIF header', () => {
    const out = keepExif(original, encoded)
    expect(exifOrientation(out)).toBe(6)
    expect(out.subarray(2, 2 + jfif.length)).toEqual(jfif)
  })

  it('leaves the image alone when the original has no EXIF', () => {
    expect(keepExif(encoded, encoded)).toBe(encoded)
  })
})