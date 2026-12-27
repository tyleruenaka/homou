import { format } from 'date-fns'
import { toast } from 'sonner'
import type { Me } from '@shared/team'
import type { ContactView, CustomField } from '@shared/types'
import type { Consent } from '@shared/widget'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { queryClient } from '@/lib/queries'
import { toCsv } from './csv'

export async function exportContacts(ids: string[]) {
  try {
    const [people, fields] = await Promise.all([api.post<(ContactView & { consent: Consent | null })[]>('/contacts/pick', { ids, consent: true }), queryClient.fetchQuery({ queryKey: ['fields'], queryFn: () => api.get<CustomField[]>('/fields') })])
    // The mark at the start makes Excel read accents correctly.
    const me = queryClient.getQueryData<Me>(['me'])
    const url = URL.createObjectURL(new Blob(['\uFEFF', toCsv(people, fields, me?.alone ? [me] : me?.team)], { type: 'text/csv' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: `contacts-${format(new Date(), 'yyyy-MM-dd')}.csv` })
    link.click()
    URL.revokeObjectURL(url)
    toast.success(`Exported ${plural(people.length, 'person', 'people')}`)
  } catch (err) { showError(err) }
}
