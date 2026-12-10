import { app, nativeImage, net, protocol, screen } from 'electron'
import { existsSync, readdirSync } from 'node:fs'
import { readdir, rm, statfs } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PhotoSource } from '@shared/types'
import type { SettingsService } from '../services/settingsService'
import {
  PhotoCache,
  cacheFileName,
  copyBlockedReason,
  estimateCopyBytes,
  exifOrientation,
  keepExif,
  listGoogleDrive,
  listOneDrive,
  mirrorPhotos,
  type FitSize,
  type PhotoContext,
  type RemotePhoto,
  type Resizer
} from './remotePhotos'

const PHOTO_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'])
const MIME: Record<string, string> = { '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' }
const MAX_FIT = { maxW: 3840, maxH: 2160 }

export interface PhotoSyncResult {
  count: number
  notice: string | null
  sources: { id: string; count: number; error: string | null }[]
}

interface RemoteState {
  list: RemotePhoto[]
  byFile: Map<string, RemotePhoto>
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function localPhotos(folder: string): string[] {
  if (!existsSync(folder)) return []
  try {
    return readdirSync(folder)
      .filter((f) => PHOTO_EXTENSIONS.has(extname(f).toLowerCase()))
      .sort()
  } catch {
    return []
  }
}

/**
 * All photo sources behind the Photo tile and screensaver. Local folders are read directly;
 * shared OneDrive / Google Drive folders are streamed on demand (default) or mirrored to disk.
 * Everything is served through osl-photo://<sourceId>/<file> so the sandboxed renderer never
 * touches the filesystem or the network.
 */
export function createPhotoLibrary(settings: SettingsService) {
  const remote = new Map<string, RemoteState>()
  let copyBlocked = false
  const streamCache = new PhotoCache()
  const inflight = new Map<string, Promise<Buffer>>()

  const sources = (): PhotoSource[] => settings.getAll().photos.sources
  const isCloud = (s: PhotoSource): boolean => s.type !== 'folder'
  const wantsOriginal = (): boolean => settings.getAll().photos.quality === 'original'
  const wantsCopies = (): boolean => settings.getAll().photos.keepCopies === true && !copyBlocked
  const cacheRoot = (): string => join(app.getPath('userData'), 'photo-cache')
  const copyDir = (s: PhotoSource): string => join(cacheRoot(), `${s.id}-${wantsOriginal() ? 'original' : 'display'}`)

  /** The folder a source's files are read from; null for cloud sources that are being streamed. */
  function sourceFolder(s: PhotoSource): string | null {
    if (!isCloud(s)) return s.location || null
    return wantsCopies() ? copyDir(s) : null
  }

  /** The display's real pixel size, so photos are fetched no larger than they can be shown. */
  function fitSize(): FitSize | null {
    if (wantsOriginal()) return null
    try {
      const d = screen.getPrimaryDisplay()
      return {
        maxW: Math.min(MAX_FIT.maxW, Math.round(d.size.width * d.scaleFactor)),
        maxH: Math.min(MAX_FIT.maxH, Math.round(d.size.height * d.scaleFactor))
      }
    } catch {
      return { maxW: 1920, maxH: 1080 }
    }
  }

  const resize: Resizer = (data, maxW, maxH) => {
    const img = nativeImage.createFromBuffer(data)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    // pixels are stored unrotated; orientations 5-8 are displayed with width and height swapped
    const sideways = exifOrientation(data) >= 5
    const scale = Math.min(1, maxW / (sideways ? height : width), maxH / (sideways ? width : height))
    // already small enough: keep the original bytes (and their EXIF rotation)
    if (scale >= 1) return data
    const small = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' })
    return keepExif(data, small.toJPEG(88))
  }

  const photoContext = (): PhotoContext => ({ fetchFn: (url, init) => fetch(url, init as RequestInit), resize })

  function setRemote(id: string, list: RemotePhoto[]): void {
    const original = wantsOriginal()
    remote.set(id, { list, byFile: new Map(list.map((p) => [cacheFileName(p, original), p])) })
  }

  async function relist(s: PhotoSource): Promise<RemotePhoto[]> {
    const ctx = photoContext()
    const list = s.type === 'onedrive' ? await listOneDrive(s.location, ctx) : await listGoogleDrive(s.location, ctx)
    setRemote(s.id, list)
    return list
  }

  async function streamPhoto(s: PhotoSource, file: string): Promise<Response> {
    const original = wantsOriginal()
    const key = `${s.id}:${original ? 'o' : 'd'}:${file}`
    const respond = (buf: Buffer): Response =>
      new Response(new Uint8Array(buf), {
        headers: { 'content-type': (original ? MIME[extname(file).toLowerCase()] : undefined) ?? 'image/jpeg' }
      })
    const cached = streamCache.get(key)
    if (cached) return respond(cached)
    const load = (photo: RemotePhoto): Promise<Buffer> => {
      let pending = inflight.get(key)
      if (!pending) {
        pending = photo.load(fitSize()).finally(() => inflight.delete(key))
        inflight.set(key, pending)
      }
      return pending
    }
    const photo = remote.get(s.id)?.byFile.get(file)
    if (!photo) return new Response('not found', { status: 404 })
    try {
      const buf = await load(photo)
      streamCache.set(key, buf)
      return respond(buf)
    } catch {
      // a short-lived link or session probably expired: list again once and retry
      try {
        await relist(s)
        const fresh = remote.get(s.id)?.byFile.get(file)
        if (!fresh) return new Response('not found', { status: 404 })
        const buf = await load(fresh)
        streamCache.set(key, buf)
        return respond(buf)
      } catch {
        return new Response('unavailable', { status: 502 })
      }
    }
  }

  function registerProtocol(): void {
    protocol.handle('osl-photo', (request) => {
      const [id, name] = new URL(request.url).pathname.split('/').filter(Boolean).map(decodeURIComponent)
      const source = sources().find((s) => s.id === id)
      if (!source || !name) return new Response('not found', { status: 404 })
      const folder = sourceFolder(source)
      if (!folder) return isCloud(source) ? streamPhoto(source, name) : new Response('no folder', { status: 404 })
      const full = resolve(join(folder, name))
      // path-traversal guard: the resolved file must stay inside the folder
      if (!full.startsWith(resolve(folder))) return new Response('forbidden', { status: 403 })
      return net.fetch(pathToFileURL(full).toString())
    })
  }

  function sourcePhotos(s: PhotoSource): string[] {
    const files = isCloud(s) && !wantsCopies()
      ? (remote.get(s.id)?.list ?? []).map((p) => cacheFileName(p, wantsOriginal()))
      : localPhotos(sourceFolder(s) ?? '')
    return files.map((f) => `osl-photo://photos/${encodeURIComponent(s.id)}/${encodeURIComponent(f)}`)
  }

  /** URLs of every available photo across all sources (the renderer cycles through them). */
  function listPhotos(): string[] {
    const all = sources().flatMap(sourcePhotos)
    return settings.getAll().photos.shuffle !== false ? shuffled(all) : all
  }

  let syncing: Promise<PhotoSyncResult> | null = null

  async function runSync(): Promise<PhotoSyncResult> {
    const { photos } = settings.getAll()
    const list = photos.sources
    for (const id of [...remote.keys()]) if (!list.some((s) => s.id === id)) remote.delete(id)

    const errors = new Map<string, string>()
    for (const s of list.filter(isCloud)) {
      if (!s.location.trim()) {
        errors.set(s.id, 'Paste a shared folder link first')
        continue
      }
      try {
        await relist(s)
      } catch (err) {
        // keep streaming whatever was listed before
        errors.set(s.id, (err as Error).message)
      }
    }

    let notice: string | null = null
    copyBlocked = false
    const cloud = list.filter((s) => isCloud(s) && remote.has(s.id))
    if (photos.keepCopies && cloud.length > 0) {
      const free = await statfs(app.getPath('userData'))
      const estimate = cloud.reduce((sum, s) => sum + estimateCopyBytes(remote.get(s.id)!.list, wantsOriginal()), 0)
      notice = copyBlockedReason(estimate, free.bavail * free.bsize)
      copyBlocked = notice !== null
    }
    try {
      if (wantsCopies() && cloud.length > 0) {
        const keep = new Set(cloud.map((s) => copyDir(s)))
        for (const s of cloud) {
          try {
            await mirrorPhotos(remote.get(s.id)!.list, copyDir(s), fitSize())
          } catch (err) {
            errors.set(s.id, (err as Error).message)
          }
        }
        // drop copies of removed sources or another quality
        for (const name of await readdir(cacheRoot())) {
          if (!keep.has(join(cacheRoot(), name))) await rm(join(cacheRoot(), name), { recursive: true, force: true })
        }
      } else {
        await rm(cacheRoot(), { recursive: true, force: true })
      }
    } catch (err) {
      notice = notice ?? (err as Error).message
    }

    return {
      count: listPhotos().length,
      notice,
      sources: list.map((s) => ({ id: s.id, count: sourcePhotos(s).length, error: errors.get(s.id) ?? null }))
    }
  }

  /** Lists every shared folder and, when "keep copies" is on, mirrors them to disk. */
  function syncPhotos(): Promise<PhotoSyncResult> {
    const run = (): Promise<PhotoSyncResult> => {
      const p = runSync().finally(() => {
        if (syncing === p) syncing = null
      })
      syncing = p
      return p
    }
    // a settings change mid-sync must not be answered with the stale result
    return syncing ? syncing.then(run, run) : run()
  }

  /** Folds the old single-folder and single-link settings into the sources list. */
  function migrateLegacy(): void {
    const all = settings.getAll()
    const legacy = all.photos as unknown as {
      sources?: PhotoSource[]
      source?: string
      link?: string
      links?: { onedrive?: string; gdrive?: string }
      keepCopies?: boolean
      quality?: string
    }
    const folder = all.screensaver.folder
    if (Array.isArray(legacy.sources) && !(legacy.sources.length === 0 && folder)) return
    const migrated: PhotoSource[] = []
    if (folder) migrated.push({ id: 'folder1', type: 'folder', location: folder })
    for (const type of ['onedrive', 'gdrive'] as const) {
      const location = legacy.links?.[type] ?? (legacy.source === type ? legacy.link : '') ?? ''
      const trimmed = location.trim()
      if (!trimmed || migrated.some((m) => m.location === trimmed)) continue
      // Trust the URL over the stored slot: an earlier build shared one link box between services.
      const actual = /drive\.google\.com/i.test(trimmed) ? 'gdrive' : /1drv\.ms|onedrive|sharepoint/i.test(trimmed) ? 'onedrive' : type
      migrated.push({ id: `${actual}${migrated.length + 1}`, type: actual, location: trimmed })
    }
    settings.set({
      photos: {
        sources: migrated,
        keepCopies: legacy.keepCopies === true,
        quality: legacy.quality === 'original' ? 'original' : 'display',
        shuffle: true
      },
      screensaver: { ...all.screensaver, folder: null }
    })
  }

  return { registerProtocol, listPhotos, syncPhotos, migrateLegacy }
}
