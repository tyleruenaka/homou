import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { macApp, tellApp } from '@/features/leads/app'
import { Frame } from '@/features/team/frame'
import { CodeInput, PasswordInput } from '@/features/team/password'
import { api, type ApiError, showError } from '@/lib/api'
import { goElsewhere } from '@/lib/place'
import { TEAM_DOOR } from '@/lib/queries'

type Said = { code?: true; at?: string }
export function useSignIn(label: string, onIn: (at?: string) => unknown, known = '') {
  const [email, setEmail] = useState(known), [password, setPassword] = useState(''), [code, setCode] = useState(''), [step, setStep] = useState<'password' | 'code'>('password'), [wrong, setWrong] = useState(''), [busy, setBusy] = useState(false)
  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const said = await (step === 'code' ? api.post<Said>('/in/code', { code }) : api.post<Said>('/in/password', { email, password }))
      if (!said.code) return void await onIn(said.at)
      setStep('code')
    } catch (err) {
      if ((err as ApiError).code === 'start_over') { setStep('password'); setPassword(''); setCode('') }
      setWrong((err as Error).message)
    }
    setBusy(false)
  }
  const type = (set: (v: string) => void) => (v: string) => { set(v); setWrong('') }, coding = step === 'code'
  return {
    ...(coding && { title: 'Enter the 6 digits from your app', foot: 'Lost your phone? One of the eight codes you kept works here too. Without them, start again and get a new link.' }),
    form: (
      <form onSubmit={go} className="grid gap-4">
        {coding ? <CodeInput label="Code" value={code} onChange={type(setCode)} error={wrong} /> : <>
          <div><label htmlFor="email" className="mb-1.5 block text-[13px] font-medium">Email</label><Input id="email" name="email" type="email" autoFocus={!known} autoComplete="username" value={email} onChange={e => type(setEmail)(e.target.value)} /></div>
          <div><label htmlFor="password" className="mb-1.5 block text-[13px] font-medium">Password</label><PasswordInput id="password" name="password" autoFocus={!!known} autoComplete="current-password" value={password} onChange={type(setPassword)} error={wrong} /></div>
        </>}
        <Button type="submit" disabled={busy || (coding ? !code.trim() : !email.trim() || !password)}>{busy && <Spinner />}{coding ? 'Continue' : label}</Button>
      </form>
    ),
  }
}
export default function SignIn() {
  // Loaded anew, so nothing is left of whoever was here before.
  const [file, setFile] = useState(''), { title = 'Sign in', foot, form } = useSignIn('Sign in', at => { if (!goElsewhere(at)) location.reload() })
  const press = (text: string, does: () => void) => <button type="button" className="rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={does}>{text}</button>
  // The app shows the online CRM of its own computer and no other, and that computer can let its owner in. Nobody invited whoever sits at the computer itself.
  const lost = TEAM_DOOR ? macApp ? <>Lost your password or your phone? {press('This computer can let you in', () => void tellApp({ do: 'home' }))}</> : 'Lost your password? Ask the person who invited you for a new link. If this is your own CRM, open Homou on the computer you put it online from, which can let you in.'
    : file ? <>Open this file on this computer. It leads to a page for a new password: <code className="font-mono text-xs wrap-anywhere text-foreground select-all">{file}</code></>
    : press('Lost your password?', () => void api.post<{ file: string }>('/in/lost').then(r => setFile(r.file), showError))
  return <Frame title={title} foot={foot ?? lost}>{form}</Frame>
}
