import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { HomeTile, HomeTileType } from '@shared/types'
import { findFreeSpot, TILE_SPECS } from '@shared/home'
import { PRESET_FEEDS } from '@shared/rss'
import { uuidv7 } from '@shared/uuid'
import { ipcInvoke } from '../../api/client'
import { useLists } from '../../api/hooks'
import { useToasts } from '../../stores/toastStore'
import { BigButton, FieldLabel, Sheet } from '../../components/ui'
import { OskInput } from '../../components/Osk'
import { TILE_REGISTRY } from './tileRegistry'

const TILE_TYPES = Object.keys(TILE_REGISTRY) as HomeTileType[]
type PickerStep = null | 'list' | 'news' | 'camera' | 'birdnet'

export function AddTileSheet({
  open,
  layout,
  onClose,
  onAdd
}: {
  open: boolean
  layout: HomeTile[]
  onClose: () => void
  onAdd: (tile: HomeTile) => void
}) {
  const { data: lists = [] } = useLists()
  const pushToast = useToasts((s) => s.push)
  const [picker, setPicker] = useState<PickerStep>(null)

  const place = (type: HomeTileType, config?: HomeTile['config']): void => {
    const spec = TILE_SPECS[type]
    const spot =
      findFreeSpot(layout, spec.defaultW, spec.defaultH) ?? findFreeSpot(layout, spec.minW, spec.minH)
    if (!spot) {
      pushToast('No room on the grid — remove or shrink a tile first')
      return
    }
    const fitsDefault = findFreeSpot(layout, spec.defaultW, spec.defaultH) !== null
    onAdd({
      id: uuidv7(),
      type,
      x: spot.x,
      y: spot.y,
      w: fitsDefault ? spec.defaultW : spec.minW,
      h: fitsDefault ? spec.defaultH : spec.minH,
      ...(config ? { config } : {})
    })
    setPicker(null)
    onClose()
  }

  const title =
    picker === 'list'
      ? 'Which list?'
      : picker === 'news'
        ? 'Which news feed?'
        : picker === 'camera'
          ? 'Which camera?'
          : picker === 'birdnet'
            ? 'BirdNET-Go address'
            : 'Add a tile'

  return (
    <Sheet
      open={open}
      onClose={() => {
        setPicker(null)
        onClose()
      }}
      title={title}
    >
      {picker === 'list' ? (
        <div className="flex flex-col gap-2 pb-2">
          {lists.length === 0 && (
            <p className="text-base font-semibold text-ink-faint">Create a list on the Lists screen first.</p>
          )}
          {lists.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => place('list', { listId: l.id })}
              className="pressable flex items-center gap-3 rounded-2xl bg-paper-deep/50 p-4 text-left"
            >
              <span className="h-5 w-5 rounded-full" style={{ backgroundColor: l.color }} />
              <span className="text-lg font-bold">{l.name}</span>
            </button>
          ))}
        </div>
      ) : picker === 'camera' ? (
        <CameraPicker onPick={(cameraId) => place('camera', { cameraId })} />
      ) : picker === 'birdnet' ? (
        <BirdNetPicker onPick={(birdnetUrl) => place('birdnet', { birdnetUrl })} />
      ) : picker === 'news' ? (
        <div className="flex flex-col gap-4 pb-2">
          {(['us', 'world'] as const).map((region) => (
            <div key={region}>
              <FieldLabel>{region === 'us' ? 'United States' : 'World'}</FieldLabel>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {PRESET_FEEDS.filter((f) => f.region === region).map((feed) => (
                  <button
                    key={feed.id}
                    type="button"
                    onClick={() => place('news', { feedId: feed.id })}
                    className="pressable rounded-2xl bg-paper-deep/50 p-4 text-left text-lg font-bold"
                  >
                    {feed.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2 pb-2 sm:grid-cols-2">
          {TILE_TYPES.map((type) => {
            const meta = TILE_REGISTRY[type]
            const spec = TILE_SPECS[type]
            const alreadyPlaced = !spec.allowMultiple && layout.some((t) => t.type === type)
            return (
              <button
                key={type}
                type="button"
                disabled={alreadyPlaced}
                onClick={() =>
                  type === 'list' || type === 'news' || type === 'camera' || type === 'birdnet'
                    ? setPicker(type)
                    : place(type)
                }
                className="pressable rounded-2xl bg-paper-deep/50 p-4 text-left disabled:opacity-40"
              >
                <span className="block text-lg font-bold">{meta.label}</span>
                <span className="block text-sm font-semibold text-ink-faint">
                  {alreadyPlaced ? 'Already added' : meta.description}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </Sheet>
  )
}

function CameraPicker({ onPick }: { onPick: (cameraId: string) => void }) {
  const { data: cameras = [] } = useQuery({ queryKey: ['cameras'], queryFn: () => ipcInvoke('camera:list', undefined) })

  return (
    <div className="flex flex-col gap-3 pb-2">
      {cameras.length === 0 && (
        <p className="text-base font-semibold text-ink-faint">Set up a camera in Settings → Cameras first.</p>
      )}
      {cameras.map((camera) => (
        <button
          key={camera.id}
          type="button"
          onClick={() => onPick(camera.id)}
          className="pressable rounded-2xl bg-paper-deep/50 p-4 text-left text-lg font-bold"
        >
          {camera.name}
        </button>
      ))}
    </div>
  )
}

function BirdNetPicker({ onPick }: { onPick: (url: string) => void }) {
  const pushToast = useToasts((s) => s.push)
  const [url, setUrl] = useState('')
  const [testing, setTesting] = useState(false)

  const testAndAdd = async (): Promise<void> => {
    setTesting(true)
    try {
      // the service normalizes (e.g. strips /ui/dashboard) and returns the origin to persist
      const result = await ipcInvoke('birdnet:getDetections', { url: url.trim() })
      onPick(result.url)
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not reach BirdNET-Go')
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-paper-deep/50 p-4">
      <FieldLabel>BirdNET-Go address</FieldLabel>
      <OskInput value={url} onChange={setUrl} placeholder="http://192.168.0.208:8080" />
      <p className="text-sm font-semibold text-ink-faint">
        Enter your BirdNET-Go web address on the LAN. The dashboard URL is fine — we'll trim it.
      </p>
      <BigButton onClick={() => void testAndAdd()} disabled={!/^https?:\/\/.+/i.test(url.trim()) || testing}>
        {testing ? 'Testing…' : 'Test & place tile'}
      </BigButton>
    </div>
  )
}
