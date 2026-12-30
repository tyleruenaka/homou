import { useNavigate } from 'react-router'
import { Page } from '@/components/app/page'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { useDomains, useSites } from '@/features/sites/data'
import { DomainButtons, DomainList } from '@/features/sites/domains'
import { NewSiteButton, SiteList } from '@/features/sites/list'
import { ScanDialog } from '@/features/sites/scan'
import { useMay } from '@/features/records/assign'
import { useSearchParams } from '@/hooks/use-search-params'

export default function SitesPage() {
  const [params, setParams] = useSearchParams(), navigate = useNavigate(), { data: sites } = useSites(), { data } = useDomains(), may = useMay()('setup'), domains = params.get('tab') === 'domains'
  return (
    <Page title="Websites" flush actions={domains ? <DomainButtons /> : may && !!sites?.length && <NewSiteButton />}>
      <div className="flex h-full flex-col">
        <TabBar aria-label="Websites"><TabButton active={!domains} count={sites?.length} onClick={() => void navigate('/sites')}>Websites</TabButton><TabButton active={domains} count={data?.domains.length} onClick={() => void navigate('/sites?tab=domains')}>Domains</TabButton></TabBar>
        <div className="@container min-h-0 flex-1 overflow-y-auto p-4 md:p-6">{domains ? <DomainList /> : <SiteList />}</div>
      </div>
      <ScanDialog open={may && params.has('check')} onOpenChange={open => { if (!open) setParams(p => { p.delete('check'); return p }, { replace: true }) }} />
    </Page>
  )
}
