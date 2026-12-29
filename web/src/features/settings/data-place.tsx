import { Download } from 'lucide-react'
import type { HostView } from '@shared/host'
import { Button } from '@/components/ui/button'
import { api, showError } from '@/lib/api'
import { ago, fileSize } from '@/lib/format'
import { at } from '@/lib/place'
import { useHost } from './online-going'

/** Where the data is right now, in one plain line. */
export const whereIsData = (view: HostView | undefined) => (!view?.online ? 'Your data is on this computer.' : view.host?.key === 'vercel' ? 'Your data is in your Supabase account, and Vercel runs the app.' : `Your data is in your ${view.host?.name} account.`)
export const DataPlace = () => <>{whereIsData(useHost().data)}</>

/** The browser takes the file by itself and cannot ask for the password, so that comes first. */
const download = () => api.post('/me/prove').then(() => { location.assign(at('/api/host/copy')) }, showError)
/** Once the CRM runs online: how much is there, and all of it in one file to keep. Nothing while it is on this computer. */
export function StoredOnline({ className }: { className?: string }) {
  const { data: view } = useHost(), stored = view?.online && view.stored
  if (!stored) return null
  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-52 flex-1 text-[13px] text-pretty"><span className="text-foreground">{fileSize(stored.bytes)}</span> <span className="text-muted-foreground">{stored.copiedAt ? `Last copy downloaded ${ago(stored.copiedAt)}.` : 'No copy downloaded yet.'} A copy is everything in one file, to keep somewhere else. Homou on a computer can go on with it.</span></p>
        <Button variant="outline" size="sm" onClick={() => void download()}><Download />Download a copy</Button>
      </div>
    </div>
  )
}
