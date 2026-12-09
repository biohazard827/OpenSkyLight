import { mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  googleDriveFolderId,
  listGoogleDrive,
  listOneDrive,
  mirrorPhotos,
  oneDriveShareId
} from '../../src/main/kiosk/remotePhotos'

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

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
  it('lists OneDrive images across pages and prefers the large thumbnail', async () => {
    const pages: Record<string, unknown> = {
      first: {
        value: [
          { id: 'A!1', name: 'a.heic', file: { mimeType: 'image/heic' }, thumbnails: [{ large: { url: 'https://t/a' } }] },
          { id: 'A!2', name: 'doc.pdf', file: { mimeType: 'application/pdf' } }
        ],
        '@odata.nextLink': 'https://next'
      },
      next: { value: [{ id: 'B!3', name: 'b.png', file: { mimeType: 'image/png' }, '@content.downloadUrl': 'https://d/b' }] }
    }
    const photos = await listOneDrive('https://1drv.ms/f/x', async (url) => json(url === 'https://next' ? pages.next : pages.first))
    expect(photos).toEqual([
      { file: 'A_1.jpg', url: 'https://t/a' },
      { file: 'B_3.png', url: 'https://d/b' }
    ])
  })

  it('explains an inaccessible OneDrive link', async () => {
    await expect(listOneDrive('https://1drv.ms/f/x', async () => json({}, 403))).rejects.toThrow(/Anyone with the link/)
  })

  it('lists Google Drive images and requires a key', async () => {
    const photos = await listGoogleDrive(
      'https://drive.google.com/drive/folders/FOLDER1',
      'KEY',
      async () => json({ files: [{ id: 'f1', name: 'x.jpg' }] })
    )
    expect(photos[0].file).toBe('f1.jpg')
    expect(photos[0].url).toContain('alt=media')
    await expect(listGoogleDrive('https://drive.google.com/drive/folders/F', '', async () => json({}))).rejects.toThrow(/API key/)
  })
})

describe('mirrorPhotos', () => {
  it('downloads new photos, keeps existing ones and removes stale files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'osl-photos-'))
    await writeFile(join(dir, 'old.jpg'), 'x')
    await writeFile(join(dir, 'keep.jpg'), 'x')
    const fetched: string[] = []
    const count = await mirrorPhotos(
      [
        { file: 'keep.jpg', url: 'https://u/keep' },
        { file: 'new.jpg', url: 'https://u/new' }
      ],
      dir,
      async (url) => {
        fetched.push(url)
        return new Response(Buffer.from('imgdata'))
      }
    )
    expect(count).toBe(2)
    expect(fetched).toEqual(['https://u/new'])
    expect((await readdir(dir)).sort()).toEqual(['keep.jpg', 'new.jpg'])
  })
})
