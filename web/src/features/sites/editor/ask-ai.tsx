import { ArrowUp, Sparkles } from 'lucide-react'
import { useState } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { Act } from './act'
import { useEditor } from './context'
import { isWords, kindOf, NAMES, type Component } from './types'

const FOR_WORDS = [['Shorter', 'Make this shorter. Keep what it says.'], ['Friendlier', 'Make this sound friendlier and warmer. Keep what it says.'], ['Fix spelling', 'Fix spelling and grammar. Change nothing else.'], ['Clearer', 'Say this in simpler, clearer words.']]
const FOR_SECTIONS = [['Shorter', 'Make the words in this section shorter. Keep the layout.'], ['Friendlier', 'Make the words in this section sound friendlier and warmer. Keep the layout.'], ['Fix spelling', 'Fix spelling and grammar in this section. Change nothing else.'], ['New layout', 'Give this section a fresh, different layout with the same content.']]

export function AskAi({ on, text }: { on: Component; text?: boolean }) {
  const { askAi } = useEditor(), [open, setOpen] = useState(false), [ask, setAsk] = useState(''), need = useNeed('ai'), words = isWords(kindOf(on)), name = NAMES[kindOf(on)!].toLowerCase()
  const go = (what: string) => { if (!what.trim()) return; setOpen(false); setAsk(''); void askAi(on, what.trim()) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Act icon={Sparkles} label="Ask AI" text={text} className="[&_svg]:text-brand" /></PopoverTrigger>
      <PopoverContent align="center" sideOffset={8} className="w-80 p-2" onMouseDown={e => e.stopPropagation()}>
        {need.missing ? <NeedNote name="ai" /> : (
          <form onSubmit={e => { e.preventDefault(); go(ask) }}>
            <div className="flex items-end gap-1.5 rounded-md border px-2.5 py-1 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40">
              <TextareaAutosize autoFocus aria-label={`What should be different about this ${name}?`} placeholder={`What should be different about this ${name}?`} maxRows={5} value={ask} onChange={e => setAsk(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(ask) } }} className="min-w-0 flex-1 resize-none bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground" />
              <Button type="submit" variant="secondary" size="icon-sm" className="size-7" aria-label="Ask AI" disabled={!ask.trim()}><ArrowUp /></Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">{(words ? FOR_WORDS : FOR_SECTIONS).map(([label, what]) => <Button key={label} type="button" variant="outline" size="xs" className="font-normal" onClick={() => go(what)}>{label}</Button>)}</div>
          </form>
        )}
      </PopoverContent>
    </Popover>
  )
}
