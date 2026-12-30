import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleHelp, Lock, Minus, Plus, Sparkles, TriangleAlert, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'
import { lookUp, NEEDS } from '@shared/needs'
import { asLink, dollars, FEES, INFO_TYPES, kindOf, lengthProblem, LIMITS, pathOf, USE_CASES, WAYS, type RegistrationForm } from '@shared/registration'
import type { WidgetView } from '@shared/widget'
import { useConfirm } from '@/components/app/confirm'
import { MultiSelect } from '@/components/app/multi-select'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { api, showError } from '@/lib/api'
import { useAccount } from '@/lib/queries'
import { ScanLine } from '@/features/sites/scan'
import { CloudSettings, useCloud } from '../cloud'
import { Install } from '../widget-install'
import { checkedOn } from './business'
import { CardsField, Facts, Heading, LongField, Note, PickField, SeveralField, TextField, TickField, useDraft, Wrap } from './parts'
import { useWizard } from './use-registration'

const Price = ({ once, monthly }: { once: number; monthly: string }) => <span className="shrink-0 text-right text-[13px] tabular-nums"><span className="block font-medium">{dollars(once)} once</span><span className="block text-muted-foreground">{monthly}</span></span>
export function Volume() {
  const { form } = useWizard(), sole = pathOf(form) === 'sole'
  return (
    <>
      <Heading title="How much will you text?">Twilio charges this to the card on your account. Nothing is charged before you click the button with the price at the end.</Heading>
      {sole ? (
        <div className="flex items-start gap-3 rounded-lg border border-foreground/40 bg-accent/40 px-3.5 py-3"><div className="min-w-0 flex-1"><p className="font-medium">One number</p><p className="text-[13px] text-pretty text-muted-foreground">About 3,000 texts a day, of which 1,000 to T-Mobile. Only one number can text US phones. The CRM uses your default one.</p></div><Price once={FEES.business.sole + FEES.review} monthly={`${dollars(FEES.monthly.SOLE_PROPRIETOR)} a month`} /></div>
      ) : <CardsField name="volume" label="Texts a day" choices={[
        { value: 'low', label: 'Low volume', note: 'About 6,000 a day, of which 2,000 to T-Mobile. Right for nearly every small business. As many numbers as you want.', aside: <Price once={FEES.business.low + FEES.review} monthly={`from ${dollars(FEES.monthly.LOW_VOLUME)} a month`} /> },
        { value: 'high', label: 'High volume', note: 'Between 2,000 and 200,000 a day to T-Mobile. Carriers look at your business first and decide how many. As many numbers as you want.', aside: <Price once={FEES.business.high + FEES.review} monthly={`${dollars(FEES.monthly.other)} a month`} /> },
      ]} />}
      <p className="text-[13px] text-pretty text-muted-foreground">Prices from <a href={FEES.url} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">Twilio's price list</a>, checked on {checkedOn}. A text itself costs about 1 cent.</p>
    </>
  )
}

const WHAT = [{ value: 'both', label: 'Both', note: 'Offers and everyday texts. People get a box for each' }, { value: 'info', label: 'Reminders, answers and updates', note: 'No offers' }, { value: 'offers', label: 'Offers and promotions', note: 'Only to people who ticked the box for them' }]
/** Asks before the way changes. What was filled in is kept on both sides. */
export function useSwitch() {
  const { set, flush } = useWizard(), confirm = useConfirm()
  return async (setup: RegistrationForm['setup']) => {
    if (setup === 'manual' && !await confirm({ title: 'Switch to manual setup?', description: 'You use a form of your own and write every text yourself: what you send, two samples and how people agree. That takes longer, and more gets turned down. What you filled in here is kept, and you can switch back.', action: 'Switch' })) return
    set({ setup }); await flush()
  }
}
const Quiet = ({ onClick, children }: { onClick: () => void; children: React.ReactNode }) => <button type="button" onClick={onClick} className="w-fit rounded text-[13px] text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">{children}</button>

/** Goes into the sentence next to the box, so it is saved with the chat. */
function InTheSentence({ name, label, value, help }: { name: 'topics' | 'offers'; label: string; value: string; help: string }) {
  const qc = useQueryClient(), id = useId(), [text, setText] = useState<string | null>(null)
  const save = async () => {
    if (text === null || text.trim() === value) return setText(null)
    try { await api.patch('/widget', { [name]: text.trim() }); await Promise.all([qc.invalidateQueries({ queryKey: ['registration'] }), qc.invalidateQueries({ queryKey: ['settings', 'widget'] })]) } catch (err) { showError(err) }
    setText(null)
  }
  return <Wrap name="service" problem="" id={id} label={label} optional help={help}><Textarea id={id} rows={2} className="min-h-0" maxLength={200} value={text ?? value} onChange={e => setText(e.target.value.replace(/\n/g, ' '))} onBlur={() => void save()} /></Wrap>
}
/** The page behind the chat, connected right here, so nobody has to find the way back. */
function PutOnline() {
  const chat = lookUp('website_chat')!, qc = useQueryClient(), { data: cloud } = useCloud(), [open, setOpen] = useState(false), up = !!cloud?.connected && !cloud.problem
  useEffect(() => { if (up) { setOpen(false); void qc.invalidateQueries({ queryKey: ['registration'] }); void qc.invalidateQueries({ queryKey: ['settings', 'widget'] }) } }, [up, cloud?.starting, qc])
  if (cloud?.starting) return <Note><p className="flex gap-2.5"><Spinner className="mt-0.5 shrink-0" />{NEEDS.cloud.soon} You can go on meanwhile.</p></Note>
  return (
    <>
      <Note tone="warn"><p>{cloud?.problem ?? `${chat.title}. ${chat.costs}, ${chat.takes!.toLowerCase()}.`}</p><Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>{cloud?.problem ? 'See what to do' : 'Connect Cloudflare'}</Button></Note>
      {/* It has a form of its own, and sending that one must not move this step on. */}
      <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[88svh] overflow-y-auto sm:max-w-xl" onSubmit={e => e.stopPropagation()}><DialogHeader><DialogTitle>Connect Cloudflare</DialogTitle><DialogDescription>It puts your chat, your privacy policy and your terms on the internet, for free.</DialogDescription></DialogHeader><CloudSettings /></DialogContent></Dialog>
    </>
  )
}
/** The chat form of the CRM, where all the wording is right already. */
function ChatTexts() {
  const { view, form, set } = useWizard(), draft = useDraft(), sole = pathOf(form) === 'sole', [writing, setWriting] = useState(false), switchTo = useSwitch(), qc = useQueryClient()
  const { data: account } = useAccount(), email = form.email || form.personEmail
  const turnOn = useMutation({ mutationFn: async () => {
    // The privacy policy says how people reach you. That was typed a few steps before, so nobody is asked for it once more.
    if (account && !account.ownerEmail && !account.ownerPhone && email) await api.patch('/account', { ownerEmail: email })
    return api.patch<WidgetView>('/widget', { on: true })
  }, onSuccess: next => { qc.setQueryData(['settings', 'widget'], next); return qc.invalidateQueries({ queryKey: ['registration'] }) }, onError: showError })
  const { data: widget } = useQuery({ queryKey: ['settings', 'widget'], queryFn: () => api.get<WidgetView>('/widget') })
  const write = () => { setWriting(true); draft('service').then(d => { if (d.service) set({ service: d.service }) }, showError).finally(() => setWriting(false)) }
  return (
    <>
      <Heading title="How people agree">People tick a box in the chat form on your website before you text them. The CRM writes everything carriers want to read.</Heading>
      <Box n={1} title="What you send">
        <CardsField name="about" label="What will you text about?" choices={WHAT} />
        {form.about === 'info' && !sole && <PickField name="infoType" label="What kind of texts?" choices={INFO_TYPES} />}
        <Wrap name="service" id="service" label="What do you do, in a few words?" help={'Fits into "people who asked for …", like kitchen remodeling.'} extra={<Button type="button" variant="ghost" size="xs" className="text-brand hover:text-brand" disabled={writing} onClick={write}>{writing ? <Spinner /> : <Sparkles />}Write it for me</Button>}><ServiceInput /></Wrap>
        {widget && form.about !== 'offers' && <InTheSentence name="topics" label="Your everyday texts are about" value={widget.settings.topics} help={'Stands next to the first box. Your customer says it, so it says "my".'} />}
        {widget && form.about !== 'info' && <InTheSentence name="offers" label="Your offers are" value={widget.settings.offers} help="Stands next to the second box." />}
        <WebsiteField own={widget?.links?.join ?? null} />
        <TickField name="ageGated" label="I send age-restricted content" />
        <TickField name="lending" label="I offer loans or financing" />
      </Box>
      <Box n={2} title="Put the chat on your website">
        {!view.chat.online ? <PutOnline />
          : !view.chat.on ? <Note tone="warn"><p>The website chat is turned off.</p><Button type="button" size="sm" variant="outline" disabled={turnOn.isPending} onClick={() => turnOn.mutate()}>{turnOn.isPending && <Spinner />}Turn it on</Button></Note>
            : widget && form.website && form.website === widget.links?.join ? <p className="text-pretty">Nothing to do. The form is on <a href={form.website} target="_blank" rel="noreferrer" className="text-brand underline-offset-4 hover:underline">your own page</a> already. Send people the link, or put it in your profiles.</p>
            : widget && <><Install view={widget} quiet /><Link to="/settings/widget" className="w-fit text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground">Change how it looks</Link></>}
      </Box>
      <Box n={3} title="The only form for texts"><TickField name="onlyForm" label="This chat form is the only place on that page that asks for a phone number to text." help="Reviewers look at every form on the page. A second one with other words gets you turned down." /></Box>
      <Quiet onClick={() => void switchTo('manual')}>Switch to manual setup</Quiet>
    </>
  )
}
function ServiceInput() { const { form, set, touch, shown } = useWizard(); return <Input id="service" maxLength={80} aria-invalid={!!shown.service} value={form.service} onChange={e => set({ service: e.target.value })} onBlur={() => touch('service')} /> }
/** `own`: the page of the CRM with the same form, for people without a website. Null while it is not online. */
function WebsiteField({ own }: { own?: string | null }) {
  const { form, set, touch, shown } = useWizard(), id = useId()
  const without = own && form.website === own ? <Note tone="warn">Your own page stands in for a website. Reviewers like to see a real one with what you do and how to reach you, and they can turn down a page that is only a form. The review costs {dollars(FEES.review)} either way.</Note>
    : own === undefined || form.website ? null : own ? <Quiet onClick={() => { set({ website: own }) }}>I have no website</Quiet> : <p className="text-[13px] text-pretty text-muted-foreground">No website? Connect Cloudflare in the next box first. The page it puts online can stand in for one.</p>
  return <div className="space-y-2"><Wrap name="website" id={id} label="Your website" help="It has to be online and show your name, how to reach you and what you do."><Input id={id} type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://" aria-invalid={!!shown.website} value={form.website} onChange={e => set({ website: e.target.value.trim() })} onBlur={() => { set({ website: asLink(form.website) }); touch('website') }} /></Wrap>{without}{form.website !== own && <ScanLine url={form.website || undefined} />}</div>
}
function Box({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return <section className="rounded-lg border"><h3 className="flex items-center gap-2.5 border-b px-4 py-3 font-medium"><span aria-hidden className="grid size-5 place-items-center rounded-full bg-muted text-xs tabular-nums">{n}</span>{title}</h3><div className="flex flex-col gap-5 p-4">{children}</div></section>
}

const EXAMPLE = {
  description: 'Harbor Kitchens LLC, doing business as Harbor, texts people who asked for a quote on harborkitchens.example and ticked the box for texts. We confirm and remind them of visits, answer their questions and, only to people who ticked the separate marketing box, send about two offers a month.',
  samples: ['Harbor: Hi [First name], 10% off countertops until [date]. Details: https://harborkitchens.example/offers. Reply STOP to opt out.', 'Harbor: Hi [First name], we visit you on [date] at [time]. Reply C to confirm. Reply STOP to opt out.'],
  flow: 'People enter their phone number in the form at https://harborkitchens.example/quote. Below it are two empty boxes, one for reminders and answers and one for offers. Both are optional, and the form can be sent without them. Next to each box stand our name, what we text about, how often, that message and data rates may apply, and HELP and STOP. Privacy policy: https://harborkitchens.example/privacy Terms: https://harborkitchens.example/terms',
  confirmation: 'Harbor: You are signed up for texts about your project and offers. Message frequency varies. Message and data rates may apply. Reply HELP for help, STOP to opt out.',
}
function ManualDetails() {
  const { view, form, set, shown } = useWizard(), draft = useDraft(), switchTo = useSwitch(), sole = pathOf(form) === 'sole', [writing, setWriting] = useState(false)
  const sample = (i: number, text: string) => set({ samples: form.samples.map((s, n) => (n === i ? text : s)) })
  const writeBoth = () => { setWriting(true); draft('samples').then(d => { if (d.samples?.length) set({ samples: d.samples.length > 1 ? d.samples : [...d.samples, ''] }) }, showError).finally(() => setWriting(false)) }
  return (
    <>
      <Heading title="Campaign details">What you text and to whom. Real people read this, so be exact.</Heading>
      <Note><p>The chat form of the CRM writes all of this for you and gets fewer questions. <Quiet onClick={() => void switchTo('chat')}>Use the chat form instead</Quiet></p></Note>
      {!sole && <PickField name="usecase" label="Campaign type" help={view.sent.campaign ? `Another type needs a new campaign, and Twilio charges ${dollars(FEES.review)} for its review again.` : 'Pick what you really send. It can\'t be changed later.'} choices={USE_CASES.filter(u => u.value !== (form.volume === 'low' ? 'MIXED' : 'LOW_VOLUME'))} value={kindOf(form)} />}
      <WebsiteField />
      <LongField name="description" label="Description" limits={LIMITS.description} help="Who texts, who gets the texts, why, and how they agreed. Use your registered name." example={EXAMPLE.description} value={form.description} onChange={description => set({ description })} draft={async () => (await draft('description')).description} />
      <div data-field="samples" className="space-y-4">
        <div className="flex items-center gap-2"><p className="font-medium">Sample texts</p><Button type="button" variant="ghost" size="xs" className="ml-auto text-brand hover:text-brand" disabled={writing} onClick={writeBoth}>{writing ? <Spinner /> : <Sparkles />}{form.samples.some(s => s.trim()) ? 'Write new ones' : 'Write them for me'}</Button></div>
        {form.samples.map((s, i) => (
          <div key={i} className="relative"><LongField name="samples" problem={shown.samples ? lengthProblem(s, LIMITS.sample) ?? '' : ''} label={`Sample ${i + 1}`} rows={2} limits={LIMITS.sample} help={i === 0 ? 'Real texts you\'d send, with your name and STOP. Use [First name] for parts that change.' : undefined} example={EXAMPLE.samples[i % 2]} value={s} onChange={text => sample(i, text)} />
            {form.samples.length > 2 && i > 1 && <Button type="button" variant="ghost" size="xs" className="mt-1 text-muted-foreground" onClick={() => set({ samples: form.samples.filter((_, n) => n !== i) })}><X />Take it out</Button>}</div>
        ))}
        {form.samples.length < 5 && <Button type="button" variant="ghost" size="sm" className="-ml-2.5" onClick={() => set({ samples: [...form.samples, ''] })}><Plus />Add another sample</Button>}
      </div>
      <Included />
    </>
  )
}
const INCLUDED = [['links', 'Links', 'One sample has to show a link.'], ['phones', 'Phone numbers', 'One sample has to show a phone number.'], ['ageGated', 'Age-restricted content', 'Your form has to ask for the date of birth.'], ['lending', 'Loans or financing', 'The description has to say "Direct lending".']] as const
function Included() {
  const { form, set, touch, shown } = useWizard(), id = useId(), on = INCLUDED.filter(([key]) => form[key])
  return (
    <Wrap name="lending" id={id} label="Texts will include" optional help={on.length ? on.map(([, , needs]) => needs).join(' ') : 'Only what is really true.'}>
      <MultiSelect id={id} aria-invalid={!!shown.lending} placeholder="None of these" options={INCLUDED.map(([value, label, hint]) => ({ value, label, hint }))} value={on.map(([key]) => key)}
        onChange={v => { const [key] = INCLUDED.find(([k]) => v.includes(k) !== form[k])!; touch(key); set({ [key]: !form[key] }) }} />
    </Wrap>
  )
}
export const Texts = () => (useWizard().form.setup === 'chat' ? <ChatTexts /> : <ManualDetails />)

/** Ticked by what the CRM found, or by the owner where only he can know. */
function Checklist() {
  const { view, form, set, touch, shown } = useWizard(), id = useId()
  return (
    <div data-field="ticks" className="space-y-2">
      <p className="font-medium">Checklist</p>
      <p className="text-[13px] text-pretty text-muted-foreground">The CRM checks most of this by itself when you check your application. The rest is up to you.</p>
      <ul className="divide-y rounded-lg border">{view.checklist.map(c => {
        const on = form.ticks.includes(c.key)
        return (
          <li key={c.key} className="flex items-start gap-3 px-3.5 py-2.5">
            {c.confirm ? <Checkbox id={`${id}${c.key}`} className="mt-0.5" checked={on} aria-invalid={!!shown.ticks && !on} onCheckedChange={v => { touch('ticks'); set({ ticks: v === true ? [...form.ticks, c.key] : form.ticks.filter(t => t !== c.key) }) }} />
              : <span className="mt-0.5 grid size-4 shrink-0 place-items-center" title={{ yes: 'Found', no: 'Not right yet', unknown: c.why ? 'Look yourself' : 'Not checked yet' }[c.state]}>{c.state === 'yes' ? <Check className="size-4 text-success" /> : c.state === 'no' ? <X className="size-4 text-destructive" /> : c.why ? <TriangleAlert className="size-4 text-warning" /> : <Minus className="size-4 text-muted-foreground/60" />}<span className="sr-only">{{ yes: 'Found: ', no: 'Not right yet: ', unknown: c.why ? 'Look yourself: ' : 'Not checked yet: ' }[c.state]}</span></span>}
            <div className="min-w-0"><label htmlFor={c.confirm ? `${id}${c.key}` : undefined} className={c.confirm ? 'cursor-pointer' : undefined}>{c.text}</label>{c.why && <p className="text-[13px] text-pretty text-muted-foreground">{c.why}</p>}</div>
          </li>
        )
      })}</ul>
      {shown.ticks && <p role="alert" className="text-[13px] text-destructive">{shown.ticks}</p>}
    </div>
  )
}
function ChatWording() {
  const { view: { texts: t, chat }, go } = useWizard()
  return (
    <>
      <Heading title="Wording and checklist">This is what gets sent, word for word. It is written from what you filled in.</Heading>
      {!t.flow && <Note tone="warn"><p>{chat.online ? 'Turn the website chat on' : 'Put the chat online'} first, so there is a form to point to.</p><Button type="button" size="sm" variant="outline" onClick={() => go('texts')}>Take me there</Button></Note>}
      <div className="space-y-2">
        <div className="flex items-center justify-between"><p className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Lock className="size-3.5" />Locked</p><Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="xs" className="text-muted-foreground"><CircleHelp />Why is this locked?</Button></PopoverTrigger><PopoverContent align="end" className="w-80 text-[13px] text-pretty">What reviewers read has to match what is live on your website. These words fit the chat form exactly. To change what they say, change what you do or what you text about in the step before.</PopoverContent></Popover></div>
        <Facts rows={[['Description', t.description], ...t.samples.map((s, i): [string, string] => [`Sample ${i + 1}`, s]), ['How people agree', t.flow], ['Confirmation text', t.confirmation]]} />
        <p className="text-[13px] text-pretty text-muted-foreground">Once you are approved, the confirmation text goes out by itself to everyone who ticks a box.</p>
      </div>
      <Checklist />
    </>
  )
}
function ManualWording() {
  const { form, set } = useWizard(), draft = useDraft()
  return (
    <>
      <Heading title="How people agree">Reviewers want to see with their own eyes how somebody says yes to your texts.</Heading>
      <SeveralField name="ways" label="How do people agree?" help="Choose every way you use. One that is missing gets you turned down." choices={WAYS} />
      <TextField name="formUrl" label="Link to the form or a picture of it" placeholder="https://" help="Anyone has to be able to open it. If it's on paper or behind a login, link a clear picture." />
      <LongField name="flow" label="Describe it" limits={LIMITS.flow} rows={6} help={form.ways.includes('spoken') ? 'Write the exact words you say, what they answer and what happens next.' : 'Where they see it, what it says, what they do, what happens next.'} example={EXAMPLE.flow} value={form.flow} onChange={flow => set({ flow })} draft={async () => (await draft('flow')).flow} />
      <LongField name="confirmation" label="Confirmation text" limits={LIMITS.confirmation} rows={3} help="The first text people get. It can't be changed after you send it." example={EXAMPLE.confirmation} value={form.confirmation} onChange={confirmation => set({ confirmation })} draft={async () => (await draft('confirmation')).confirmation} />
      <TextField name="privacyUrl" label="Privacy policy link" placeholder="https://" />
      <TextField name="termsUrl" label="Terms link" placeholder="https://" />
      {form.ways.includes('keyword') && <TextField name="keyword" label="Word people text to join" max={255} help="Like START. Separate several with commas." />}
      <Checklist />
    </>
  )
}
export const Wording = () => (useWizard().form.setup === 'chat' ? <ChatWording /> : <ManualWording />)
