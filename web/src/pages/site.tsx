import { Globe } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { EmptyState, Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useSite } from '@/features/sites/data'
import { EditorBones } from '@/features/sites/editor/bones'
import { BACK, Screen } from '@/features/sites/editor/screen'

export default function SitePage() {
  const { id = '' } = useParams(), { data, error, refetch } = useSite(id), gone = (error as { code?: string } | null)?.code === 'not_found'
  if (data?.pages.length && !gone) return <Screen key={id} site={data} />
  if (!error) return <Page title={<Skeleton className="h-5 w-40" />} back={BACK} flush><EditorBones /></Page>
  return <Page title="Website" back={BACK}><EmptyState icon={Globe} title={gone ? 'This website is gone' : 'This website did not load'} description={gone ? 'It was deleted, or the link is out of date.' : error.message}>{gone ? <Button variant="outline" asChild><Link to="/sites">All websites</Link></Button> : <Button variant="outline" onClick={() => void refetch()}>Try again</Button>}</EmptyState></Page>
}
