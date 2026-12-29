import { Check, Copy, ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

export const host = (url: string) => url.replace(/^https?:\/\//, '')
/** An address of yours: to read, to copy and to open. */
export function Address({ url, name = 'the page' }: { url: string; name?: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t) }, [copied])
  return (
    <div className="flex items-center gap-1 rounded-md border py-1 pr-1 pl-3 max-sm:w-0 max-sm:min-w-full">
      <span className="min-w-0 flex-1 truncate" title={url}>{host(url)}</span>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={copied ? 'Copied' : 'Copy address'} onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>{copied ? <Check className="text-success" /> : <Copy />}</Button>
      <Button asChild variant="ghost" size="icon-sm"><a href={url} target="_blank" rel="noreferrer" aria-label={`Open ${name}`}><ExternalLink /></a></Button>
    </div>
  )
}
