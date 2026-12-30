import type { FormRow, FormView } from '@shared/forms'
import { cn } from '@/lib/utils'

export function FormBadge({ form, short }: { form: Pick<FormRow, 'changed' | 'url'> & { live: FormRow['live'] | FormView['live'] }; short?: boolean }) {
  const away = form.live && !form.url, text = !form.live ? 'Draft' : away ? short ? 'Waiting' : 'Needs Cloudflare' : form.changed && !short ? 'Online, changed' : 'Online'
  return <span title={away ? 'Nobody can open it until Cloudflare is connected.' : form.live && form.changed ? 'Online. Your latest changes are not published yet.' : undefined} className="inline-flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap text-muted-foreground"><span className={cn('size-1.5 rounded-full', !form.live ? 'bg-muted-foreground/50' : away || form.changed ? 'bg-warning' : 'bg-success')} />{text}</span>
}
