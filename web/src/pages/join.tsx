import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { firstName } from '@shared/people'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Frame } from '@/features/team/frame'
import { PasswordInput } from '@/features/team/password'
import { api, type ApiError } from '@/lib/api'
import { at, goElsewhere } from '@/lib/place'
import { useSignIn } from './sign-in'

type Link = { kind: 'invite' | 'reset'; name: string; business: string; email: string | null; has?: true; signedIn?: boolean; by?: string | null }
const titleOf = (link: Link) => `${firstName(link.name)}, you are invited${link.business ? ` to ${link.business}` : ''}`
function WithLogin({ link, token }: { link: Link; token: string }) {
  const [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false), join = () => api.post('/in/accept', { token }).then(() => location.replace(at('/')))
  const { title = titleOf(link), foot, form } = useSignIn('Join', join, link.email ?? '')
  if (link.signedIn) return (
    <Frame title={titleOf(link)} text="You are signed in already.">
      <div className="grid gap-1.5"><Button autoFocus disabled={busy} onClick={() => { setBusy(true); join().catch((err: Error) => { setWrong(err.message); setBusy(false) }) }}>{busy && <Spinner />}Join</Button>{wrong && <p role="alert" className="text-[13px] text-pretty text-destructive">{wrong}</p>}</div>
    </Frame>
  )
  return <Frame title={title} text={foot ? undefined : 'You already have a login. Sign in with your usual password to join.'} foot={foot ?? `You never chose a password, or do not know it? Tell ${link.by ?? 'whoever invited you'}. The person who set Homou up can give you a link for a new one.`}>{form}</Frame>
}
/** Where a private link leads. What makes it work stands after the #, which a browser never sends along by itself. */
export default function Join() {
  const [token] = useState(() => location.hash.slice(1)), { data: link, error } = useQuery({ queryKey: ['join'], queryFn: () => api.post<Link>('/in/link', { token }), enabled: token.length > 20, retry: false })
  const [password, setPassword] = useState(''), [email, setEmail] = useState(''), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false)
  if (error || token.length <= 20) return <Frame title="This link does not work any more" text={(error as ApiError | null)?.code === 'used' ? error!.message.replace(/^[^.]*\. /, '') : error?.message ?? 'Part of it is missing. Copy all of it, or ask for a new one.'} foot={<a href={at('/')} className="font-medium text-foreground underline-offset-4 hover:underline">Sign in instead</a>} />
  if (!link) return null
  if (link.has) return <WithLogin link={link} token={token} />
  const invited = link.kind === 'invite', go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    // Not a step in the history, so Back never leads to a link that was used.
    try { const said = await api.post<{ at?: string }>('/in/accept', { token, password, ...(!link.email && { email }) }); if (!goElsewhere(said.at)) location.replace(at('/')); return } catch (err) { setWrong((err as Error).message) }
    setBusy(false)
  }
  return (
    <Frame title={invited ? titleOf(link) : 'Choose a new password'} text={link.email ? <>You sign in with <span className="text-foreground">{link.email}</span> and this password from now on.</> : 'You sign in with this email and password from now on.'}>
      <form onSubmit={go} className="grid gap-4">
        {/* So a password app saves it under the right name. */}
        {link.email ? <input type="email" name="email" autoComplete="username" value={link.email} readOnly hidden /> : <div><label htmlFor="email" className="mb-1.5 block text-[13px] font-medium">Your email</label><Input id="email" type="email" autoFocus autoComplete="username" value={email} onChange={e => { setEmail(e.target.value); setWrong('') }} /></div>}
        <div><label htmlFor="password" className="mb-1.5 block text-[13px] font-medium">Password</label><PasswordInput id="password" name="password" autoFocus={!!link.email} autoComplete="new-password" value={password} onChange={v => { setPassword(v); setWrong('') }} error={wrong} />{!wrong && <p className="mt-1.5 text-[13px] text-muted-foreground">At least 12 characters</p>}</div>
        <Button type="submit" disabled={busy || !password || (!link.email && !email.trim())}>{busy && <Spinner />}{invited ? 'Join' : 'Save and sign in'}</Button>
      </form>
    </Frame>
  )
}
