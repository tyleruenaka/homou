import { ArrowLeftRight, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { COMPANY, isCompany, type Model, type ModelErrorData, type ModelId } from '@shared/models'
import { BrandLogo } from '@/components/app/brand-logo'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { closest, insteadOf, shortName, switchTo, useModels } from './data'

/** Which model an error is about. Null when it is about something else, such as your own limit. */
export const failedModel = (data: unknown): ModelErrorData | null => (data && typeof data === 'object' && 'company' in data && isCompany(data.company) ? data as ModelErrorData : null)

/** One click to another AI that is connected and works. Nothing at all when there is none, or when the error is not about a model. */
export function UseInstead({ code, data, onSwitch, onRetry }: { code: string; data: unknown; /** Where the choice is kept in one place, such as a chat. Everywhere else the default changes. */ onSwitch?: (model: ModelId) => void; onRetry?: () => void }) {
  const { data: view } = useModels(), failed = failedModel(data), [busy, setBusy] = useState(false)
  if (!failed) return null
  // Without internet only what runs on this computer can help.
  const others = insteadOf(view, failed).filter(m => code !== 'offline' || failed.company === 'ollama' || m.company === 'ollama')
  // Only the one model is gone or closed, so another one of the same company comes first.
  const near = view && /^model_(gone|closed)$/.test(code) ? closest({ ...view, models: view.models.filter(m => m.id !== failed.model) }, failed.company) : undefined
  if (near) others.unshift(near)
  if (!others.length) return null
  const use = async (m: Model) => {
    if (onSwitch) return onSwitch(m.id)
    setBusy(true)
    const done = await switchTo(m.company)
    setBusy(false)
    if (done) onRetry?.()
  }
  if (others.length === 1) return <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void use(others[0])}>{busy ? <Spinner /> : <BrandLogo brand={others[0].company} className="size-3.5" />}Use {near ? shortName(near) : COMPANY[others[0].company].name} instead</Button>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="xs" variant="outline" disabled={busy}>{busy ? <Spinner /> : <ArrowLeftRight />}Use another AI<ChevronDown className="opacity-60" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">{others.map(m => <DropdownMenuItem key={m.id} title={shortName(m)} onSelect={() => void use(m)}><BrandLogo brand={m.company} className="size-4" /><span className="min-w-0 flex-1 truncate">{COMPANY[m.company].name}</span><span className="truncate text-xs text-muted-foreground">{shortName(m)}</span></DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  )
}
