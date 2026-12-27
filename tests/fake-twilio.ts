import http from 'node:http'
import type { AddressInfo } from 'node:net'

type Json = Record<string, any>
type Request = { method: string; path: string; query: URLSearchParams; form: URLSearchParams; user: string; raw: string }
export const SID = `AC${'a'.repeat(32)}`
export const TOKEN = 'b'.repeat(32)
const API = `/api/2010-04-01/Accounts/${SID}`

/** Twilio's rule sets: the main profile, a registration with a tax ID, a small profile, and a registration without a tax ID. */
const POLICIES = [{ sid: `RN${'1'.repeat(32)}`, friendly_name: 'Primary Customer Profile of type Business' }, { sid: 'RNb0d4771c2c98518d916a3d4cd70a8f8b', friendly_name: 'A2P Messaging Profile' }, { sid: 'RN806dd6cd175f314e1f96a9727ee271f4', friendly_name: 'Starter Customer Profile of type Individual' }, { sid: 'RN670d5d2e282a6130ae063b234b6019c8', friendly_name: 'Sole Proprietor A2P' }]
const CAMPAIGN = 'QE2c6890da8086d771620e9b13fadeba0b'
let n = 0

/** A small stand-in for Twilio that runs on this computer. It never contacts anything. */
export async function startFakeTwilio(port = 0) {
  const id = (prefix: string) => `${prefix}${String(++n).padStart(32, '0')}`
  const twilio = {
    url: '', requests: [] as Request[],
    account: { sid: SID, friendly_name: 'Robin Studio', status: 'active', type: 'Full', auth_token: TOKEN } as Json,
    keys: new Map<string, string>(), numbers: [] as Json[], services: new Map<string, Json>(), apps: new Map<string, Json>(),
    messages: [] as Json[], media: {} as Record<string, { mime: string; data: string }[]>, calls: [] as Json[], recordings: [] as Json[], transcripts: {} as Record<string, string>,
    /** What every recording sounds like, for a copy to look at. */ sound: undefined as Buffer | undefined,
    /** Writing calls down. `terms`: the account said yes to them. `said`: by recording, who spoke on which track. `ends`: how the next one ends. */
    writer: { terms: true, services: [] as Json[], made: [] as Json[], said: {} as Record<string, [track: number, at: number, text: string][]>, ends: 'completed' },
    queues: [] as Json[], redirect: undefined as ((sid: string, to: Record<string, string>) => void) | undefined,
    balance: '20.50', /** How the next text or call that is asked for ends. */ ends: 'delivered', placed: [] as Json[],
    /** `record`: the campaign as it was sent. */
    messaging: [] as { sid: string; numbers: string[]; campaign: string | null; errors?: Json[]; name?: string; form?: Json; record?: Json }[], tollFree: [] as Json[],
    /** Every US and Canadian number counts as registered, for tests that are about something else. */
    registered: false,
    /** Business profiles, containers and their parts, and businesses that were registered. */
    profiles: [] as Json[], products: [] as Json[], parts: new Map<string, Json>(), documents: new Map<string, Json>(), addresses: new Map<string, Json>(), brands: [] as Json[],
    /** What was paid for registering, in cents. */ charged: [] as { what: 'business' | 'campaign'; cents: number }[],
    /** Whether a campaign that was turned down may be changed from outside. */ canEdit: false, /** How practice businesses start out. */ practice: 'APPROVED', useCases: ['LOW_VOLUME', 'MIXED', 'MARKETING', 'CUSTOMER_CARE', 'ACCOUNT_NOTIFICATION', 'SOLE_PROPRIETOR'],
    /** What Twilio turns down when it is handed in, and why. */ rejects: null as { match: RegExp; errors: Json[] } | null,
    /** The main profile, the way the owner makes it on Twilio's site. */
    addProfile(status = 'twilio-approved', details: Json = {}) {
      const it = id('IT'), rep = id('IT'), ad = id('AD'), rd = id('RD')
      twilio.parts.set(it, { type: 'customer_profile_business_information', attributes: { business_name: 'Northwind Studio LLC', business_type: 'Limited Liability Corporation', business_industry: 'CONSTRUCTION', business_registration_identifier: 'EIN', business_registration_number: '98-7654321', business_identity: 'direct_customer', website_url: 'https://northwind.example', business_regions_of_operation: 'USA_AND_CANADA', ...details } })
      twilio.parts.set(rep, { type: 'authorized_representative_1', attributes: { first_name: 'Robin', last_name: 'Park', email: 'robin@northwind.example', phone_number: '+14155550199', job_position: 'CEO', business_title: 'Owner' } })
      twilio.addresses.set(ad, { street: '12 Main St', street_secondary: 'Suite 4', city: 'Austin', region: 'TX', postal_code: '78701', iso_country: 'US' })
      twilio.documents.set(rd, { type: 'customer_profile_address', attributes: { address_sids: ad } })
      const row = { sid: id('BU'), policy_sid: POLICIES[0].sid, friendly_name: 'Northwind', status, errors: null as Json[] | null, objects: [it, rep, rd] }
      twilio.profiles.push(row)
      return row
    },
    /** Reviewers decide about the business or the campaign that was sent last. */
    decideBrand(status: string, errors: Json[] = [], identity = status === 'APPROVED' ? 'VERIFIED' : 'UNVERIFIED') { Object.assign(twilio.brands.filter(b => !b.mock).at(-1)!, { status, errors, identity_status: identity, tcr_id: 'BXXXXXX', brand_score: status === 'APPROVED' ? 42 : null }) },
    decideCampaign(status: string, codes: number[] = []) { const m = twilio.messaging.filter(x => x.record && !x.record.mock).at(-1)!; m.campaign = status; m.errors = codes.map(error_code => ({ error_code, fields: ['USE_CASE_DESCRIPTION'], url: `https://www.twilio.com/docs/api/errors/${error_code}`, description: `Twilio's own words for ${error_code}.` })) },
    /** What a month costs, by country and kind of number. */
    prices: { US: { local: '1.15', 'toll free': '2.15' }, CA: { local: '1.15' }, GB: { mobile: '1.30' } } as Record<string, Record<string, string>>,
    /** Places with numbers left, and numbers that somebody else got first. */
    places: ['San Francisco, CA', 'Austin, TX', 'Dallas, TX', 'New York, NY', 'Albany, NY'], taken: new Set<string>(),
    /** "fail" answers 500, "lose" does the work but drops the line, "drop" drops the line without doing it, a number answers that error code. */
    trouble: [] as { match: RegExp; how: 'fail' | 'lose' | 'drop' | number; times: number }[],
    break(match: RegExp, how: 'fail' | 'lose' | 'drop' | number, times = 1) { twilio.trouble.push({ match, how, times }) },
    addNumber(phone: string, extra: Json = {}) {
      const row = { sid: id('PN'), phone_number: phone, voice_url: 'https://demo.twilio.com/welcome/voice/', voice_method: 'POST', voice_fallback_url: '', voice_fallback_method: 'POST', sms_url: 'https://demo.twilio.com/welcome/sms/reply/', voice_application_sid: '', sms_application_sid: '', trunk_sid: null, type: 'local', capabilities: { voice: true, sms: true, mms: true }, ...extra }
      twilio.numbers.push(row)
      return row
    },
    text(from: string, to: string, body: string, extra: Json = {}) {
      const row = { sid: id('SM'), from, to, body, direction: 'inbound', status: 'received', num_media: '0', date_created: new Date().toUTCString(), date_sent: null, error_code: null, error_message: null, ...extra }
      twilio.messages.unshift(row)
      return row
    },
    /** A finished call. `answered` is the length in seconds, or how the second half ended. */
    call(from: string, to: string, answered: number | string, extra: Json = {}) {
      const at = new Date(Date.now() - 60_000).toUTCString()
      const parent = { sid: id('CA'), parent_call_sid: null, from, to, status: 'completed', duration: '40', start_time: at, end_time: at, date_created: at, date_updated: at, ...extra }
      twilio.calls.unshift(parent)
      twilio.calls.unshift({ ...parent, sid: id('CA'), parent_call_sid: parent.sid, from: extra.line ?? twilio.numbers[0]?.phone_number, to: extra.dialed ?? (from.startsWith('client:') ? to : 'client:somebody'), status: typeof answered === 'number' ? 'completed' : answered, duration: String(typeof answered === 'number' ? answered : 0) })
      return parent
    },
    record(call: Json, source: 'RecordVerb' | 'DialVerb', duration: number, transcript?: string) {
      const row = { sid: id('RE'), call_sid: call.sid, source, status: 'completed', duration: String(duration), date_created: new Date().toUTCString(), start_time: new Date().toUTCString() }
      twilio.recordings.unshift(row)
      if (transcript) twilio.transcripts[row.sid] = transcript
      return row
    },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }),
  }

  const handle = (r: Request): { status?: number; json?: Json; body?: Buffer; type?: string } | null => {
    const { method, path, query, form } = r
    const body = Object.fromEntries(form)
    const page = (rows: Json[], field: string) => {
      const size = Number(query.get('PageSize') ?? 50), at = Number(query.get('Page') ?? 0)
      const next = new URLSearchParams(query); next.set('Page', String(at + 1))
      return { json: { [field]: rows.slice(at * size, (at + 1) * size), next_page_uri: rows.length > (at + 1) * size ? `${path.replace('/api', '')}?${next}` : null } }
    }
    let m: RegExpExecArray | null
    const missing = { status: 404, json: { code: 20404, message: 'The requested resource was not found' } }, no = (code: number, message: string) => ({ status: 400, json: { code, message } })
    /** Answers like the real one when a field is missing or has a name Twilio does not know. */
    const fields = (need: string[], may: string[] = []) => { const left = need.find(k => !form.get(k)), odd = [...form.keys()].find(k => !need.includes(k) && !may.includes(k)); return left ? no(20001, `Missing required parameter ${left}`) : odd ? no(20001, `Unknown parameter ${odd}`) : null }
    const rows = (list: Json[], key: string) => {
      const size = Number(query.get('PageSize') ?? 50), at = Number(query.get('Page') ?? 0), next = new URLSearchParams(query), [, host, rest] = /^\/([\w-]+)(\/.*)$/.exec(path)!
      next.set('Page', String(at + 1))
      return { json: { [key]: list.slice(at * size, (at + 1) * size), meta: { key, next_page_url: list.length > (at + 1) * size ? `https://${host}.twilio.com${rest}?${next}` : null } } }
    }
    const at = (re: RegExp) => { m = re.exec(path); return !!m }

    // Its pages say 1,000, but the real one refused more than 100 on 25 December. The oldest part of it, with .json at the end, takes 1,000.
    if (Number(query.get('PageSize')) > 100 && !path.endsWith('.json')) return no(20001, 'Must be less than or equal to 100')
    if (path === `${API}.json`) return { json: twilio.account }
    if (path === '/iam/v1/Keys' && method === 'POST') { const sid = id('SK'); twilio.keys.set(sid, `secret-${sid}`); return { json: { sid, secret: `secret-${sid}` } } }

    if (path === `${API}/IncomingPhoneNumbers.json`) {
      if (method === 'GET') return { json: { incoming_phone_numbers: twilio.numbers.filter(x => !query.get('PhoneNumber') || x.phone_number === query.get('PhoneNumber')) } }
      return twilio.taken.has(body.PhoneNumber) || twilio.numbers.some(x => x.phone_number === body.PhoneNumber) ? { status: 400, json: { code: 21422, message: 'not available' } } : { status: 201, json: twilio.addNumber(body.PhoneNumber) }
    }
    if (at(/IncomingPhoneNumbers\/(PN\w+)\.json$/)) {
      const row = twilio.numbers.find(x => x.sid === m![1])
      if (!row) return { status: 404, json: { code: 20404, message: 'not found' } }
      if (method === 'DELETE') { twilio.numbers.splice(twilio.numbers.indexOf(row), 1); return { status: 204 } }
      const names: Record<string, string> = { VoiceUrl: 'voice_url', VoiceMethod: 'voice_method', VoiceFallbackUrl: 'voice_fallback_url', VoiceFallbackMethod: 'voice_fallback_method', SmsUrl: 'sms_url', VoiceApplicationSid: 'voice_application_sid', TrunkSid: 'trunk_sid' }
      if (method === 'POST') for (const [k, v] of Object.entries(body)) row[names[k]] = v
      return { json: { ...row, date_updated: new Date().toUTCString() } }
    }
    if (path === `${API}/AvailablePhoneNumbers.json`) return { json: { countries: [['US', 'United States', 'local', 'toll_free'], ['CA', 'Canada', 'local'], ['GB', 'United Kingdom', 'mobile'], ['ZZ', 'Papers only']].map(([country_code, country, ...kinds]) => ({ country_code, country, beta: false, subresource_uris: Object.fromEntries(kinds.map(k => [k, `/${k}.json`])) })) } }
    if (at(/AvailablePhoneNumbers\/([A-Z]{2})\/(Local|Mobile|National|TollFree)\.json$/)) {
      const area = query.get('AreaCode'), contains = query.get('Contains'), city = query.get('InLocality'), region = query.get('InRegion'), free = m![2] === 'TollFree', code = area ?? (free ? '833' : '415')
      const places = twilio.places.map(p => p.split(', ')).filter(([c, r]) => (!city || c.toLowerCase() === city.toLowerCase()) && (!region || r === region))
      const ends = contains && /^\d{4}$/.test(contains) ? [contains] : ['0142', '0177', '0188']
      return { json: { available_phone_numbers: area === '999' || !places.length || contains === '0000' ? [] : ends.map((x, i) => ({ phone_number: m![1] === 'GB' ? `+4477009${x}0` : `+1${code}555${x}`, locality: free ? null : places[i % places.length][0], region: free ? null : places[i % places.length][1], iso_country: m![1], address_requirements: 'none', capabilities: { voice: true, SMS: true, MMS: true } })) } }
    }
    if (at(/^\/pricing\/v1\/PhoneNumbers\/Countries\/([A-Z]{2})$/)) return { json: { country: m![1], iso_country: m![1], price_unit: 'USD', phone_number_prices: Object.entries(twilio.prices[m![1]] ?? {}).map(([number_type, price]) => ({ number_type, base_price: price, current_price: price })) } }

    if (path === `${API}/Applications.json`) { const sid = id('AP'); twilio.apps.set(sid, body); return { json: { sid } } }
    if (method === 'GET' && at(/Applications\/(AP\w+)\.json$/)) { const app = twilio.apps.get(m![1]); return app ? { json: { sid: m![1], voice_url: app.VoiceUrl } } : { status: 404, json: { code: 20404 } } }
    if (at(/Applications\/(AP\w+)\.json$/)) return twilio.apps.delete(m![1]) ? { status: 204 } : { status: 404, json: { code: 20404 } }

    if (path === '/serverless/v1/Services') { const sid = id('ZS'); twilio.services.set(sid, { name: body.UniqueName, files: [], variables: [], deployed: false }); return { json: { sid } } }
    if (at(/^\/serverless(?:-upload)?\/v1\/Services\/(ZS\w+)(.*)$/)) {
      const service = twilio.services.get(m![1]), rest = m![2]
      if (!service) return { status: 404, json: { code: 20404 } }
      if (!rest && method === 'GET') return { json: { sid: m![1], unique_name: service.name } }
      if (!rest && method === 'DELETE') { twilio.services.delete(m![1]); return { status: 204 } }
      if (rest === '/Functions' && method === 'GET') return { json: { functions: service.functions ?? [] } }
      if (rest.endsWith('/Versions')) { service.files.push(r.raw); return { json: { sid: id('ZN') } } }
      if (/^\/(Functions|Assets)$/.test(rest)) { const sid = id('ZH'); if (rest === '/Functions') (service.functions ??= []).push({ sid, friendly_name: body.FriendlyName }); return { json: { sid } } }
      if (rest === '/Builds') return { json: { sid: id('ZB'), status: 'building' } }
      if (rest.endsWith('/Status')) return { json: { status: 'completed' } }
      if (rest === '/Environments') return { json: { sid: id('ZE'), domain_name: `${service.name}-1234.twil.io` } }
      if (rest.endsWith('/Deployments')) { service.deployed = true; return { json: { sid: id('ZD') } } }
      if (method === 'POST' && rest.includes('/Variables') && Buffer.byteLength(JSON.stringify(Object.fromEntries([...service.variables.filter((v: Json) => !rest.endsWith(v.sid)).map((v: Json) => [v.key, v.value]), [body.Key ?? '', body.Value]]))) > 3_072) return no(20001, 'No room for that')
      if (rest.endsWith('/Variables')) { if (method === 'GET') return { json: { variables: service.variables } }; service.variables.push({ sid: id('ZV'), key: body.Key, value: body.Value }); return { json: {} } }
      const variable = service.variables.find((v: Json) => rest.endsWith(v.sid))
      if (variable && method === 'DELETE') { service.variables.splice(service.variables.indexOf(variable), 1); return { status: 204 } }
      if (variable) { variable.value = body.Value; return { json: {} } }
    }

    if (path === `${API}/Messages.json`) {
      if (method === 'GET') return page(twilio.messages.filter(x => (!query.get('To') || x.to === query.get('To')) && (!query.get('From') || x.from === query.get('From'))), 'messages')
      return { status: 201, json: twilio.text(body.From, body.To, body.Body ?? '', { direction: 'outbound-api', status: 'queued', media: form.getAll('MediaUrl') }) }
    }
    // The real one takes a few looks until it is done.
    const later = (row: Json) => { row.looks = (row.looks ?? 0) + 1; if (row.looks > 1) Object.assign(row, twilio.ends.startsWith('error ') ? { status: 'undelivered', error_code: Number(twilio.ends.slice(6)) } : { status: twilio.ends }); return { json: row } }
    if (method === 'GET' && at(/Messages\/(SM\w+)\.json$/)) { const row = twilio.messages.find(x => x.sid === m![1]); return row ? later(row) : { status: 404, json: { code: 20404 } } }
    if (path === `${API}/Balance.json`) return { json: { account_sid: SID, balance: twilio.balance, currency: 'USD' } }
    if (path === `${API}/Calls.json` && method === 'POST') { if (!body.Twiml && !body.Url) return { status: 400, json: { code: 21205, message: 'Url parameter is required' } }; if (body.To.startsWith('+1') && !twilio.profiles.some(p => p.status === 'twilio-approved')) return { status: 400, json: { code: 21216, message: 'API: Call blocked by Twilio' } }; const row = { sid: id('CA'), status: 'queued', from: body.From, to: body.To, twiml: body.Twiml }; twilio.placed.push(row); return { status: 201, json: row } }
    // A call that goes on is told to do something else. `tests/fake-calls.ts` plays it.
    if (method === 'POST' && at(/Calls\/(CA\w+)\.json$/)) { const row = twilio.calls.find(x => x.sid === m![1]); return !row ? missing : row.status !== 'in-progress' ? no(21220, 'Call is not in-progress. Cannot redirect.') : (twilio.redirect?.(row.sid, body), { json: row }) }
    if (method === 'GET' && at(/Calls\/(CA\w+)\.json$/) && twilio.calls.some(x => x.sid === m![1])) return { json: twilio.calls.find(x => x.sid === m![1])! }
    if (path === `${API}/Queues.json`) return { json: { queues: twilio.queues } }
    if (method === 'DELETE' && at(/Queues\/(QU\w+)\.json$/)) { const row = twilio.queues.find(q => q.sid === m![1]); if (!row) return missing; if (row.current_size) return no(20001, 'Queue is not empty'); twilio.queues.splice(twilio.queues.indexOf(row), 1); return { status: 204 } }
    if (method === 'GET' && at(/Calls\/(CA\w+)\.json$/)) { const row = twilio.placed.find(x => x.sid === m![1]); return row ? later(row) : { status: 404, json: { code: 20404 } } }
    if (at(/Messages\/(\w+)\/Media\.json$/)) return { json: { media_list: (twilio.media[m![1]] ?? []).map((_, i) => ({ uri: `${path.replace('/api', '').replace('.json', '')}/${i}.json` })) } }
    if (at(/Messages\/(\w+)\/Media\/(\d)$/)) { const f = twilio.media[m![1]][Number(m![2])]; return { body: Buffer.from(f.data), type: f.mime } }

    if (path === `${API}/Calls.json`) return page(twilio.calls.filter(x => !query.get('ParentCallSid') || x.parent_call_sid === query.get('ParentCallSid')), 'calls')
    if (path === `${API}/Recordings.json`) return page(twilio.recordings.filter(x => !query.get('CallSid') || x.call_sid === query.get('CallSid')), 'recordings')
    if (at(/Recordings\/(\w+)\.mp3$/)) return { body: twilio.sound ?? Buffer.from(`audio ${m![1]}`), type: 'audio/mpeg' }
    if (at(/Recordings\/(\w+)\/Transcriptions\.json$/)) return { json: { transcriptions: twilio.transcripts[m![1]] ? [{ status: 'completed', transcription_text: twilio.transcripts[m![1]] }] : [] } }

    // ---- Writing calls down ----
    if (path === '/intelligence/v2/Services' && method === 'POST') {
      const wrong = fields(['UniqueName'], ['FriendlyName', 'LanguageCode', 'AutoTranscribe'])
      if (wrong) return wrong
      if (!twilio.writer.terms) return { status: 403, json: { code: 95250, message: 'AI/ML Features Addendum has not been accepted' } }
      const row = { sid: id('GA'), unique_name: body.UniqueName }
      twilio.writer.services.push(row)
      return { status: 201, json: row }
    }
    if (at(/^\/intelligence\/v2\/Services\/(GA\w+)$/) && method === 'DELETE') { const i = twilio.writer.services.findIndex(x => x.sid === m![1]); if (i < 0) return missing; twilio.writer.services.splice(i, 1); return { status: 204 } }
    if (path === '/intelligence/v2/Transcripts') {
      if (method === 'GET') return rows(twilio.writer.made.filter(t => t.source === query.get('SourceSid')), 'transcripts')
      const wrong = fields(['ServiceSid', 'Channel'])
      if (wrong) return wrong
      if (!twilio.writer.services.some(x => x.sid === body.ServiceSid)) return missing
      const source = JSON.parse(body.Channel).media_properties.source_sid
      if (twilio.writer.made.some(t => t.source === source)) return no(20001, 'A transcript already exists for this recording')
      const row = { sid: id('GT'), source, status: 'queued' }
      twilio.writer.made.push(row)
      return { status: 201, json: row }
    }
    if (at(/^\/intelligence\/v2\/Transcripts\/(GT\w+)(\/Sentences)?$/)) {
      const row = twilio.writer.made.find(t => t.sid === m![1])
      if (!row) return missing
      if (method === 'DELETE') { twilio.writer.made.splice(twilio.writer.made.indexOf(row), 1); return { status: 204 } }
      if (m![2]) return rows((twilio.writer.said[row.source] ?? []).map(([media_channel, start_time, transcript], sentence_index) => ({ media_channel, sentence_index, start_time: String(start_time), transcript })), 'sentences')
      // The real one takes a few looks until it is done.
      row.looks = (row.looks ?? 0) + 1
      row.status = row.looks > 1 ? twilio.writer.ends : 'in-progress'
      return { json: row }
    }
    if (path === '/messaging/v1/Tollfree/Verifications') return { json: { verifications: twilio.tollFree.filter(v => v.tollfree_phone_number_sid === query.get('TollfreePhoneNumberSid')) } }
    // ---- Who the business is ----
    // The real list does not name the rule set of a new business.
    if (path === '/trusthub/v1/Policies') return rows(POLICIES.slice(1), 'results')
    if (at(/^\/trusthub\/v1\/Policies\/(RN\w+)$/)) return POLICIES.some(p => p.sid === m![1]) ? { json: POLICIES.find(p => p.sid === m![1])! } : missing
    if (at(/^\/trusthub\/v1\/(CustomerProfiles|TrustProducts)$/)) {
      const list = m![1] === 'TrustProducts' ? twilio.products : twilio.profiles
      if (method === 'GET') return rows(list.map(({ objects: _, ...p }) => p), 'results')
      const wrong = fields(['FriendlyName', 'Email', 'PolicySid'], ['StatusCallback'])
      if (wrong) return wrong
      const row = { sid: id('BU'), policy_sid: body.PolicySid, friendly_name: body.FriendlyName, email: body.Email, status: 'draft', errors: null, objects: [] }
      list.push(row)
      return { status: 201, json: row }
    }
    if (at(/^\/trusthub\/v1\/(CustomerProfiles|TrustProducts)\/(BU\w+)(?:\/(EntityAssignments|Evaluations))?$/)) {
      const row = (m![1] === 'TrustProducts' ? twilio.products : twilio.profiles).find(p => p.sid === m![2]), what = m![3]
      if (!row) return missing
      if (what === 'EntityAssignments') {
        if (method === 'GET') return rows(row.objects.map((object_sid: string) => ({ sid: `BV${object_sid.slice(2)}`, object_sid })), 'results')
        const wrong = fields(['ObjectSid'])
        if (wrong) return wrong
        row.objects.push(body.ObjectSid)
        return { status: 201, json: { sid: id('BV'), object_sid: body.ObjectSid } }
      }
      if (what === 'Evaluations') {
        const wrong = fields(['PolicySid']), has = (type: string) => row.objects.some((o: string) => (twilio.parts.get(o) ?? twilio.documents.get(o))?.type === type), profile = row.objects.some((o: string) => /^BU/.test(o))
        if (wrong) return wrong
        const lacks = body.PolicySid === POLICIES[1].sid ? [!has('us_a2p_messaging_profile_information') && 'Messaging profile information is missing.', !profile && 'The customer profile is missing.'] : body.PolicySid === POLICIES[2].sid ? [!has('starter_customer_profile_information') && 'The person is missing.', !has('customer_profile_address') && 'The address is missing.'] : [!has('sole_proprietor_information') && 'The sole proprietor is missing.', !profile && 'The customer profile is missing.'], open = lacks.filter(Boolean)
        return { status: 201, json: { status: open.length ? 'noncompliant' : 'compliant', results: open.map(failure_reason => ({ friendly_name: 'Business', passed: false, failure_reason, invalid: [] })) } }
      }
      if (method === 'POST') { const wrong = fields([], ['Status', 'StatusCallback', 'FriendlyName', 'Email']); if (wrong) return wrong; if (body.Status) {
        const inside = JSON.stringify(row.objects.map((o: string) => [twilio.parts.get(o), twilio.addresses.get(twilio.documents.get(o)?.attributes.address_sids)])), bad = twilio.rejects?.match.test(inside)
        Object.assign(row, bad ? { status: 'twilio-rejected', errors: twilio.rejects!.errors } : { status: body.Status === 'pending-review' ? 'in-review' : body.Status, errors: null })
      } }
      return { json: row }
    }
    if (at(/^\/trusthub\/v1\/(EndUsers|SupportingDocuments)(?:\/(\w+))?$/)) {
      const users = m![1] === 'EndUsers', kept = users ? twilio.parts : twilio.documents, old = m![2] ? kept.get(m![2]) : undefined
      if (m![2] && !old) return missing
      if (method === 'GET') return { json: { sid: m![2], ...old } }
      const wrong = old ? fields([], ['FriendlyName', 'Attributes']) : fields(['FriendlyName', 'Type', 'Attributes'])
      if (wrong) return wrong
      const sid = m![2] ?? id(users ? 'IT' : 'RD')
      kept.set(sid, { ...old, type: old?.type ?? body.Type, attributes: JSON.parse(body.Attributes) })
      return { status: old ? 200 : 201, json: { sid, ...kept.get(sid) } }
    }
    if (at(/\/Addresses(?:\/(AD\w+))?\.json$/)) {
      const old = m![1] ? twilio.addresses.get(m![1]) : undefined
      if (m![1] && !old) return missing
      if (method === 'GET') return { json: { sid: m![1], ...old } }
      const wrong = old ? fields([], ['FriendlyName', 'CustomerName', 'Street', 'StreetSecondary', 'City', 'Region', 'PostalCode']) : fields(['CustomerName', 'Street', 'City', 'Region', 'PostalCode', 'IsoCountry'], ['FriendlyName', 'StreetSecondary'])
      if (wrong) return wrong
      const sid = m![1] ?? id('AD')
      twilio.addresses.set(sid, { street: body.Street, street_secondary: body.StreetSecondary ?? '', city: body.City, region: body.Region, postal_code: body.PostalCode, iso_country: body.IsoCountry ?? old?.iso_country })
      return { status: old ? 200 : 201, json: { sid, ...twilio.addresses.get(sid) } }
    }

    // ---- The business and its campaign ----
    if (path === '/messaging/v1/a2p/BrandRegistrations') {
      if (method === 'GET') return rows(twilio.brands, 'data')
      const wrong = fields(['CustomerProfileBundleSid', 'A2PProfileBundleSid'], ['BrandType', 'Mock', 'SkipAutomaticSecVet'])
      if (wrong) return wrong
      const handedIn = [twilio.profiles.find(p => p.sid === body.CustomerProfileBundleSid), twilio.products.find(p => p.sid === body.A2PProfileBundleSid)].every(b => b && b.status !== 'draft')
      if (twilio.brands.some(b => b.customer_profile_bundle_sid === body.CustomerProfileBundleSid && b.a2p_profile_bundle_sid === body.A2PProfileBundleSid)) return { status: 409, json: { code: 20409, message: 'Duplicate Brand can not be saved' } }
      const mock = body.Mock === 'true', quick = body.SkipAutomaticSecVet === 'true', sole = body.BrandType === 'SOLE_PROPRIETOR', now = new Date().toISOString()
      if (!mock) twilio.charged.push({ what: 'business', cents: quick || sole ? 450 : 4600 })
      const row = { sid: id('BN'), customer_profile_bundle_sid: body.CustomerProfileBundleSid, a2p_profile_bundle_sid: body.A2PProfileBundleSid, brand_type: body.BrandType ?? 'STANDARD', status: !handedIn ? 'FAILED' : mock ? twilio.practice : 'PENDING', identity_status: mock ? 'VERIFIED' : 'SELF_DECLARED', tcr_id: null, brand_score: null, errors: handedIn ? [] : [{ error_code: 30793, description: 'Validation problems with connected bundles' }], mock, skip_automatic_sec_vet: quick, date_created: now, date_updated: now }
      twilio.brands.push(row)
      return { status: 201, json: row }
    }
    if (at(/^\/messaging\/v1\/a2p\/BrandRegistrations\/(BN\w+)(?:\/(SmsOtp|2fa))?$/)) {
      const row = twilio.brands.find(b => b.sid === m![1])
      if (!row) return missing
      if (m![2]) return { status: 201, json: { brand_registration_sid: row.sid } }
      if (method === 'POST') { if (row.status !== 'FAILED') return no(21725, 'Brand can only be updated when in FAILED state'); row.updates = (row.updates ?? 0) + 1; if (row.updates > 3) return no(21724, 'Brand update count exceeded'); Object.assign(row, { status: 'PENDING', errors: [] }); return { status: 202, json: row } }
      return { json: row }
    }
    const services = () => (twilio.registered ? [{ sid: `MG${'9'.repeat(32)}`, name: 'Registered', numbers: twilio.numbers.map(x => x.sid as string), campaign: 'VERIFIED' }, ...twilio.messaging] : twilio.messaging) as typeof twilio.messaging
    if (path === '/messaging/v1/Services') {
      if (method === 'GET') return rows(services().map(x => ({ sid: x.sid, friendly_name: x.name ?? 'Service' })), 'services')
      const wrong = fields(['FriendlyName'], ['UseInboundWebhookOnNumber'])
      if (wrong) return wrong
      const row = { sid: id('MG'), name: body.FriendlyName, numbers: [], campaign: null, form: body }
      twilio.messaging.push(row)
      return { status: 201, json: { sid: row.sid, friendly_name: row.name, use_inbound_webhook_on_number: body.UseInboundWebhookOnNumber === 'true' } }
    }
    if (at(/^\/messaging\/v1\/Services\/(MG\w+)(?:\/(.+))?$/)) {
      const service = services().find(x => x.sid === m![1]), [what, sid] = (m![2] ?? '').replace('Compliance/Usa2p', 'Usa2p').split('/')
      if (!service) return missing
      const campaign = () => ({ sid: CAMPAIGN, messaging_service_sid: service.sid, brand_registration_sid: null, mock: false, date_created: new Date(Date.now() - 86_400_000).toISOString(), ...service.record, campaign_status: service.campaign, errors: service.errors ?? [] })
      if (!what) { if (method === 'DELETE') { twilio.messaging.splice(twilio.messaging.indexOf(service), 1); return { status: 204 } } return { json: { sid: service.sid, friendly_name: service.name } } }
      if (what === 'PhoneNumbers') {
        if (method === 'GET') return rows(service.numbers.map(sid => ({ sid })), 'phone_numbers')
        if (method === 'DELETE') { if (!service.numbers.includes(sid)) return missing; service.numbers.splice(service.numbers.indexOf(sid), 1); return { status: 204 } }
        const wrong = fields(['PhoneNumberSid'])
        if (wrong) return wrong
        if (service.numbers.includes(body.PhoneNumberSid)) return no(21710, 'Phone Number Already Exists in Messaging Service')
        if (twilio.messaging.some(x => x.numbers.includes(body.PhoneNumberSid))) return no(21712, 'Phone Number or Short Code is associated with another Messaging Service.')
        service.numbers.push(body.PhoneNumberSid)
        return { status: 201, json: { sid: body.PhoneNumberSid } }
      }
      if (what === 'Usa2p' && sid === 'Usecases') return { json: { us_app_to_person_usecases: twilio.useCases.map(code => ({ code, name: code, post_approval_required: false })) } }
      if (what === 'Usa2p') {
        if (method === 'GET') return sid ? (service.campaign ? { json: campaign() } : missing) : rows(service.campaign ? [campaign()] : [], 'compliance')
        if (method === 'DELETE') { if (!service.campaign) return missing; Object.assign(service, { campaign: null, record: undefined, errors: undefined }); return { status: 204 } }
        const same = ['Description', 'MessageFlow', 'MessageSamples', 'HasEmbeddedLinks', 'HasEmbeddedPhone'], record = { description: body.Description, message_flow: body.MessageFlow, message_samples: form.getAll('MessageSamples'), has_embedded_links: body.HasEmbeddedLinks === 'true', has_embedded_phone: body.HasEmbeddedPhone === 'true', age_gated: body.AgeGated === 'true', direct_lending: body.DirectLending === 'true', privacy_policy_url: body.PrivacyPolicyUrl, terms_and_conditions_url: body.TermsAndConditionsUrl }
        const short = record.description?.length < 40 || record.message_flow?.length < 40 || record.message_samples.length < 2 || record.message_samples.some(x => x.length < 20 || x.length > 1024)
        if (sid) {
          if (!twilio.canEdit) return { status: 403, json: { code: 20403, message: 'Campaign update is not enabled for this account' } }
          const wrong = fields([...same, 'AgeGated', 'DirectLending'], ['PrivacyPolicyUrl', 'TermsAndConditionsUrl'])
          if (wrong) return wrong
          if (service.campaign !== 'FAILED') return no(20001, `Campaign update is allowed only for FAILURE state(s). It is not allowed in the current state ${service.campaign}`)
          Object.assign(service, { campaign: 'PENDING', errors: [], record: { ...service.record, ...record } })
          return { json: campaign() }
        }
        const wrong = fields(['BrandRegistrationSid', 'UsAppToPersonUsecase', ...same], ['PrivacyPolicyUrl', 'TermsAndConditionsUrl', 'AgeGated', 'DirectLending', 'OptInMessage', 'OptInKeywords'])
        if (wrong) return wrong
        const brand = twilio.brands.find(b => b.sid === body.BrandRegistrationSid)
        if (brand?.status !== 'APPROVED') return no(21717, 'The brand is not registered or not valid')
        if (short) return no(21728, 'A field is too short or too long')
        if (service.campaign) return no(21715, 'This service has a campaign already')
        if (!brand.mock) twilio.charged.push({ what: 'campaign', cents: 1500 })
        Object.assign(service, { campaign: brand.mock ? 'IN_PROGRESS' : 'PENDING', errors: [], record: { ...record, brand_registration_sid: brand.sid, us_app_to_person_usecase: body.UsAppToPersonUsecase, opt_in_message: body.OptInMessage, mock: brand.mock, date_created: new Date().toISOString() } })
        return { status: 201, json: campaign() }
      }
    }
    return null
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const url = new URL(req.url!, 'http://fake'), raw = Buffer.concat(chunks).toString('latin1')
      const [user, pass] = Buffer.from((req.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString().split(':')
      const r: Request = { method: req.method!, path: url.pathname, query: url.searchParams, form: new URLSearchParams(req.headers['content-type']?.startsWith('multipart') ? '' : Buffer.concat(chunks).toString()), user, raw }
      twilio.requests.push(r)
      const answer = (status: number, json: Json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
      if (!(user === SID && pass === TOKEN) && twilio.keys.get(user) !== pass) return answer(401, { code: 20003, message: 'Authenticate' })
      const trouble = twilio.trouble.find(t => t.times > 0 && t.match.test(`${r.method} ${r.path}`))
      if (trouble) {
        trouble.times--
        if (typeof trouble.how === 'number') return answer(400, { code: trouble.how, message: 'made-up error' })
        if (trouble.how === 'fail') return answer(500, { message: 'broken' })
        if (trouble.how === 'lose') handle(r)
        return void req.socket.destroy()
      }
      const out = handle(r)
      if (!out) return answer(404, { code: 20404, message: `The fake does not know ${r.method} ${r.path}` })
      if (out.body) { res.writeHead(200, { 'content-type': out.type! }); return void res.end(out.body) }
      if (out.status === 204) { res.writeHead(204); return void res.end() }
      answer(out.status ?? 200, out.json ?? {})
    })
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  twilio.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return twilio
}
