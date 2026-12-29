import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { copyOf } from '@shared/host'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Deleted } from '@/features/deleted/deleted'
import { tellApp, useAppAbout } from '@/features/leads/app'
import { useOnline } from '@/features/needs/sleep'
import { Stored } from '@/features/needs/stored'
import { useGo, useNeed } from '@/features/needs/use-need'
import { playOpening } from '@/features/opening/play'
import { useSetup } from '@/features/setup/first-run'
import { api, showError } from '@/lib/api'
import { dateTime, fileSize } from '@/lib/format'
import { START_IT } from '@/lib/keys'
import { BASE } from '@/lib/place'
import { useAccount, useMe, usePref, useTeam, type Account } from '@/lib/queries'
import { StoredOnline } from './data-place'
import { DesktopApp } from './desktop-app'
import { Group } from './group'

type Backup = { name: string; size: number; createdAt: number }
const startedAt = () => api.get<{ since: number }>('/health').then(h => h.since)
/** The CRM starts anew to go back to a backup. Waits for the new one, because the old one still answers for a moment. */
async function startedAfter(before: number) {
  for (const until = Date.now() + 90_000; Date.now() < until;) {
    if (await startedAt().then(since => since !== before, () => false)) return
    await new Promise(done => setTimeout(done, 300))
  }
  throw new Error(`The CRM did not start again by itself. ${START_IT}.`)
}
export function DataSettings() {
  const { data: account } = useAccount()
  const me = useMe()
  if (!account) return <div className="space-y-6"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>
  // The rest is about the CRM itself and the computer it runs on.
  if (me && me.role !== 'owner') return <Deleted />
  return (
    <div className="space-y-8">
      <Deleted />
      <Practice account={account} />
      <Sample account={account} />
      <Backups dataDir={account.dataDir} />
      <Along />
      <DesktopApp />
      <Checklist />
      <Again />
    </div>
  )
}

/** Only in the app people download. The app asks for the folder, and once more before it changes anything (desktop/inside.ts). */
function Along() {
  const app = useAppAbout(), online = useOnline()
  return app && !online && <Group id="along" title="A CRM you had before" description="Used the CRM from a folder on this computer? Everything in it is copied into this app. What is here now is put aside in a folder next to it." actions={<Button variant="outline" size="sm" onClick={() => void tellApp({ do: 'bring' })}>Take your data along</Button>}>{null}</Group>
}

/** Only there once it was hidden, so it can be found again. */
function Checklist() {
  const [hidden, setHidden] = usePref('setup_dismissed', false)
  return hidden && <Group id="checklist" title="Getting started" description="You hid the list of things to set up." actions={<Button variant="outline" size="sm" onClick={() => { setHidden(false); toast('Back on Home') }}>Show it on Home</Button>}>{null}</Group>
}

function Again() {
  return <Group id="opening" title="The opening" description="What you saw when the CRM opened for the first time. Nothing changes." actions={<Button variant="outline" size="sm" onClick={() => playOpening('again')}>Play it again</Button>}>{null}</Group>
}

function Practice({ account }: { account: Account }) {
  const qc = useQueryClient()
  const set = (on: boolean) => {
    qc.setQueryData<Account>(['settings', 'account'], old => old && { ...old, practiceMode: on })
    api.post('/account/practice', { on }).catch(err => { showError(err); void qc.invalidateQueries({ queryKey: ['settings'] }) })
  }
  const on = account.practiceMode, texts = useNeed('texts'), email = useNeed('email'), go = useGo()
  return (
    <Group id="practice" title="Practice mode" description="Try everything before you connect anything." actions={<Switch checked={on} onCheckedChange={set} aria-label="Practice mode" />}>
      <div className="rounded-lg border">
        {texts.state && (
          <dl className="divide-y">
            {([['Texts', 'texts', texts], ['Emails', 'email', email]] as const).map(([label, name, need]) => (
              <div key={label} className="flex items-center gap-3 px-4 py-2.5"><dt className="w-20 shrink-0">{label}</dt><dd className="min-w-0 flex-1 text-muted-foreground">{!need.missing ? 'Sent for real' : on ? 'Practice, not sent' : `Not sent. ${need.title}`}</dd>{need.missing && <Button variant="outline" size="xs" onClick={() => go(name)}>{need.action}</Button>}</div>
            ))}
          </dl>
        )}
      </div>
      <p className="mt-3 text-[13px] text-pretty text-muted-foreground">With practice mode on, texts and emails are saved in the conversation and marked as practice, but not sent. It only covers what is not connected yet: once Twilio or Google is connected, what you send there goes out for real. What you scheduled for practice stays practice. Sample contacts always get practice messages.</p>
    </Group>
  )
}

function Sample({ account }: { account: Account }) {
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const run = async (change: () => Promise<unknown>, done: string) => { setBusy(true); try { await change(); toast.success(done) } catch (err) { showError(err) } setBusy(false) }
  const remove = async () => {
    if (await confirm({ title: 'Remove the sample data?', description: 'The sample contacts go, along with their messages, opportunities, tasks and appointments. Your own contacts stay.', action: 'Remove', destructive: true })) await run(() => api.del('/account/sample'), 'Sample data removed')
  }
  return (
    <Group id="sample" title="Sample data" description={account.sampleLoaded ? 'Made-up people, conversations and opportunities are loaded, so you can look around.' : 'Fill the CRM with made-up people, conversations and opportunities to look around. You can take them out again at any time.'}
      actions={<Button variant="outline" size="sm" disabled={busy} onClick={() => (account.sampleLoaded ? remove() : run(() => api.post('/account/sample'), 'Sample data loaded'))}>{busy && <Spinner />}{account.sampleLoaded ? 'Remove' : 'Load'}</Button>}>{null}</Group>
  )
}

/** Everything of an online CRM in one file, back on a computer. */
function UseCopy() {
  const confirm = useConfirm(), qc = useQueryClient(), input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false)
  const go = async (file: File) => {
    const copy = BASE ? null : await copyOf(file), other = copy?.workspace && (copy.name || 'a workspace without a name')
    if (!await confirm({ title: other ? `Go on with this copy of ${other}?` : 'Go on with this copy?', action: 'Use it', description: other ? `${other} is as it was when you downloaded it, and this workspace stays as it is. What is in ${other} now is saved as a backup first. Its automations, agents and planned messages wait until you turn them on again, because some of it may have gone out since.` : 'Everything is as it was when you downloaded it. What is here now is saved as a backup first. Automations, agents and planned messages wait until you turn them on again, because some of it may have gone out since.' })) return
    setBusy(true)
    try { const before = await startedAt(); await api.post('/host/use-copy', file); await startedAfter(before); await qc.invalidateQueries(); toast.success('Everything from the copy is here') } catch (err) { showError(err) }
    setBusy(false)
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="min-w-52 flex-1 text-[13px] text-pretty text-muted-foreground">Downloaded a copy while your CRM ran online? It works here too.</p>
      <input ref={input} type="file" accept=".homou" hidden aria-label="A downloaded copy" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void go(file) }} />
      <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy && <Spinner />}Use a downloaded copy</Button>
    </div>
  )
}
function Backups({ dataDir }: { dataDir: string }) {
  const qc = useQueryClient(), confirm = useConfirm(), { data: setup } = useSetup(), team = useTeam().length > 1, online = useOnline()
  const [busy, setBusy] = useState(false)
  const { data } = useQuery({ queryKey: ['backups'], queryFn: () => api.get<Backup[]>('/backups') })
  const now = async () => {
    setBusy(true)
    try { await api.post('/backups'); await qc.invalidateQueries({ queryKey: ['backups'] }); toast.success('Backup saved') } catch (err) { showError(err) }
    setBusy(false)
  }
  const ask = async (b: Backup) => {
    const when = dateTime(b.createdAt).replace(/^(To|Ye)/, start => start.toLowerCase())
    if (await confirm({ title: `Go back to ${when}?`, action: 'Go back', description: `Everything is as it was then, and what you added or changed since is gone. How it is now is saved as a backup first, so you can change your mind. Automations, agents and planned messages stay on hold until you turn them on again. What was waiting back then, first emails to a list too, may have gone out since and would go out a second time.${team ? ' Who is in your team, and what each may do, stays as it is today.' : ''}${setup?.connected.supabase ? ' Supabase keeps what it has now, and you choose under Connections which of the two to go on with.' : ''}` })) await goBack(b, `Everything is as it was ${when}`)
  }
  const goBack = async (b: Backup, done: string, undo = true) => {
    setBusy(true)
    const id = toast.loading('Going back. This takes a few seconds.', { duration: Infinity })
    try {
      const before = await startedAt(), { startsAgain } = await api.post<{ startsAgain: boolean }>(`/backups/${b.name}/restore`)
      if (!startsAgain) toast('Start the CRM again', { id, duration: Infinity, description: 'Then everything is as it was.' })
      await startedAfter(before)
      await qc.invalidateQueries()
      const [last] = await api.get<Backup[]>('/backups')
      toast.success(done, { id, duration: 10_000, ...(undo && { action: { label: 'Undo', onClick: () => void goBack(last, 'Everything is as it was before', false) } }) })
    } catch (err) { toast.dismiss(id); showError(err) }
    setBusy(false)
  }
  return (
    <Group id="backups" title="Backups" description="A copy is saved once a day while the CRM is running. The last 14 are kept." actions={<Button variant="outline" size="sm" disabled={busy} onClick={now}>{busy && <Spinner />}Back up now</Button>}>
      <div className="space-y-4">
        {!data ? <Skeleton className="h-24" /> : data.length > 0 && (
          <ul className="max-h-52 divide-y overflow-y-auto rounded-lg border">
            {data.map(b => <li key={b.name} className="flex items-center gap-3 px-4 py-2 tabular-nums"><span className="min-w-0 truncate" title={b.name}>{dateTime(b.createdAt)}</span><span className="ml-auto shrink-0 text-[13px] text-muted-foreground">{fileSize(b.size)}</span><Button variant="ghost" size="xs" className="-mr-2 text-muted-foreground" disabled={busy} aria-label={`Go back to ${dateTime(b.createdAt)}`} onClick={() => void ask(b)}>Go back</Button></li>)}
          </ul>
        )}
        <div>
          <p className="mb-1.5 text-[13px] font-medium">Where your data lives</p>
          <Stored className="mb-2.5" />
          {online ? <StoredOnline /> : <>
          <div className="flex items-center gap-1 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
            <code className="min-w-0 flex-1 truncate text-xs" title={dataDir}>{dataDir}</code>
            <Button variant="ghost" size="icon-xs" aria-label="Copy the folder path" title="Copy" onClick={() => navigator.clipboard.writeText(dataDir).then(() => toast('Copied'))}><Copy /></Button>
          </div>
          <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">Everything is in this folder on your computer, with backups in the "backups" folder inside it. A backup covers your records, not the files you uploaded. For a full copy elsewhere, copy the whole folder, including the hidden .key file in it. Without that file, everything you connected has to be connected again.</p>
          <UseCopy />
          </>}
        </div>
      </div>
    </Group>
  )
}
