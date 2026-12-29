import { useState, type ReactNode } from 'react'
import { Wordmark } from '@/components/app/logo'
import { Button } from '@/components/ui/button'
import { api, showError } from '@/lib/api'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { CodeSetup } from './password'
import { ProveWindow } from './prove'

/** The page in front of the CRM: signing in, joining, the six digits. */
export function Frame({ title, text, children, foot, grows }: { title: string; text?: ReactNode; children?: ReactNode; foot?: ReactNode; grows?: boolean }) {
  return (
    <div className="glass-pane relative grid h-svh overflow-y-auto">
      {/* Where the window is taken hold of in the desktop app. */}
      <div className="top-row absolute inset-x-0 top-0 h-(--top-h)" />
      <main className={cn('mx-auto grid w-full max-w-sm gap-6 px-4 py-10', grows ? 'content-start sm:pt-[14svh]' : 'content-center')}>
        <Wordmark />
        <div><h1 className="text-xl font-semibold tracking-tight text-pretty">{title}</h1>{text && <p className="mt-1.5 text-pretty text-muted-foreground">{text}</p>}</div>
        {children}
        {foot && <p className="text-[13px] text-pretty text-muted-foreground">{foot}</p>}
      </main>
    </div>
  )
}
/** Gone from this computer. The page starts anew, so nothing of theirs stays in its memory. */
export const signOut = () => api.post('/in/out').then(() => location.assign(at('/')), showError)
/** A password alone is not enough once the CRM can be opened from anywhere. The server lets nothing else through before that. */
export function CodeNeeded() {
  const [on, setOn] = useState(0)
  // Loaded anew once they are on, because nothing but this page was let through until now.
  const next = () => void api.get<{ twoStep: boolean }>('/me').then(me => { if (me.twoStep) location.reload(); else setOn(n => n + 1) }, showError)
  return (
    <>
      <Frame title="One more lock" text="This CRM can be opened from anywhere, so signing in also takes six digits from your phone." foot={<Button variant="link" className="h-auto p-0 text-[13px]" onClick={() => void signOut()}>Sign out</Button>}>
        <CodeSetup key={on} onDone={next} />
      </Frame>
      <ProveWindow />
    </>
  )
}
