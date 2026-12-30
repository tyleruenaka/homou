import { ClipboardList } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { EmptyState, Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { FormBuilder } from '@/features/forms/builder'
import { useForm } from '@/features/forms/data'

const BACK = { to: '/forms', label: 'Forms' }
export default function FormPage() {
  const { id = '' } = useParams(), { data, error, refetch } = useForm(id), gone = (error as { code?: string } | null)?.code === 'not_found'
  if (data && !gone) return <FormBuilder key={id} form={data} />
  if (!error) return <Page title={<Skeleton className="h-5 w-40" />} back={BACK} flush><div className="flex justify-center px-4 pt-16"><Skeleton className="h-96 w-full max-w-xl rounded-xl" /></div></Page>
  return <Page title="Form" back={BACK}><EmptyState icon={ClipboardList} title={gone ? 'This form is gone' : 'This form did not load'} description={gone ? 'It was deleted, or the link is out of date.' : error.message}>{gone ? <Button variant="outline" asChild><Link to="/forms">All forms</Link></Button> : <Button variant="outline" onClick={() => void refetch()}>Try again</Button>}</EmptyState></Page>
}
