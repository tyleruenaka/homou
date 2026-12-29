import { Ellipsis, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Account } from '@shared/accounts'
import { BrandLogo, brandAt } from '@/components/app/brand-logo'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { removeAccount, useAccounts } from '@/features/accounts/data'
import { AccountDialog } from '@/features/accounts/sign-in'
import { useWhomToAsk } from '@/features/needs/use-need'

export function AccountsInput({ label, value, onChange }: { label: string; value: string[]; onChange: (ids: string[]) => void }) {
  const { data: accounts } = useAccounts(), whom = useWhomToAsk('/settings/connections'), confirm = useConfirm()
  const [open, setOpen] = useState<'add' | 'again' | null>(null), [site, setSite] = useState<Account | null>(null)
  const signIn = (account: Account | null) => { setSite(account); setOpen(account ? 'again' : 'add') }
  const remove = async ({ id, name }: Account) => {
    if (!await confirm({ title: `Remove ${name}?`, description: 'The Homou app signs out of it. Steps that use it stop working until you choose another account there.', action: 'Remove', destructive: true })) return
    onChange(value.filter(v => v !== id))
    if (!await removeAccount(id)) onChange(value)
  }
  if (!accounts) return <Skeleton className="h-9" />
  const rows = [...accounts, ...value.filter(v => !accounts.some(a => a.id === v)).map(id => ({ id, name: 'Removed account', url: null, signedOut: false }))]
  return (
    <div className="space-y-2">
      {rows.length ? (
        <ul aria-label={label} className="divide-y rounded-lg border">
          {rows.map(a => (
            <li key={a.id} className="flex min-h-10 items-center gap-2 pr-1.5 pl-3 text-[13px]">
              <label className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch">
                <Checkbox checked={value.includes(a.id)} onCheckedChange={on => onChange(on ? [...value, a.id] : value.filter(v => v !== a.id))} />
                {a.url && <BrandLogo brand={brandAt(a.url)} name={a.name} />}
                <span className={a.url ? 'truncate' : 'truncate text-destructive'}>{a.name}</span>
              </label>
              {a.url && <span className={a.signedOut ? 'shrink-0 text-xs text-warning last:pr-1.5' : 'shrink-0 text-xs text-muted-foreground last:pr-1.5'}>{a.signedOut ? 'Signed out' : 'Signed in'}</span>}
              {a.url && !whom && (
                <>
                  {a.signedOut && <Button variant="outline" size="xs" onClick={() => signIn(a)}>Sign in</Button>}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`More for ${a.name}`} className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => void remove(a)}><Trash2 />Remove</DropdownMenuItem></DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-pretty text-muted-foreground">Without one, AI looks at the public web only. With one it can also read a site you are signed in to, such as LinkedIn.</p>}
      <Button variant="outline" size="sm" className="text-muted-foreground" onClick={() => signIn(null)}><Plus />Add an account</Button>
      {value.length > 0 && <p className="text-xs text-pretty text-muted-foreground">{whom ? `Uses accounts that ${whom} signed in to, so that computer has to be on with Homou open.` : 'Uses your accounts, so your computer has to be on with Homou open.'} If it is off, people wait here.</p>}
      <AccountDialog open={!!open} site={site} accounts={accounts} onPick={setSite} onClose={() => setOpen(null)} onReady={id => { if (open === 'add' && !value.includes(id)) onChange([...value, id]); setOpen(null) }} />
    </div>
  )
}
