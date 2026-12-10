import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useToasts } from '../../stores/toastStore'
import type { CalendarDto, ChoreDto, PersonDto, PersonRole, RecurrenceInput, RewardDto } from '@shared/types'
import { PERSON_COLORS } from '@shared/types'
import { describeRecurrence } from '@shared/recurrence/build'
import {
  useAppInfo,
  useAuthMutations,
  useAuthStatus,
  useCalendarMutations,
  useCalendars,
  useCompanionMutations,
  useCompanionStatus,
  useChoreMutations,
  useChores,
  useCitySearch,
  useRedemptions,
  useRewardMutations,
  useRewards,
  useGoogleMutations,
  useGoogleStatus,
  useIcsMutations,
  usePeople,
  usePeopleMutations,
  useRemoteCalendars,
  useSettings,
  useSettingsMutation,
  useSyncNow,
  useSyncStatus
} from '../../api/hooks'
import { PinDialog } from '../../components/PinDialog'
import { TimeField } from '../../components/DateTimePickers'
import { ipcInvoke } from '../../api/client'
import { useUi } from '../../stores/uiStore'
import { BigButton, Dialog, FieldLabel, SegmentedControl, Sheet, Toggle } from '../../components/ui'
import { OskInput } from '../../components/Osk'
import { PlusIcon } from '../../components/icons'
import { initials, textOn } from '../../lib/format'
import QRCode from 'qrcode'

type Tab = 'family' | 'calendars' | 'cameras' | 'chores' | 'general'

export function SettingsSheet() {
  const open = useUi((s) => s.settingsOpen)
  const setOpen = useUi((s) => s.setSettingsOpen)
  const [tab, setTab] = useState<Tab>('family')
  const [pinError, setPinError] = useState<string | null>(null)
  const { data: auth } = useAuthStatus()
  const authMutations = useAuthMutations()

  const close = (): void => {
    setOpen(false)
    setPinError(null)
    // closing settings re-arms the parental lock immediately
    if (auth?.pinSet) authMutations.lock.mutate(undefined)
  }

  // The PIN gate guards EVERY way into settings (main-side IPC gating is the
  // actual security boundary; this is the matching UX).
  const locked = (auth?.pinSet ?? false) && !(auth?.unlocked ?? false)
  if (open && locked) {
    return (
      <PinDialog
        open
        title="Enter parent PIN"
        error={pinError}
        onClose={close}
        onSubmit={(pin) =>
          authMutations.verifyPin.mutate(
            { pin },
            {
              onSuccess: (res) => {
                if (!res.valid) setPinError('Wrong PIN — try again')
                else setPinError(null)
              }
            }
          )
        }
      />
    )
  }

  return (
    <Sheet open={open} onClose={close} title="Settings" wide>
      <div className="mb-5">
        <SegmentedControl
          value={tab}
          onChange={setTab}
          options={[
            { value: 'family', label: 'Family' },
            { value: 'calendars', label: 'Calendars' },
            { value: 'cameras', label: 'Cameras' },
            { value: 'chores', label: 'Chores' },
            { value: 'general', label: 'General' }
          ]}
        />
      </div>
      {tab === 'family' && <FamilyTab />}
      {tab === 'calendars' && <CalendarsTab />}
      {tab === 'cameras' && <CamerasTab />}
      {tab === 'chores' && <ChoresTab />}
      {tab === 'general' && <GeneralTab />}
    </Sheet>
  )
}

function ColorGrid({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {PERSON_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onChange(c)}
          className={`pressable h-12 w-12 rounded-full ${value === c ? 'ring-4 ring-ink ring-offset-2 ring-offset-card' : ''}`}
          style={{ backgroundColor: c }}
        />
      ))}
    </div>
  )
}

function FamilyTab() {
  const { data: people = [] } = usePeople()
  const mutations = usePeopleMutations()
  const [editing, setEditing] = useState<PersonDto | 'new' | null>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState<string>(PERSON_COLORS[0])
  const [role, setRole] = useState<PersonRole>('child')

  const openEditor = (p: PersonDto | 'new'): void => {
    setEditing(p)
    if (p === 'new') {
      setName('')
      setColor(PERSON_COLORS[people.length % PERSON_COLORS.length])
      setRole('child')
    } else {
      setName(p.name)
      setColor(p.color)
      setRole(p.role)
    }
  }

  const save = (): void => {
    if (!name.trim()) return
    if (editing === 'new') mutations.create.mutate({ name: name.trim(), color, role })
    else if (editing) mutations.update.mutate({ id: editing.id, name: name.trim(), color, role })
    setEditing(null)
  }

  return (
    <div className="flex flex-col gap-3">
      {people.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => openEditor(p)}
          className="pressable flex items-center gap-4 rounded-2xl bg-paper-deep/50 p-3 text-left hover:bg-paper-deep"
        >
          <span
            className="flex h-14 w-14 items-center justify-center rounded-full text-lg font-extrabold"
            style={{ backgroundColor: p.color, color: textOn(p.color) }}
          >
            {initials(p.name)}
          </span>
          <span className="flex-1">
            <span className="block text-xl font-bold">{p.name}</span>
            <span className="block text-sm font-bold text-ink-faint capitalize">{p.role}</span>
          </span>
        </button>
      ))}
      <BigButton variant="ghost" onClick={() => openEditor('new')}>
        <span className="flex items-center justify-center gap-2">
          <PlusIcon size={20} /> Add family member
        </span>
      </BigButton>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add family member' : 'Edit family member'}
      >
        <div className="flex flex-col gap-4">
          <div>
            <FieldLabel>Name</FieldLabel>
            <OskInput value={name} onChange={setName} placeholder="Name" autoFocus={editing === 'new'} />
          </div>
          <div>
            <FieldLabel>Color</FieldLabel>
            <ColorGrid value={color} onChange={setColor} />
          </div>
          <div>
            <FieldLabel>Role</FieldLabel>
            <SegmentedControl
              value={role}
              onChange={setRole}
              options={[
                { value: 'parent', label: 'Parent' },
                { value: 'child', label: 'Child' }
              ]}
            />
          </div>
          <div className="mt-2 flex gap-3">
            {editing !== 'new' && editing && (
              <BigButton
                variant="danger"
                onClick={() => {
                  mutations.remove.mutate({ id: editing.id })
                  setEditing(null)
                }}
              >
                Remove
              </BigButton>
            )}
            <div className="flex-1" />
            <BigButton variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </BigButton>
            <BigButton onClick={save} disabled={!name.trim()}>
              Save
            </BigButton>
          </div>
        </div>
      </Dialog>
    </div>
  )
}

function SyncStatusRow() {
  const { data: status } = useSyncStatus()
  const syncNow = useSyncNow()
  if (!status) return null
  const dot = status.state === 'error' ? 'bg-ember' : status.state === 'syncing' ? 'bg-sun' : 'bg-[#46A758]'
  const label =
    status.state === 'syncing' ? 'Syncing…' : status.state === 'error' ? (status.lastError ?? 'Sync error') : 'Up to date'
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-paper-deep/50 px-4 py-3">
      <span className={`h-3.5 w-3.5 rounded-full ${dot}`} />
      <span className="min-w-0 flex-1 truncate text-base font-bold text-ink-soft">{label}</span>
      <button
        type="button"
        onClick={() => syncNow.mutate(undefined)}
        className="pressable rounded-full border-2 border-line bg-card px-4 py-1.5 text-sm font-bold text-ink-soft"
      >
        Sync now
      </button>
    </div>
  )
}

/** Linux without a keyring: the user chose to allow unencrypted secrets, with this warning. */
function PlaintextSecretsNotice() {
  const { data: info } = useAppInfo()
  if (!info?.plaintextSecrets) return null
  return (
    <p className="rounded-2xl border-2 border-ember-soft bg-paper-deep/50 px-4 py-3 text-sm font-bold text-ember-deep">
      No system keyring found, so Google sign-ins and camera passwords are saved unencrypted on this device. Anyone
      with access to this computer's files could read them.
    </p>
  )
}

function GoogleSection() {
  const { data: status } = useGoogleStatus()
  const google = useGoogleMutations()
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [expandedAccount, setExpandedAccount] = useState<string | null>(null)
  const { data: remoteCals = [], isLoading: remoteLoading } = useRemoteCalendars(expandedAccount)

  if (!status) return null

  const saveAndConnect = (): void => {
    google.setCredentials.mutate(
      { clientId, clientSecret },
      { onSuccess: () => google.connect.mutate(undefined) }
    )
  }

  return (
    <div>
      <FieldLabel>Google Calendar</FieldLabel>
      {!status.configured ? (
        <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
          {status.notice && <p className="text-base font-bold text-ember-deep">{status.notice}</p>}
          <p className="text-base font-semibold text-ink-soft">
            Two-way sync uses your own (free) Google Cloud project. Create a{' '}
            <span className="font-extrabold">Desktop app</span> OAuth client in the Google Cloud console, enable the
            Calendar API, and paste the credentials here.
          </p>
          <OskInput value={clientId} onChange={setClientId} placeholder="OAuth client ID" />
          <OskInput value={clientSecret} onChange={setClientSecret} placeholder="OAuth client secret" />
          <BigButton onClick={saveAndConnect} disabled={clientId.trim().length < 10 || clientSecret.trim().length < 5}>
            {google.connect.isPending ? 'Waiting for browser sign-in…' : 'Save & connect Google'}
          </BigButton>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {status.accounts.map((account) => (
            <div key={account.id} className="rounded-2xl bg-paper-deep/50 p-3">
              <div className="flex items-center gap-3">
                <span className="flex-1">
                  <span className="block text-lg font-bold">{account.email}</span>
                  {account.error && <span className="block text-sm font-bold text-ember-deep">{account.error}</span>}
                </span>
                <button
                  type="button"
                  onClick={() => setExpandedAccount(expandedAccount === account.id ? null : account.id)}
                  className="pressable rounded-full border-2 border-line bg-card px-4 py-1.5 text-sm font-bold text-ink-soft"
                >
                  {expandedAccount === account.id ? 'Hide calendars' : 'Choose calendars'}
                </button>
                <button
                  type="button"
                  onClick={() => google.disconnect.mutate({ accountId: account.id })}
                  className="pressable rounded-full border-2 border-ember-soft px-4 py-1.5 text-sm font-bold text-ember-deep"
                >
                  Disconnect
                </button>
              </div>
              {expandedAccount === account.id && (
                <div className="mt-3 flex flex-col gap-2">
                  {remoteLoading && <p className="text-sm font-bold text-ink-faint">Loading calendars…</p>}
                  {remoteCals.map((rc) => (
                    <div key={rc.id} className="flex items-center gap-3 rounded-xl bg-card px-3 py-2">
                      <span className="h-5 w-5 rounded-full" style={{ backgroundColor: rc.color }} />
                      <span className="min-w-0 flex-1 truncate text-base font-bold">
                        {rc.name}
                        {rc.readOnly && <span className="ml-2 text-xs font-extrabold text-ink-faint">READ-ONLY</span>}
                      </span>
                      <Toggle
                        checked={rc.selected}
                        onChange={(selected) =>
                          google.setCalendarSelected.mutate({
                            accountId: account.id,
                            googleCalendarId: rc.id,
                            name: rc.name,
                            color: rc.color,
                            readOnly: rc.readOnly,
                            selected
                          })
                        }
                        label={`Sync ${rc.name}`}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          <BigButton variant="ghost" onClick={() => google.connect.mutate(undefined)} disabled={google.connect.isPending}>
            {google.connect.isPending ? 'Waiting for browser sign-in…' : 'Add Google account'}
          </BigButton>
        </div>
      )}
    </div>
  )
}

function IcsSection() {
  const { data: calendars = [] } = useCalendars()
  const { data: people = [] } = usePeople()
  const calendarMutations = useCalendarMutations()
  const ics = useIcsMutations()
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const feeds = calendars.filter((c) => c.provider === 'ics')

  const add = (): void => {
    ics.add.mutate(
      { url: url.trim(), name: name.trim() || 'Subscribed calendar', color: PERSON_COLORS[9] },
      {
        onSuccess: () => {
          setUrl('')
          setName('')
        }
      }
    )
  }

  return (
    <div>
      <FieldLabel>Subscribed feeds (ICS)</FieldLabel>
      <div className="flex flex-col gap-2">
        {feeds.map((c) => (
          <div key={c.id} className="flex items-center gap-3 rounded-2xl bg-paper-deep/50 p-3">
            <span className="h-6 w-6 rounded-full" style={{ backgroundColor: c.color }} />
            <span className="min-w-0 flex-1 truncate text-lg font-bold">{c.name}</span>
            <select
              aria-label={`Person for ${c.name}`}
              value={c.personId ?? ''}
              onChange={(e) => calendarMutations.update.mutate({ id: c.id, personId: e.target.value || null })}
              className="rounded-full border-2 border-paper-deep bg-paper px-3 py-1.5 text-sm font-bold"
            >
              <option value="">No person</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Toggle
              checked={c.visible}
              onChange={(visible) => calendarMutations.update.mutate({ id: c.id, visible })}
              label="Visible"
            />
            <button
              type="button"
              onClick={() => calendarMutations.remove.mutate({ id: c.id })}
              className="pressable rounded-full border-2 border-ember-soft px-4 py-1.5 text-sm font-bold text-ember-deep"
            >
              Remove
            </button>
          </div>
        ))}
        <p className="text-sm text-ink-soft">
          Tip: feed events titled like “DINNER: Tacos” (also BREAKFAST, LUNCH, SNACK) are added to Meals instead of the
          calendar.
        </p>
        <div className="flex flex-col gap-2 rounded-2xl bg-paper-deep/50 p-3 sm:flex-row">
          <OskInput value={url} onChange={setUrl} placeholder="https://… .ics feed URL" className="flex-[2]" />
          <OskInput value={name} onChange={setName} placeholder="Name" className="flex-1" />
          <BigButton variant="ghost" onClick={add} disabled={!/^https?:\/\/.+/.test(url.trim()) || ics.add.isPending}>
            Add
          </BigButton>
        </div>
      </div>
    </div>
  )
}

function CalendarsTab() {
  const { data: calendars = [] } = useCalendars()
  const mutations = useCalendarMutations()
  const [editing, setEditing] = useState<CalendarDto | 'new' | null>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState<string>(PERSON_COLORS[5])
  const manageable = calendars.filter((c) => c.provider !== 'ics')

  const openEditor = (c: CalendarDto | 'new'): void => {
    setEditing(c)
    setName(c === 'new' ? '' : c.name)
    setColor(c === 'new' ? PERSON_COLORS[5] : c.color)
  }

  const save = (): void => {
    if (!name.trim()) return
    if (editing === 'new') mutations.create.mutate({ name: name.trim(), color })
    else if (editing) mutations.update.mutate({ id: editing.id, name: name.trim(), color })
    setEditing(null)
  }

  return (
    <div className="flex flex-col gap-6">
      <SyncStatusRow />
      <PlaintextSecretsNotice />
      <GoogleSection />
      <IcsSection />
      <div>
        <FieldLabel>Calendars on this display</FieldLabel>
        <div className="flex flex-col gap-2">
          {manageable.map((c) => (
            <div key={c.id} className="flex items-center gap-4 rounded-2xl bg-paper-deep/50 p-3">
              <button
                type="button"
                onClick={() => openEditor(c)}
                className="pressable flex flex-1 items-center gap-4 text-left"
              >
                <span className="h-8 w-8 rounded-full" style={{ backgroundColor: c.color }} />
                <span className="flex-1">
                  <span className="block text-xl font-bold">{c.name}</span>
                  <span className="block text-sm font-bold text-ink-faint capitalize">{c.provider}</span>
                </span>
              </button>
              <Toggle
                checked={c.visible}
                onChange={(visible) => mutations.update.mutate({ id: c.id, visible })}
                label="Visible"
              />
            </div>
          ))}
          <BigButton variant="ghost" onClick={() => openEditor('new')}>
            <span className="flex items-center justify-center gap-2">
              <PlusIcon size={20} /> Add local calendar
            </span>
          </BigButton>
        </div>
      </div>

      <Dialog open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add calendar' : 'Edit calendar'}>
        <div className="flex flex-col gap-4">
          <div>
            <FieldLabel>Name</FieldLabel>
            <OskInput value={name} onChange={setName} placeholder="Calendar name" autoFocus={editing === 'new'} />
          </div>
          <div>
            <FieldLabel>Color</FieldLabel>
            <ColorGrid value={color} onChange={setColor} />
          </div>
          <div className="mt-2 flex gap-3">
            {editing !== 'new' && editing && (
              <BigButton
                variant="danger"
                onClick={() => {
                  mutations.remove.mutate({ id: editing.id })
                  setEditing(null)
                }}
              >
                Delete
              </BigButton>
            )}
            <div className="flex-1" />
            <BigButton variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </BigButton>
            <BigButton onClick={save} disabled={!name.trim()}>
              Save
            </BigButton>
          </div>
        </div>
      </Dialog>
    </div>
  )
}

function Stepper({ value, onChange, min = 0, max = 99 }: { value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        className="pressable flex h-12 w-12 items-center justify-center rounded-full bg-paper-deep text-2xl font-bold"
      >
        −
      </button>
      <span className="w-12 text-center text-2xl font-extrabold">{value}</span>
      <button
        type="button"
        onClick={() => onChange(Math.min(max, value + 1))}
        className="pressable flex h-12 w-12 items-center justify-center rounded-full bg-paper-deep text-2xl font-bold"
      >
        +
      </button>
    </div>
  )
}

const WEEKDAY_SHORT = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
type ScheduleKind = 'daily' | 'weekly' | 'once'

function scheduleOf(recurrence: RecurrenceInput | null): ScheduleKind {
  if (!recurrence) return 'once'
  return recurrence.freq === 'weekly' ? 'weekly' : 'daily'
}

function CamerasTab() {
  const queryClient = useQueryClient()
  const pushToast = useToasts((s) => s.push)
  const { data: cameras = [] } = useQuery({ queryKey: ['cameras'], queryFn: () => ipcInvoke('camera:list', undefined) })
  const [kind, setKind] = useState<'kasa' | 'rtsp'>('kasa')
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [rtspUrl, setRtspUrl] = useState('')

  const addCamera = useMutation({
    mutationFn: (input: { name: string; url: string }) => ipcInvoke('camera:add', input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['cameras'] })
      setName('')
      setHost('')
      setEmail('')
      setPassword('')
      setRtspUrl('')
      pushToast('Camera added — add a Camera tile on the home screen to view it')
    },
    onError: (err: Error) => pushToast(err.message)
  })

  const removeCamera = useMutation({
    mutationFn: (input: { cameraId: string }) => ipcInvoke('camera:remove', input),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['cameras'] }),
    onError: (err: Error) => pushToast(err.message)
  })

  const kasaReady = host.trim() !== '' && email.trim() !== '' && password !== ''
  const rtspReady = /^rtsps?:\/\/.+/i.test(rtspUrl.trim())
  const submit = (): void => {
    const url =
      kind === 'kasa'
        ? `kasa://${encodeURIComponent(email.trim())}:${encodeURIComponent(password)}@${host.trim()}`
        : rtspUrl.trim()
    addCamera.mutate({ name: name.trim() || 'Camera', url })
  }

  return (
    <div className="flex flex-col gap-4 pb-2">
      {cameras.length === 0 && <p className="text-base font-semibold text-ink-faint">No cameras yet.</p>}
      {cameras.map((camera) => (
        <div key={camera.id} className="flex items-center gap-2">
          <div className="min-w-0 flex-1 rounded-2xl bg-paper-deep/50 p-4 text-lg font-bold">{camera.name}</div>
          <button
            type="button"
            aria-label={`Delete camera ${camera.name}`}
            onClick={() => removeCamera.mutate({ cameraId: camera.id })}
            className="pressable flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-ink-faint hover:bg-paper-deep"
          >
            ✕
          </button>
        </div>
      ))}

      <div className="flex flex-col gap-2 rounded-2xl bg-paper-deep/50 p-4">
        <FieldLabel>Add a camera</FieldLabel>
        <SegmentedControl
          value={kind}
          onChange={setKind}
          options={[
            { value: 'kasa', label: 'TP-Link Kasa' },
            { value: 'rtsp', label: 'RTSP' }
          ]}
        />
        <OskInput value={name} onChange={setName} placeholder="Name (e.g. Front door)" />
        {kind === 'kasa' ? (
          <>
            <OskInput value={host} onChange={setHost} placeholder="Camera IP address (e.g. 192.168.1.248)" />
            <OskInput value={email} onChange={setEmail} placeholder="Kasa account email" />
            <OskInput value={password} onChange={setPassword} placeholder="Kasa account password" secret />
            <p className="text-sm font-semibold text-ink-faint">
              Use the Kasa account the camera is registered to. The camera must be on the same network. Credentials are
              stored encrypted on this device and are only sent to the camera.
            </p>
          </>
        ) : (
          <>
            <OskInput value={rtspUrl} onChange={setRtspUrl} placeholder="rtsp://user:password@192.168.1.50:554/stream1" />
            <p className="text-sm font-semibold text-ink-faint">
              Use your camera's H.264 stream URL. The URL is stored encrypted on this device.
            </p>
          </>
        )}
        <BigButton onClick={submit} disabled={(kind === 'kasa' ? !kasaReady : !rtspReady) || addCamera.isPending}>
          Add camera
        </BigButton>
      </div>
    </div>
  )
}

function ChoresTab() {
  const { data: people = [] } = usePeople()
  const { data: chores = [] } = useChores()
  const { data: rewards = [] } = useRewards()
  const { data: redemptions = [] } = useRedemptions()
  const choreMutations = useChoreMutations()
  const rewardMutations = useRewardMutations()
  const peopleById = new Map(people.map((p) => [p.id, p]))

  const [editingChore, setEditingChore] = useState<ChoreDto | 'new' | null>(null)
  const [choreTitle, setChoreTitle] = useState('')
  const [chorePerson, setChorePerson] = useState<string | null>(null)
  const [choreStars, setChoreStars] = useState(1)
  const [schedule, setSchedule] = useState<ScheduleKind>('daily')
  const [weekdays, setWeekdays] = useState<number[]>([])
  const [routine, setRoutine] = useState<'any' | 'morning' | 'evening'>('any')

  const [editingReward, setEditingReward] = useState<RewardDto | 'new' | null>(null)
  const [rewardTitle, setRewardTitle] = useState('')
  const [rewardCost, setRewardCost] = useState(10)

  const openChoreEditor = (c: ChoreDto | 'new'): void => {
    setEditingChore(c)
    if (c === 'new') {
      setChoreTitle('')
      setChorePerson(people[0]?.id ?? null)
      setChoreStars(1)
      setSchedule('daily')
      setWeekdays([])
      setRoutine('any')
    } else {
      setChoreTitle(c.title)
      setChorePerson(c.personId)
      setChoreStars(c.starsValue)
      setSchedule(scheduleOf(c.recurrence))
      setWeekdays(c.recurrence?.byWeekdays ?? [])
      setRoutine(c.routine ?? 'any')
    }
  }

  const saveChore = (): void => {
    if (!choreTitle.trim() || !chorePerson) return
    const recurrence: RecurrenceInput | null =
      schedule === 'once'
        ? null
        : schedule === 'daily'
          ? { freq: 'daily' }
          : { freq: 'weekly', byWeekdays: weekdays.length > 0 ? weekdays : [0] }
    const common = {
      title: choreTitle.trim(),
      personId: chorePerson,
      starsValue: choreStars,
      recurrence,
      routine: routine === 'any' ? null : routine
    }
    if (editingChore === 'new') choreMutations.create.mutate(common)
    else if (editingChore) choreMutations.update.mutate({ id: editingChore.id, ...common })
    setEditingChore(null)
  }

  const saveReward = (): void => {
    if (!rewardTitle.trim()) return
    if (editingReward === 'new') rewardMutations.create.mutate({ title: rewardTitle.trim(), costStars: rewardCost })
    else if (editingReward) rewardMutations.update.mutate({ id: editingReward.id, title: rewardTitle.trim(), costStars: rewardCost })
    setEditingReward(null)
  }

  return (
    <div className="flex flex-col gap-6">
      {redemptions.length > 0 && (
        <div>
          <FieldLabel>Waiting for approval</FieldLabel>
          <div className="flex flex-col gap-2">
            {redemptions.map((r) => (
              <div key={r.id} className="flex items-center gap-3 rounded-2xl bg-sun-soft p-3">
                <span className="min-w-0 flex-1 truncate text-lg font-bold">
                  {peopleById.get(r.personId)?.name ?? 'Someone'} → {r.rewardTitle}
                </span>
                <span className="text-base font-extrabold text-ember-deep">★ {r.starsSpent}</span>
                <BigButton onClick={() => rewardMutations.grant.mutate({ redemptionId: r.id })}>Grant</BigButton>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <FieldLabel>Chores & routines</FieldLabel>
        <div className="flex flex-col gap-2">
          {chores.map((c) => {
            const person = peopleById.get(c.personId)
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => openChoreEditor(c)}
                className="pressable flex items-center gap-3 rounded-2xl bg-paper-deep/50 p-3 text-left"
              >
                <span className="h-6 w-6 shrink-0 rounded-full" style={{ backgroundColor: person?.color ?? '#999' }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-lg font-bold">{c.title}</span>
                  <span className="block text-sm font-bold text-ink-faint">
                    {person?.name ?? '—'} · {c.recurrence ? describeRecurrence(c.recurrence) : 'One time'}
                    {c.routine ? ` · ${c.routine}` : ''}
                  </span>
                </span>
                {c.starsValue > 0 && <span className="text-base font-extrabold text-ember-deep">★ {c.starsValue}</span>}
              </button>
            )
          })}
          <BigButton variant="ghost" onClick={() => openChoreEditor('new')} disabled={people.length === 0}>
            <span className="flex items-center justify-center gap-2">
              <PlusIcon size={20} /> Add chore
            </span>
          </BigButton>
          {people.length === 0 && (
            <p className="text-sm font-semibold text-ink-faint">Add family members first — chores belong to a person.</p>
          )}
        </div>
      </div>

      <div>
        <FieldLabel>Rewards</FieldLabel>
        <div className="flex flex-col gap-2">
          {rewards.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => {
                setEditingReward(r)
                setRewardTitle(r.title)
                setRewardCost(r.costStars)
              }}
              className="pressable flex items-center gap-3 rounded-2xl bg-paper-deep/50 p-3 text-left"
            >
              <span className="min-w-0 flex-1 truncate text-lg font-bold">{r.title}</span>
              <span className="text-base font-extrabold text-ember-deep">★ {r.costStars}</span>
            </button>
          ))}
          <BigButton
            variant="ghost"
            onClick={() => {
              setEditingReward('new')
              setRewardTitle('')
              setRewardCost(10)
            }}
          >
            <span className="flex items-center justify-center gap-2">
              <PlusIcon size={20} /> Add reward
            </span>
          </BigButton>
        </div>
      </div>

      <Dialog
        open={editingChore !== null}
        onClose={() => setEditingChore(null)}
        title={editingChore === 'new' ? 'Add chore' : 'Edit chore'}
      >
        <div className="flex flex-col gap-4">
          <div>
            <FieldLabel>Chore</FieldLabel>
            <OskInput value={choreTitle} onChange={setChoreTitle} placeholder="e.g. Make your bed" autoFocus={editingChore === 'new'} />
          </div>
          <div>
            <FieldLabel>Who</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {people.map((p) => {
                const on = chorePerson === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setChorePerson(p.id)}
                    className={`pressable rounded-full border-2 px-4 py-2 text-base font-bold ${
                      on ? 'border-transparent' : 'border-line bg-card text-ink-soft'
                    }`}
                    style={on ? { backgroundColor: p.color, color: textOn(p.color) } : undefined}
                  >
                    {p.name}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="flex items-end gap-6">
            <div>
              <FieldLabel>Stars</FieldLabel>
              <Stepper value={choreStars} onChange={setChoreStars} max={20} />
            </div>
            <div className="flex-1">
              <FieldLabel>Routine</FieldLabel>
              <SegmentedControl
                value={routine}
                onChange={setRoutine}
                options={[
                  { value: 'any', label: 'Anytime' },
                  { value: 'morning', label: 'Morning' },
                  { value: 'evening', label: 'Evening' }
                ]}
              />
            </div>
          </div>
          <div>
            <FieldLabel>Repeats</FieldLabel>
            <SegmentedControl
              value={schedule}
              onChange={setSchedule}
              options={[
                { value: 'daily', label: 'Every day' },
                { value: 'weekly', label: 'Weekly' },
                { value: 'once', label: 'One time' }
              ]}
            />
            {schedule === 'weekly' && (
              <div className="mt-3 flex gap-2">
                {WEEKDAY_SHORT.map((label, i) => {
                  const on = weekdays.includes(i)
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setWeekdays(on ? weekdays.filter((d) => d !== i) : [...weekdays, i])}
                      className={`pressable flex h-11 w-11 items-center justify-center rounded-full text-base font-extrabold ${
                        on ? 'bg-ember text-white' : 'bg-paper-deep text-ink-soft'
                      }`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          <div className="mt-1 flex gap-3">
            {editingChore !== 'new' && editingChore && (
              <BigButton
                variant="danger"
                onClick={() => {
                  choreMutations.remove.mutate({ id: editingChore.id })
                  setEditingChore(null)
                }}
              >
                Delete
              </BigButton>
            )}
            <div className="flex-1" />
            <BigButton variant="ghost" onClick={() => setEditingChore(null)}>
              Cancel
            </BigButton>
            <BigButton onClick={saveChore} disabled={!choreTitle.trim() || !chorePerson}>
              Save
            </BigButton>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={editingReward !== null}
        onClose={() => setEditingReward(null)}
        title={editingReward === 'new' ? 'Add reward' : 'Edit reward'}
      >
        <div className="flex flex-col gap-4">
          <div>
            <FieldLabel>Reward</FieldLabel>
            <OskInput value={rewardTitle} onChange={setRewardTitle} placeholder="e.g. Movie night pick" autoFocus={editingReward === 'new'} />
          </div>
          <div>
            <FieldLabel>Cost in stars</FieldLabel>
            <Stepper value={rewardCost} onChange={setRewardCost} min={1} max={999} />
          </div>
          <div className="mt-1 flex gap-3">
            {editingReward !== 'new' && editingReward && (
              <BigButton
                variant="danger"
                onClick={() => {
                  rewardMutations.remove.mutate({ id: editingReward.id })
                  setEditingReward(null)
                }}
              >
                Delete
              </BigButton>
            )}
            <div className="flex-1" />
            <BigButton variant="ghost" onClick={() => setEditingReward(null)}>
              Cancel
            </BigButton>
            <BigButton onClick={saveReward} disabled={!rewardTitle.trim()}>
              Save
            </BigButton>
          </div>
        </div>
      </Dialog>
    </div>
  )
}

function WeatherSection() {
  const { data: settings } = useSettings()
  const mutation = useSettingsMutation()
  const search = useCitySearch()
  const [query, setQuery] = useState('')
  if (!settings) return null

  return (
    <div>
      <FieldLabel>Weather</FieldLabel>
      <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
        {settings.weather ? (
          <div className="flex items-center gap-3">
            <span className="flex-1 text-lg font-bold">{settings.weather.label}</span>
            <button
              type="button"
              onClick={() => mutation.mutate({ weather: null })}
              className="pressable rounded-full border-2 border-ember-soft px-4 py-1.5 text-sm font-bold text-ember-deep"
            >
              Remove
            </button>
          </div>
        ) : (
          <p className="text-base font-semibold text-ink-soft">Pick a location to show the forecast in the header.</p>
        )}
        <div className="flex gap-2">
          <OskInput value={query} onChange={setQuery} placeholder="Search city…" className="flex-1" />
          <BigButton variant="ghost" onClick={() => search.mutate(query)} disabled={query.trim().length < 2 || search.isPending}>
            Search
          </BigButton>
        </div>
        {search.data && (
          <div className="flex flex-col gap-1.5">
            {search.data.length === 0 && <p className="text-sm font-bold text-ink-faint">No places found</p>}
            {search.data.map((city) => (
              <button
                key={`${city.lat},${city.lon}`}
                type="button"
                onClick={() => {
                  mutation.mutate({ weather: city })
                  search.reset()
                  setQuery('')
                }}
                className="pressable rounded-xl bg-card px-4 py-2.5 text-left text-base font-bold hover:bg-sun-soft"
              >
                {city.label}
              </button>
            ))}
          </div>
        )}
        <div>
          <FieldLabel>Units</FieldLabel>
          <SegmentedControl
            value={settings.temperatureUnit}
            onChange={(temperatureUnit) => mutation.mutate({ temperatureUnit })}
            options={[
              { value: 'f', label: '°F' },
              { value: 'c', label: '°C' }
            ]}
          />
        </div>
      </div>
    </div>
  )
}

function ParentalLockSection() {
  const { data: auth } = useAuthStatus()
  const authMutations = useAuthMutations()
  const [step, setStep] = useState<null | 'new' | 'confirm'>(null)
  const [firstPin, setFirstPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  if (!auth) return null

  return (
    <div>
      <FieldLabel>Parental lock</FieldLabel>
      <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
        <p className="text-base font-semibold text-ink-soft">
          {auth.pinSet
            ? 'A PIN is required to open settings and manage calendars, people, and sync.'
            : 'Set a PIN so kids can use the calendar but not change settings.'}
        </p>
        <div className="flex gap-3">
          <BigButton
            variant="ghost"
            onClick={() => {
              setError(null)
              setStep('new')
            }}
          >
            {auth.pinSet ? 'Change PIN' : 'Set PIN'}
          </BigButton>
          {auth.pinSet && (
            <BigButton variant="danger" onClick={() => authMutations.setPin.mutate({ pin: null })}>
              Remove PIN
            </BigButton>
          )}
        </div>
      </div>

      <PinDialog
        open={step !== null}
        title={step === 'confirm' ? 'Enter it once more' : 'Choose a PIN (4–8 digits)'}
        error={error}
        onClose={() => setStep(null)}
        onSubmit={(pin) => {
          if (step === 'new') {
            setFirstPin(pin)
            setError(null)
            setStep('confirm')
          } else if (pin === firstPin) {
            authMutations.setPin.mutate({ pin })
            setStep(null)
          } else {
            setError("PINs didn't match — start again")
            setStep('new')
          }
        }}
      />
    </div>
  )
}

function CompanionSection() {
  const { data: settings } = useSettings()
  const mutation = useSettingsMutation()
  const { data: status } = useCompanionStatus()
  const companionMutations = useCompanionMutations()
  const { data: appInfo } = useAppInfo()
  const [qr, setQr] = useState<{ url: string; dataUrl: string } | null>(null)
  const [portDraft, setPortDraft] = useState<string | null>(null)
  if (!settings) return null
  const companion = settings.companion

  const pair = async (): Promise<void> => {
    const { url } = await companionMutations.issueToken.mutateAsync(undefined)
    const dataUrl = await QRCode.toDataURL(url, { width: 480, margin: 1 })
    setQr({ url, dataUrl })
  }

  const draftPort = portDraft === null ? companion.port : Number(portDraft)
  const portValid = Number.isInteger(draftPort) && draftPort >= 1024 && draftPort <= 65535

  return (
    <div>
      <FieldLabel>Companion app</FieldLabel>
      <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
        <div className="flex items-center gap-3">
          <span className="flex-1 text-base font-semibold text-ink-soft">
            Let phones on your home Wi-Fi edit lists, meals, and chores
          </span>
          <Toggle
            checked={companion.enabled}
            onChange={(enabled) => mutation.mutate({ companion: { ...companion, enabled } })}
            label="Companion app"
          />
        </div>

        {companion.enabled && (
          <>
            <div className="flex items-center gap-3">
              <span className="text-base font-bold text-ink-soft">Port</span>
              <div className="w-28">
                <OskInput
                  value={portDraft ?? String(companion.port)}
                  onChange={(v) => setPortDraft(v.replace(/\D/g, '').slice(0, 5))}
                  placeholder="8420"
                />
              </div>
              {portDraft !== null && draftPort !== companion.port && (
                <BigButton
                  variant="ghost"
                  disabled={!portValid}
                  onClick={() => {
                    mutation.mutate({ companion: { ...companion, port: draftPort } })
                    setPortDraft(null)
                  }}
                >
                  Apply
                </BigButton>
              )}
              <span className="flex-1 text-right text-sm font-semibold text-ink-faint">
                {status?.running
                  ? `Serving${status.urls[0] ? ` at ${status.urls[0]}` : ''}`
                  : (status?.lastError ?? 'Starting…')}
              </span>
            </div>

            <div className="flex gap-3">
              <BigButton onClick={() => void pair()} disabled={!status?.running}>
                Pair a phone
              </BigButton>
              {(status?.pairedCount ?? 0) > 0 && (
                <BigButton variant="danger" onClick={() => companionMutations.unpairAll.mutate(undefined)}>
                  Unpair all devices ({status?.pairedCount})
                </BigButton>
              )}
            </div>
            <p className="text-sm font-semibold text-ink-faint">
              {appInfo?.platform === 'linux' ? (
                <>
                  If phones can't connect, open the port in the firewall:{' '}
                  <span className="font-mono font-bold">sudo ufw allow {companion.port}/tcp</span>
                </>
              ) : (
                "If phones can't connect, allow OpenSkyLight through Windows Firewall (Private networks)."
              )}
            </p>
          </>
        )}
      </div>

      <Dialog open={qr !== null} onClose={() => setQr(null)} title="Scan with the phone's camera">
        {qr && (
          <div className="flex flex-col items-center gap-3">
            <img src={qr.dataUrl} alt="Pairing QR code" className="h-64 w-64 rounded-xl bg-white p-2" />
            <p className="max-w-sm text-center text-sm font-semibold break-all text-ink-faint">{qr.url}</p>
            {(status?.urls.length ?? 0) > 1 && (
              <p className="max-w-sm text-center text-xs font-semibold text-ink-faint">
                Wrong network? This computer is also reachable at{' '}
                {status?.urls.slice(1).map((u) => new URL(u).hostname).join(', ')}
              </p>
            )}
            <p className="max-w-sm text-center text-sm font-semibold text-ink-soft">
              Then use the phone browser's “Add to Home Screen” to keep it like an app. Each scan pairs one
              device — close this and pair again for the next phone.
            </p>
            <BigButton onClick={() => setQr(null)}>Done</BigButton>
          </div>
        )}
      </Dialog>
    </div>
  )
}

function minutesToHhMm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

function hhMmToMinutes(s: string): number {
  const [h, m] = s.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

const SOURCE_LABEL = { folder: 'Folder', onedrive: 'OneDrive', gdrive: 'Google Drive' } as const

function ScreensaverSection() {
  const { data: settings } = useSettings()
  const mutation = useSettingsMutation()
  const queryClient = useQueryClient()
  const [type, setType] = useState<'folder' | 'onedrive' | 'gdrive'>('onedrive')
  const [link, setLink] = useState('')
  const [statuses, setStatuses] = useState<Record<string, { count: number; error: string | null }>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  if (!settings) return null
  const ss = settings.screensaver
  const photos = settings.photos
  const hasCloud = photos.sources.some((s) => s.type !== 'folder')

  const apply = async (change: Partial<typeof photos>): Promise<void> => {
    setSyncing(true)
    try {
      await ipcInvoke('settings:set', { patch: { photos: { ...photos, ...change } } })
      const res = await ipcInvoke('screensaver:syncPhotos', undefined)
      setStatuses(Object.fromEntries(res.sources.map((s) => [s.id, { count: s.count, error: s.error }])))
      setNotice(res.notice)
      void queryClient.invalidateQueries({ queryKey: ['screensaverPhotos'] })
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
    } finally {
      setSyncing(false)
    }
  }

  const addSource = async (location: string): Promise<void> => {
    const id = crypto.randomUUID().slice(0, 8)
    await apply({ sources: [...photos.sources, { id, type, location }] })
    setLink('')
  }

  const addFolder = async (): Promise<void> => {
    const res = await ipcInvoke('screensaver:pickFolder', undefined)
    if (res.folder) await addSource(res.folder)
  }

  return (
    <div>
      <FieldLabel>Photos (Photo tile &amp; screensaver)</FieldLabel>
      <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
        {photos.sources.length === 0 && (
          <p className="text-sm font-semibold text-ink-faint">No photo sources yet. Add a folder or shared link below.</p>
        )}
        {photos.sources.map((s) => {
          const st = statuses[s.id]
          return (
            <div key={s.id} className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-base font-bold text-ink-soft">
                  {SOURCE_LABEL[s.type]}: {s.location}
                </div>
                {st && (
                  <div className={`text-sm font-semibold ${st.error ? 'text-red-600' : 'text-ink-faint'}`}>
                    {st.error ?? `${st.count} photo${st.count === 1 ? '' : 's'}`}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={syncing}
                onClick={() => void apply({ sources: photos.sources.filter((x) => x.id !== s.id) })}
                className="pressable rounded-full border-2 border-line bg-card px-4 py-1.5 text-sm font-bold text-ink-soft"
              >
                Remove
              </button>
            </div>
          )
        })}
        <SegmentedControl
          value={type}
          onChange={setType}
          options={[
            { value: 'onedrive', label: 'OneDrive' },
            { value: 'gdrive', label: 'Google Drive' },
            { value: 'folder', label: 'Folder' }
          ]}
        />
        {type === 'folder' ? (
          <BigButton variant="ghost" disabled={syncing} onClick={() => void addFolder()}>
            Choose folder to add
          </BigButton>
        ) : (
          <div className="flex flex-col gap-2">
            <OskInput
              value={link}
              onChange={setLink}
              placeholder={type === 'onedrive' ? 'OneDrive shared folder link' : 'Google Drive shared folder link'}
            />
            <p className="text-sm font-semibold text-ink-faint">
              Folder shared with &quot;Anyone with the link&quot;. Photos are read-only and checked for changes every 30 minutes.
            </p>
            <BigButton variant="ghost" disabled={syncing || link.trim() === ''} onClick={() => void addSource(link.trim())}>
              Add source
            </BigButton>
          </div>
        )}
        {(syncing || notice) && <p className="text-sm font-bold text-ink-soft">{syncing ? 'Syncing…' : notice}</p>}
        <div className="flex items-center gap-3">
          <span className="flex-1 text-base font-semibold text-ink-soft">Shuffle photos from all sources</span>
          <Toggle checked={photos.shuffle !== false} onChange={(shuffle) => void apply({ shuffle })} label="Shuffle photos" />
        </div>
        {hasCloud && (
          <>
            <div className="flex items-center gap-3">
              <span className="flex-1 text-base font-semibold text-ink-soft">
                Keep copies on this device (otherwise photos stream over the internet)
              </span>
              <Toggle checked={photos.keepCopies === true} onChange={(keepCopies) => void apply({ keepCopies })} label="Keep copies on this device" />
            </div>
            <div className="flex items-center gap-3">
              <span className="flex-1 text-base font-semibold text-ink-soft">Photo quality</span>
              <SegmentedControl
                value={photos.quality ?? 'display'}
                onChange={(quality) => void apply({ quality })}
                options={[
                  { value: 'display', label: 'Fit to screen' },
                  { value: 'original', label: 'Original' }
                ]}
              />
            </div>
          </>
        )}
        <div className="flex items-end gap-6">
          <div>
            <FieldLabel>Screensaver starts after (minutes idle, 0 = never)</FieldLabel>
            <Stepper
              value={ss.idleMinutes}
              min={0}
              max={120}
              onChange={(idleMinutes) => mutation.mutate({ screensaver: { ...ss, idleMinutes } })}
            />
          </div>
          <div className="flex-1" />
          <BigButton variant="ghost" onClick={() => void ipcInvoke('kiosk:previewScreensaver', undefined)}>
            Preview
          </BigButton>
        </div>
      </div>
    </div>
  )
}
function SleepSection() {
  const { data: settings } = useSettings()
  const mutation = useSettingsMutation()
  if (!settings) return null
  const sleep = settings.sleep
  return (
    <div>
      <FieldLabel>Sleep schedule</FieldLabel>
      <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
        <div className="flex items-center gap-3">
          <span className="flex-1 text-base font-semibold text-ink-soft">
            Turn the screen dark overnight; tap to wake.
          </span>
          <Toggle checked={sleep.enabled} onChange={(enabled) => mutation.mutate({ sleep: { ...sleep, enabled } })} label="Sleep mode" />
        </div>
        {sleep.enabled && (
          <div className="grid grid-cols-2 gap-4">
            <TimeField
              label="Sleep at"
              minutes={hhMmToMinutes(sleep.start)}
              timeFormat={settings.timeFormat}
              onChange={(m) => mutation.mutate({ sleep: { ...sleep, start: minutesToHhMm(m) } })}
            />
            <TimeField
              label="Wake at"
              minutes={hhMmToMinutes(sleep.end)}
              timeFormat={settings.timeFormat}
              onChange={(m) => mutation.mutate({ sleep: { ...sleep, end: minutesToHhMm(m) } })}
            />
          </div>
        )}
      </div>
    </div>
  )
}

function GeneralTab() {
  const { data: settings } = useSettings()
  const mutation = useSettingsMutation()
  if (!settings) return null
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <div>
        <FieldLabel>Appearance</FieldLabel>
        <SegmentedControl
          value={settings.theme}
          onChange={(theme) => mutation.mutate({ theme })}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'auto', label: 'Sunset to sunrise' }
          ]}
        />
        {settings.theme === 'auto' && (
          <p className="mt-2 text-sm font-semibold text-ink-faint">
            {settings.weather
              ? `Sun times computed for ${settings.weather.label}.`
              : 'No location set — using 7:00 pm to 7:00 am. Pick a weather location below for real sun times.'}
          </p>
        )}
      </div>
      <WeatherSection />
      <ScreensaverSection />
      <SleepSection />
      <ParentalLockSection />
      <CompanionSection />
      <div>
        <FieldLabel>Default screen</FieldLabel>
        <SegmentedControl
          value={settings.defaultView === 'home' ? 'home' : 'week'}
          onChange={(defaultView) => mutation.mutate({ defaultView })}
          options={[
            { value: 'home', label: 'Home' },
            { value: 'week', label: 'Week' }
          ]}
        />
      </div>
      <div>
        <FieldLabel>Week starts on</FieldLabel>
        <SegmentedControl
          value={String(settings.weekStartsOn) as '0' | '1'}
          onChange={(v) => mutation.mutate({ weekStartsOn: Number(v) as 0 | 1 })}
          options={[
            { value: '0', label: 'Sunday' },
            { value: '1', label: 'Monday' }
          ]}
        />
      </div>
      <div>
        <FieldLabel>Time format</FieldLabel>
        <SegmentedControl
          value={settings.timeFormat}
          onChange={(timeFormat) => mutation.mutate({ timeFormat })}
          options={[
            { value: '12h', label: '12-hour' },
            { value: '24h', label: '24-hour' }
          ]}
        />
      </div>
      <div>
        <FieldLabel>Text &amp; UI size</FieldLabel>
        <SegmentedControl
          value={String(settings.uiScale) as '100'}
          onChange={(v) => mutation.mutate({ uiScale: Number(v) })}
          options={[
            { value: '100', label: 'Small' },
            { value: '125', label: 'Medium' },
            { value: '150', label: 'Large' }
          ]}
        />
      </div>
      <div className="flex items-center gap-3 rounded-2xl bg-paper-deep/50 p-4">
        <span className="flex-1 text-base font-semibold text-ink-soft">
          Launch OpenSkyLight when the computer starts (installed app only)
        </span>
        <Toggle
          checked={settings.launchOnStartup}
          onChange={(launchOnStartup) => mutation.mutate({ launchOnStartup })}
          label="Launch on startup"
        />
      </div>
    </div>
  )
}
