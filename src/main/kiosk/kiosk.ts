import { app, dialog, nativeImage, net, powerMonitor, powerSaveBlocker, protocol, screen } from 'electron'
import { existsSync, readdirSync } from 'node:fs'
import { readdir, rm, statfs } from 'node:fs/promises'
import { join, resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DateTime } from 'luxon'
import type { SettingsService } from '../services/settingsService'
import { isInSleepWindow } from '@shared/sleepWindow'
import { isLinuxAutostartEnabled, setLinuxAutostart } from './linuxAutostart'
import { panelOff, panelOn } from './linuxDisplay'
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
const PHOTO_SYNC_MS = 30 * 60 * 1000
export interface PhotoSyncResult {
  count: number
  error: string | null
  notice: string | null
}

const MAX_FIT = { maxW: 3840, maxH: 2160 }

const IDLE_POLL_MS = 5_000
const SLEEP_POLL_MS = 5_000
/** Matches the renderer's tap-to-wake override during the sleep window. */
const WAKE_OVERRIDE_MS = 5 * 60 * 1000

export function createKiosk(deps: { settings: SettingsService; broadcast: (ch: string, p: unknown) => void }) {
  const { settings, broadcast } = deps
  let idleTimer: NodeJS.Timeout | null = null
  let photoSyncTimer: NodeJS.Timeout | null = null
  let sleepTimer: NodeJS.Timeout | null = null
  let screensaverOn = false
  let sleeping = false
  let blockerId: number | null = null
  // Linux: powerMonitor.getSystemIdleTime is unreliable (Wayland, some X11 setups), so the
  // renderer reports pointer/touch/key activity and idle time is measured from that.
  let lastActivity = Date.now()
  // Linux: the panel is switched off explicitly while sleeping; a touch turns it back on
  let panelIsOff = false
  let reSleepTimer: NodeJS.Timeout | null = null

  function setPanel(off: boolean): void {
    if (process.platform !== 'linux' || panelIsOff === off) return
    panelIsOff = off
    void (off ? panelOff() : panelOn())
  }

  function reportActivity(): void {
    lastActivity = Date.now()
    if (sleeping && panelIsOff) {
      setPanel(false)
      if (reSleepTimer) clearTimeout(reSleepTimer)
      reSleepTimer = setTimeout(() => sleeping && setPanel(true), WAKE_OVERRIDE_MS)
    }
  }

  function idleSeconds(): number {
    if (process.platform === 'linux') return Math.floor((Date.now() - lastActivity) / 1000)
    return powerMonitor.getSystemIdleTime()
  }

  /** Cloud photos are streamed unless "keep copies" is on and the copies fit on disk. */
  let remoteList: RemotePhoto[] = []
  let remoteByFile = new Map<string, RemotePhoto>()
  let copyBlocked = false
  const streamCache = new PhotoCache()
  const inflight = new Map<string, Promise<Buffer>>()

  function usesCopies(): boolean {
    const { photos } = settings.getAll()
    return photos.source !== 'folder' && photos.keepCopies === true && !copyBlocked
  }

  function isStreaming(): boolean {
    return settings.getAll().photos.source !== 'folder' && !usesCopies()
  }

  function wantsOriginal(): boolean {
    return settings.getAll().photos.quality === 'original'
  }

  /** The folder photos are read from: the chosen local folder, or the cache a shared link is mirrored into. */
  function photoFolder(): string | null {
    const all = settings.getAll()
    if (all.photos.source === 'folder') return all.screensaver.folder
    if (!usesCopies()) return null
    return join(app.getPath('userData'), 'photo-cache', `${all.photos.source}-${all.photos.quality ?? 'display'}`)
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

  function setRemoteList(list: RemotePhoto[]): void {
    remoteList = list
    const original = wantsOriginal()
    remoteByFile = new Map(list.map((p) => [cacheFileName(p, original), p]))
  }

  async function relist(): Promise<RemotePhoto[]> {
    const { photos } = settings.getAll()
    const ctx = photoContext()
    const list = photos.source === 'onedrive' ? await listOneDrive(photos.link, ctx) : await listGoogleDrive(photos.link, ctx)
    setRemoteList(list)
    return list
  }

  async function streamPhoto(file: string): Promise<Response> {
    const original = wantsOriginal()
    const key = `${original ? 'o' : 'd'}:${file}`
    const respond = (buf: Buffer): Response =>
      new Response(new Uint8Array(buf), {
        headers: { 'content-type': (original ? MIME[extname(file).toLowerCase()] : undefined) ?? 'image/jpeg' }
      })
    const cached = streamCache.get(key)
    if (cached) return respond(cached)
    const load = async (photo: RemotePhoto): Promise<Buffer> => {
      let pending = inflight.get(key)
      if (!pending) {
        pending = photo.load(fitSize()).finally(() => inflight.delete(key))
        inflight.set(key, pending)
      }
      return pending
    }
    const photo = remoteByFile.get(file)
    if (!photo) return new Response('not found', { status: 404 })
    try {
      const buf = await load(photo)
      streamCache.set(key, buf)
      return respond(buf)
    } catch {
      // a short-lived link or session probably expired: list again once and retry
      try {
        await relist()
        const fresh = remoteByFile.get(file)
        if (!fresh) return new Response('not found', { status: 404 })
        const buf = await load(fresh)
        streamCache.set(key, buf)
        return respond(buf)
      } catch {
        return new Response('unavailable', { status: 502 })
      }
    }
  }

  /** Photos are served through osl-photo:// so the sandboxed renderer never touches the filesystem. */
  function registerPhotoProtocol(): void {
    protocol.handle('osl-photo', (request) => {
      const url = new URL(request.url)
      const name = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (isStreaming()) return streamPhoto(name)
      const folder = photoFolder()
      if (!folder) return new Response('no folder', { status: 404 })
      const full = resolve(join(folder, name))
      // path-traversal guard: the resolved file must stay inside the folder
      if (!full.startsWith(resolve(folder))) return new Response('forbidden', { status: 403 })
      return net.fetch(pathToFileURL(full).toString())
    })
  }


  /**
   * Bird photos are proxied through osl-bird:// so the sandboxed renderer never
   * makes a cross-origin request to the (parent-configured) BirdNET-Go host.
   * Only the fixed /media/image/ path is ever fetched.
   */
  function registerBirdImageProtocol(): void {
    protocol.handle('osl-bird', (request) => {
      const url = new URL(request.url)
      const base = url.searchParams.get('base') ?? ''
      const sci = url.searchParams.get('sci') ?? ''
      if (!/^https?:\/\//i.test(base) || sci === '') return new Response('bad request', { status: 400 })
      return net.fetch(`${base}/media/image/${encodeURIComponent(sci)}`)
    })
  }

  function listPhotos(): string[] {
    if (isStreaming()) {
      const original = wantsOriginal()
      return remoteList.map((p) => `osl-photo://photos/${encodeURIComponent(cacheFileName(p, original))}`)
    }
    const folder = photoFolder()
    if (!folder || !existsSync(folder)) return []
    try {
      return readdirSync(folder)
        .filter((f) => PHOTO_EXTENSIONS.has(extname(f).toLowerCase()))
        .sort()
        .map((f) => `osl-photo://photos/${encodeURIComponent(f)}`)
    } catch {
      return []
    }
  }

  let syncing: Promise<PhotoSyncResult> | null = null

  async function runSync(): Promise<PhotoSyncResult> {
    const { photos } = settings.getAll()
    if (photos.source === 'folder') return { count: listPhotos().length, error: null, notice: null }
    if (!photos.link.trim()) return { count: 0, error: 'Paste a shared folder link first', notice: null }
    const cacheRoot = join(app.getPath('userData'), 'photo-cache')
    try {
      const list = await relist()
      const original = wantsOriginal()
      let notice: string | null = null
      copyBlocked = false
      if (photos.keepCopies) {
        const free = await statfs(app.getPath('userData'))
        notice = copyBlockedReason(estimateCopyBytes(list, original), free.bavail * free.bsize)
        copyBlocked = notice !== null
      }
      if (usesCopies()) {
        const dir = photoFolder()!
        await mirrorPhotos(list, dir, fitSize())
        // drop copies made under another source or quality
        for (const name of await readdir(cacheRoot)) {
          if (join(cacheRoot, name) !== dir) await rm(join(cacheRoot, name), { recursive: true, force: true })
        }
      } else {
        await rm(cacheRoot, { recursive: true, force: true })
      }
      return { count: listPhotos().length, error: null, notice }
    } catch (err) {
      return { count: listPhotos().length, error: (err as Error).message, notice: null }
    }
  }

  /** Lists the shared OneDrive / Google Drive folder and, when "keep copies" is on, mirrors it to disk. */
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
  async function pickFolder(): Promise<{ folder: string | null }> {
    const result = await dialog.showOpenDialog({
      title: 'Choose a photo folder',
      properties: ['openDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return { folder: settings.getAll().screensaver.folder }
    const folder = result.filePaths[0]
    settings.set({ screensaver: { ...settings.getAll().screensaver, folder } })
    return { folder }
  }

  function setScreensaver(on: boolean): void {
    if (screensaverOn === on) return
    screensaverOn = on
    broadcast('push:kioskIdle', { state: on ? 'screensaver' : 'active' })
  }

  function setSleeping(on: boolean): void {
    if (sleeping === on) return
    sleeping = on
    broadcast('push:sleepState', { sleeping: on })
    if (reSleepTimer) clearTimeout(reSleepTimer)
    reSleepTimer = null
    setPanel(on)
    // while awake, keep the display alive; while asleep, let the OS power it down
    if (on) {
      if (blockerId !== null && powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId)
      blockerId = null
    } else if (blockerId === null) {
      blockerId = powerSaveBlocker.start('prevent-display-sleep')
    }
  }

  /** Used by the settings "Preview" button. */
  function previewScreensaver(): void {
    broadcast('push:kioskIdle', { state: 'screensaver' })
  }

  function start(): void {
    registerPhotoProtocol()
    registerBirdImageProtocol()
    blockerId = powerSaveBlocker.start('prevent-display-sleep')

    idleTimer = setInterval(() => {
      const s = settings.getAll().screensaver
      setScreensaver(s.idleMinutes > 0 && idleSeconds() >= s.idleMinutes * 60 && listPhotos().length > 0)
    }, IDLE_POLL_MS)
    setTimeout(() => void syncPhotos(), 2_000)
    photoSyncTimer = setInterval(() => void syncPhotos(), PHOTO_SYNC_MS)

    sleepTimer = setInterval(() => {
      const s = settings.getAll().sleep
      if (!s.enabled) {
        setSleeping(false)
        return
      }
      const now = DateTime.now()
      setSleeping(isInSleepWindow(now.hour * 60 + now.minute, s.start, s.end))
    }, SLEEP_POLL_MS)
  }

  function stop(): void {
    if (idleTimer) clearInterval(idleTimer)
    if (photoSyncTimer) clearInterval(photoSyncTimer)
    if (sleepTimer) clearInterval(sleepTimer)
    if (reSleepTimer) clearTimeout(reSleepTimer)
  }

  function setLaunchOnStartup(enabled: boolean): void {
    if (!app.isPackaged) return // pointless (and confusing) for dev runs
    if (process.platform === 'linux') return setLinuxAutostart(enabled, process.execPath)
    app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath })
  }

  /** On Linux the autostart file is the source of truth; elsewhere the stored setting is. */
  function getLaunchOnStartup(stored: boolean): boolean {
    if (process.platform === 'linux' && app.isPackaged) return isLinuxAutostartEnabled()
    return stored
  }

  return { start, stop, listPhotos, syncPhotos, pickFolder, previewScreensaver, setLaunchOnStartup, getLaunchOnStartup, reportActivity }
}

export type Kiosk = ReturnType<typeof createKiosk>
