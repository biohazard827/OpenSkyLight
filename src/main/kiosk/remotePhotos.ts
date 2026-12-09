import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Remote photo sources (read-only). A shared OneDrive or Google Drive folder is listed,
 * then its images are mirrored into a local cache folder, so the tile and screensaver
 * keep working offline and only ever read local files.
 */

export interface RemotePhoto {
  /** stable cache file name including extension */
  file: string
  url: string
}

export type FetchLike = (url: string) => Promise<Response>

const MAX_PHOTOS = 500
const MAX_PHOTO_BYTES = 30 * 1024 * 1024
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i

function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)
}

export function oneDriveShareId(link: string): string {
  return 'u!' + Buffer.from(link.trim(), 'utf8').toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-')
}

export function googleDriveFolderId(link: string): string | null {
  const m = /\/folders\/([\w-]+)/.exec(link) ?? /[?&]id=([\w-]+)/.exec(link)
  return m ? m[1] : null
}

async function getJson(fetchFn: FetchLike, url: string): Promise<Record<string, unknown>> {
  const res = await fetchFn(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as Record<string, unknown>
}

interface OneDriveItem {
  id: string
  name: string
  file?: { mimeType?: string }
  thumbnails?: { large?: { url?: string } }[]
  '@content.downloadUrl'?: string
}

export async function listOneDrive(link: string, fetchFn: FetchLike): Promise<RemotePhoto[]> {
  const photos: RemotePhoto[] = []
  let next: string | null =
    `https://api.onedrive.com/v1.0/shares/${oneDriveShareId(link)}/driveItem/children?$expand=thumbnails&$top=200`
  try {
    while (next && photos.length < MAX_PHOTOS) {
      const page = await getJson(fetchFn, next)
      for (const item of (page.value as OneDriveItem[] | undefined) ?? []) {
        if (!item.file?.mimeType?.startsWith('image/')) continue
        // the "large" thumbnail is a ≤1920px JPEG — plenty for a display and far lighter than a camera original
        const thumb = item.thumbnails?.[0]?.large?.url
        const url = thumb ?? item['@content.downloadUrl']
        if (!url) continue
        const ext = thumb ? '.jpg' : (/\.\w+$/.exec(item.name)?.[0].toLowerCase() ?? '.jpg')
        photos.push({ file: `${safeName(item.id)}${ext}`, url })
      }
      next = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : null
    }
  } catch (err) {
    const msg = (err as Error).message
    if (msg === 'HTTP 401' || msg === 'HTTP 403' || msg === 'HTTP 404') {
      throw new Error('OneDrive could not open that link — it must be a personal OneDrive folder shared with "Anyone with the link"')
    }
    throw err
  }
  return photos
}

export async function listGoogleDrive(link: string, apiKey: string, fetchFn: FetchLike): Promise<RemotePhoto[]> {
  const folderId = googleDriveFolderId(link)
  if (!folderId) throw new Error('That does not look like a Google Drive folder link')
  if (!apiKey.trim()) throw new Error('A Google API key is required for Google Drive folders')
  const photos: RemotePhoto[] = []
  let pageToken = ''
  try {
    while (photos.length < MAX_PHOTOS) {
      const q = encodeURIComponent(`'${folderId}' in parents and mimeType contains 'image/' and trashed = false`)
      const url =
        `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=200&fields=nextPageToken,files(id,name)` +
        `&key=${encodeURIComponent(apiKey.trim())}` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '')
      const page = await getJson(fetchFn, url)
      for (const f of (page.files as { id: string; name: string }[] | undefined) ?? []) {
        const ext = IMAGE_EXT.exec(f.name)?.[0].toLowerCase() ?? '.jpg'
        photos.push({
          file: `${safeName(f.id)}${ext}`,
          url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?alt=media&key=${encodeURIComponent(apiKey.trim())}`
        })
      }
      pageToken = typeof page.nextPageToken === 'string' ? page.nextPageToken : ''
      if (!pageToken) break
    }
  } catch (err) {
    const msg = (err as Error).message
    if (msg === 'HTTP 400' || msg === 'HTTP 403' || msg === 'HTTP 404') {
      throw new Error('Google Drive refused the request — check the API key (Drive API enabled) and that the folder is shared with "Anyone with the link"')
    }
    throw err
  }
  return photos
}

/** Mirrors `photos` into `dir`: downloads missing files, removes ones no longer in the source. */
export async function mirrorPhotos(photos: RemotePhoto[], dir: string, fetchFn: FetchLike): Promise<number> {
  await mkdir(dir, { recursive: true })
  const have = new Set(await readdir(dir))
  const want = new Set(photos.map((p) => p.file))
  for (const photo of photos) {
    if (have.has(photo.file)) continue
    try {
      const res = await fetchFn(photo.url)
      if (!res.ok) continue
      const body = Buffer.from(await res.arrayBuffer())
      if (body.length === 0 || body.length > MAX_PHOTO_BYTES) continue
      const tmp = join(dir, `${photo.file}.part`)
      await writeFile(tmp, body)
      await rename(tmp, join(dir, photo.file))
    } catch {
      // skip this photo; it is retried on the next sync
    }
  }
  for (const name of have) {
    if (!want.has(name)) await rm(join(dir, name), { force: true })
  }
  return photos.length
}
