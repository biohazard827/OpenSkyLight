import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Remote photo sources (read-only): a shared OneDrive or Google Drive folder.
 * The folder is listed, then photos are either streamed on demand (default) or mirrored
 * into a local cache folder ("keep copies"). Photos are fitted to the display size so
 * a 4000px camera original is never held in memory or on disk when 1080p is enough.
 */

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; redirect?: 'manual' | 'follow' }
) => Promise<Response>

/** Shrinks an encoded image to fit within w×h and returns JPEG bytes; null when it cannot be decoded. */
export type Resizer = (data: Buffer, maxW: number, maxH: number) => Buffer | null

export interface FitSize {
  maxW: number
  maxH: number
}

export interface PhotoContext {
  fetchFn: FetchLike
  resize: Resizer
}

export interface RemotePhoto {
  /** stable id, safe as a file name */
  id: string
  /** extension of the file as it is saved when kept at full quality */
  originalExt: string
  /** bytes of the original when the service reports it */
  size: number | null
  /** fetches the photo — fitted to `fit`, or the untouched original when `fit` is null */
  load: (fit: FitSize | null) => Promise<Buffer>
}

const MAX_PHOTOS = 500
const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024
const ESTIMATED_ORIGINAL_BYTES = 4 * 1024 * 1024
const ESTIMATED_FITTED_BYTES = 1024 * 1024
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36'
const DECODABLE = /\.(jpe?g|png|webp|gif|bmp)$/i
const CONVERTIBLE = /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i

function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)
}

function extOf(name: string): string {
  return DECODABLE.exec(name)?.[0].toLowerCase().replace('.jpeg', '.jpg') ?? '.jpg'
}

/** File name a photo is stored under in the copy cache. */
export function cacheFileName(photo: RemotePhoto, original: boolean): string {
  return `${photo.id}${original ? photo.originalExt : '.jpg'}`
}

export function oneDriveShareId(link: string): string {
  return 'u!' + Buffer.from(link.trim(), 'utf8').toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-')
}

export function googleDriveFolderId(link: string): string | null {
  const m = /\/folders\/([\w-]+)/.exec(link) ?? /[?&]id=([\w-]+)/.exec(link)
  return m ? m[1] : null
}

async function download(fetchFn: FetchLike, url: string, headers?: Record<string, string>): Promise<Buffer> {
  const res = await fetchFn(url, headers ? { headers } : undefined)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = Buffer.from(await res.arrayBuffer())
  if (body.length === 0) throw new Error('empty response')
  if (body.length > MAX_DOWNLOAD_BYTES) throw new Error('photo too large')
  return body
}

async function getJson(fetchFn: FetchLike, url: string, headers?: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetchFn(url, headers ? { headers } : undefined)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as Record<string, unknown>
}

/** Finds the EXIF (APP1) segment of a JPEG, including its marker and length bytes. */
function exifSegment(jpeg: Buffer): Buffer | null {
  let i = 2
  while (i + 4 <= jpeg.length && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
    if (jpeg[i] !== 0xff) return null
    const marker = jpeg[i + 1]
    if (marker === 0xda) return null
    const len = jpeg.readUInt16BE(i + 2)
    if (marker === 0xe1 && jpeg.toString('latin1', i + 4, i + 8) === 'Exif') return jpeg.subarray(i, i + 2 + len)
    i += 2 + len
  }
  return null
}

/** EXIF orientation (1–8) of a JPEG; 1 when absent. */
export function exifOrientation(jpeg: Buffer): number {
  const seg = exifSegment(jpeg)
  if (!seg || seg.length < 20) return 1
  const tiff = 10
  const le = seg.toString('latin1', tiff, tiff + 2) === 'II'
  const u16 = (o: number): number => (le ? seg.readUInt16LE(o) : seg.readUInt16BE(o))
  const u32 = (o: number): number => (le ? seg.readUInt32LE(o) : seg.readUInt32BE(o))
  try {
    const ifd = tiff + u32(tiff + 4)
    for (let k = 0, n = u16(ifd); k < n; k++) {
      const entry = ifd + 2 + k * 12
      if (u16(entry) === 0x0112) return u16(entry + 8)
    }
  } catch {
    // truncated EXIF: treat as upright
  }
  return 1
}

/**
 * Re-encoding drops EXIF, which would turn phone portraits sideways. Copying the original's
 * EXIF block into the new JPEG keeps its rotation so the browser still displays it upright.
 */
export function keepExif(original: Buffer, encoded: Buffer): Buffer {
  const seg = exifSegment(original)
  if (!seg || encoded[0] !== 0xff || encoded[1] !== 0xd8) return encoded
  // JFIF (APP0) must stay first
  const at = encoded[2] === 0xff && encoded[3] === 0xe0 ? 4 + encoded.readUInt16BE(4) : 2
  return Buffer.concat([encoded.subarray(0, at), seg, encoded.subarray(at)])
}
function fitOrOriginal(ctx: PhotoContext, data: Buffer, fit: FitSize | null): Buffer {
  if (!fit) return data
  const out = ctx.resize(data, fit.maxW, fit.maxH)
  if (!out) throw new Error('could not decode image')
  return out
}

// ---------- OneDrive ----------

interface OneDriveItem {
  id: string
  name: string
  size?: number
  file?: { mimeType?: string }
  '@content.downloadUrl'?: string
}

/** Classic public shares API (older links such as 1drv.ms/f/s!…). */
async function listOneDriveShares(link: string, ctx: PhotoContext): Promise<RemotePhoto[]> {
  const photos: RemotePhoto[] = []
  let next: string | null = `https://api.onedrive.com/v1.0/shares/${oneDriveShareId(link)}/driveItem/children?$top=200`
  while (next && photos.length < MAX_PHOTOS) {
    const page = await getJson(ctx.fetchFn, next)
    for (const item of (page.value as OneDriveItem[] | undefined) ?? []) {
      if (!item.file?.mimeType?.startsWith('image/') || !DECODABLE.test(item.name)) continue
      const url = item['@content.downloadUrl']
      if (!url) continue
      photos.push({
        id: safeName(item.id),
        originalExt: extOf(item.name),
        size: item.size ?? null,
        load: async (fit) => fitOrOriginal(ctx, await download(ctx.fetchFn, url), fit)
      })
    }
    next = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : null
  }
  return photos
}

/**
 * Newer links (1drv.ms/f/c/…) open a session cookie when visited; the folder is then readable
 * through the SharePoint REST API of the owner's personal site.
 */
async function listOneDriveSession(link: string, ctx: PhotoContext): Promise<RemotePhoto[]> {
  const jar = new Map<string, string>()
  let url = link.trim()
  for (let hop = 0; hop < 8; hop++) {
    const host = new URL(url).host
    const headers: Record<string, string> = { 'user-agent': BROWSER_UA }
    if (host === 'onedrive.live.com' && jar.size > 0) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await ctx.fetchFn(url, { headers, redirect: 'manual' })
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';')
      const eq = pair.indexOf('=')
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url).toString()
      continue
    }
    break
  }
  const folder = new URL(url).searchParams.get('spopath')
  const site = /^\/personal\/[^/]+/.exec(folder ?? '')?.[0]
  if (!folder || !site || !jar.has('FedAuth')) throw new Error('HTTP 401')
  const api = `https://onedrive.live.com${site}/_api/web`
  const headers = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), accept: 'application/json', 'user-agent': BROWSER_UA }
  const q = (path: string): string => encodeURIComponent(path.replace(/'/g, "''"))
  const page = await getJson(
    ctx.fetchFn,
    `${api}/GetFolderByServerRelativePath(decodedurl='${q(folder)}')/Files?$select=Name,Length,ServerRelativeUrl,UniqueId&$top=${MAX_PHOTOS}`,
    headers
  )
  const photos: RemotePhoto[] = []
  for (const f of (page.value as { Name: string; Length?: string; ServerRelativeUrl: string; UniqueId: string }[] | undefined) ?? []) {
    if (!DECODABLE.test(f.Name)) continue
    const fileUrl = `${api}/GetFileByServerRelativePath(decodedurl='${q(f.ServerRelativeUrl)}')/$value`
    photos.push({
      id: safeName(f.UniqueId),
      originalExt: extOf(f.Name),
      size: f.Length ? Number(f.Length) : null,
      load: async (fit) => fitOrOriginal(ctx, await download(ctx.fetchFn, fileUrl, headers), fit)
    })
  }
  return photos
}

export async function listOneDrive(link: string, ctx: PhotoContext): Promise<RemotePhoto[]> {
  try {
    return await listOneDriveShares(link, ctx)
  } catch {
    // newer-style link: fall through to the session flow
  }
  try {
    return await listOneDriveSession(link, ctx)
  } catch (err) {
    const msg = (err as Error).message
    if (/^HTTP (400|401|403|404)$/.test(msg)) {
      throw new Error('OneDrive could not open that link — it must be a personal OneDrive folder shared with "Anyone with the link"')
    }
    throw err
  }
}

// ---------- Google Drive ----------

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

/** Lists a public folder from its embedded view (no API key); images are served resized by Google. */
export async function listGoogleDrive(link: string, ctx: PhotoContext): Promise<RemotePhoto[]> {
  const folderId = googleDriveFolderId(link)
  if (!folderId) throw new Error('That does not look like a Google Drive folder link')
  let html: string
  try {
    const res = await ctx.fetchFn(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}`, {
      headers: { 'user-agent': BROWSER_UA }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    html = await res.text()
  } catch (err) {
    if (/^HTTP (400|401|403|404)$/.test((err as Error).message)) {
      throw new Error('Google Drive could not open that folder — share it with "Anyone with the link"')
    }
    throw err
  }
  const photos: RemotePhoto[] = []
  const entry = /id="entry-([A-Za-z0-9_-]{20,})"[\s\S]{0,800}?flip-entry-title">([^<]*)</g
  for (const m of html.matchAll(entry)) {
    const name = decodeHtml(m[2])
    if (!CONVERTIBLE.test(name)) continue
    const id = m[1]
    photos.push({
      id: safeName(id),
      originalExt: '.jpg',
      size: null,
      // lh3 resizes server-side and converts HEIC to JPEG; "=s0" is the full-size rendition
      load: (fit) =>
        download(ctx.fetchFn, `https://lh3.googleusercontent.com/d/${id}=${fit ? `w${fit.maxW}-h${fit.maxH}` : 's0'}`)
    })
    if (photos.length >= MAX_PHOTOS) break
  }
  if (photos.length === 0) throw new Error('No photos found — check the folder is shared with "Anyone with the link"')
  return photos
}

// ---------- copy mode ----------

/** Rough size of keeping every photo on disk. */
export function estimateCopyBytes(photos: RemotePhoto[], original: boolean): number {
  return photos.reduce((sum, p) => {
    const size = p.size ?? ESTIMATED_ORIGINAL_BYTES
    return sum + (original ? size : Math.min(size, ESTIMATED_FITTED_BYTES))
  }, 0)
}

/** Returns a message when copying would use too much of the free disk space, otherwise null. */
export function copyBlockedReason(estimateBytes: number, freeBytes: number): string | null {
  if (estimateBytes <= freeBytes * 0.5) return null
  const gb = (n: number): string => (n / 1024 ** 3).toFixed(1)
  return `Copies would need about ${gb(estimateBytes)} GB but only ${gb(freeBytes)} GB is free — streaming instead`
}

/** Mirrors `photos` into `dir`: downloads missing files, removes ones no longer in the source. */
export async function mirrorPhotos(photos: RemotePhoto[], dir: string, fit: FitSize | null): Promise<number> {
  await mkdir(dir, { recursive: true })
  const have = new Set(await readdir(dir))
  const want = new Set(photos.map((p) => cacheFileName(p, fit === null)))
  for (const photo of photos) {
    const file = cacheFileName(photo, fit === null)
    if (have.has(file)) continue
    try {
      const body = await photo.load(fit)
      const tmp = join(dir, `${file}.part`)
      await writeFile(tmp, body)
      await rename(tmp, join(dir, file))
    } catch {
      // skip this photo; it is retried on the next sync
    }
  }
  for (const name of have) {
    if (!want.has(name)) await rm(join(dir, name), { force: true })
  }
  return photos.length
}

/** Small byte-bounded LRU so streamed photos are not re-downloaded while they cycle. */
export class PhotoCache {
  private map = new Map<string, Buffer>()
  private bytes = 0
  constructor(
    private maxItems = 20,
    private maxBytes = 150 * 1024 * 1024
  ) {}

  get(key: string): Buffer | undefined {
    const v = this.map.get(key)
    if (v) {
      this.map.delete(key)
      this.map.set(key, v)
    }
    return v
  }

  set(key: string, value: Buffer): void {
    const old = this.map.get(key)
    if (old) this.bytes -= old.length
    this.map.delete(key)
    this.map.set(key, value)
    this.bytes += value.length
    while (this.map.size > 1 && (this.map.size > this.maxItems || this.bytes > this.maxBytes)) {
      const first = this.map.keys().next().value as string
      this.bytes -= this.map.get(first)!.length
      this.map.delete(first)
    }
  }

  clear(): void {
    this.map.clear()
    this.bytes = 0
  }
}
