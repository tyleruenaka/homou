import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

type Status = 'CallPrepared' | 'CallLive' | 'CallCompleted' | 'CallEnded' | 'CallFailed' | 'CallKilled'
type FakeCall = { callId: string; destination: string; voiceId: string; mode: string; objective?: string; status: Status; turnCount: number }
type FakeTurn = { turnId: string; callId: string; speaker: 'TurnAgent' | 'TurnCaller' | 'TurnSystem'; text: string; timestamp: string }
const OVER: Status[] = ['CallCompleted', 'CallEnded', 'CallFailed', 'CallKilled']

export async function startFakeBluebox(port = 0) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-bluebox-'))
  const key = 'the-key-of-this-bluebox', was = process.env.BLUEBOX_DATA_DIR
  fs.writeFileSync(path.join(dataDir, 'console-key'), `${key}\n`, { mode: 0o600 })
  process.env.BLUEBOX_DATA_DIR = dataDir
  let count = 0
  const fake = {
    url: '', dataDir, service: 'bluebox', broken: false, refuseApprove: null as string | null, losesAnswer: false, thinks: 0,
    policy: { asksFirst: false, neverAgain: [] as string[], addressBook: [] as string[] } as Record<string, unknown>,
    voices: [{ voiceId: 'af_heart', name: 'Heart', active: true }, { voiceId: 'am_puck', name: 'Puck', active: true }, { voiceId: 'old', name: 'Retired', active: false }],
    calls: [] as FakeCall[], transcripts: {} as Record<string, FakeTurn[]>,
    asked: [] as { action: string; payload: Record<string, unknown> }[], requests: [] as string[],
    of(sid: string) { const call = fake.calls.find(c => c.callId === sid); if (!call) throw new Error(`Unknown callId "${sid}".`); return call },
    person: {
      turn(sid: string, speaker: FakeTurn['speaker'], text: string, at = Date.now()) {
        if (fake.of(sid).mode === 'Rehearsal') fake.of(sid).turnCount++
        ;(fake.transcripts[sid] ??= []).push({ turnId: `turn-${++count}`, callId: sid, speaker, text, timestamp: new Date(at).toISOString() })
      },
      end(sid: string, status: Status = 'CallCompleted') { fake.of(sid).status = status },
      endAll() { for (const c of fake.calls) if (!OVER.includes(c.status)) c.status = 'CallCompleted' },
    },
    stop: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => { fs.rmSync(dataDir, { recursive: true, force: true }); if (process.env.BLUEBOX_DATA_DIR === dataDir) { if (was === undefined) delete process.env.BLUEBOX_DATA_DIR; else process.env.BLUEBOX_DATA_DIR = was } resolve() }) }),
  }
  const snapshot = () => ({
    mode: 'live', version: '0.1.1', dataDir, baseUrl: fake.url, policy: fake.policy, voice: { daemonStatus: 'DaemonReady', voices: fake.voices }, call: { audioLeaseOwner: '', callIds: fake.calls.map(c => c.callId), calls: fake.calls },
    metadata: { transcripts: Object.fromEntries(fake.calls.filter(c => c.turnCount > 0 || !OVER.includes(c.status)).slice(-25).flatMap(c => (fake.transcripts[c.callId] ? [[c.callId, fake.transcripts[c.callId]]] : []))), preparedCalls: Object.fromEntries(fake.calls.filter(c => c.status === 'CallPrepared' && c.mode !== 'Rehearsal').map(c => [c.callId, { task: c.objective ?? 'A call', command: `pnpm bluebox call live --id ${c.callId}${c.mode === 'MacContinuity' ? ' --auto-ui' : ''}` }])), lastNotice: '', counter: count },
  })
  function act(action: string, payload: Record<string, unknown>): [number, unknown] {
    fake.asked.push({ action, payload })
    if (action === 'prepareCall') {
      const destination = String(payload.destination ?? ''), mode = String(payload.mode || 'Rehearsal'), objective = payload.objective === undefined ? undefined : String(payload.objective)
      if (!['Rehearsal', 'MacContinuity', 'Carrier'].includes(mode)) return [400, { ok: false, error: 'invalid_mode', message: 'Use Rehearsal, MacContinuity, or Carrier.' }]
      if (!/^\+[1-9]\d{6,14}$/.test(destination)) return [400, { ok: false, error: 'invalid_destination', message: 'Enter a valid E.164 phone number.' }]
      if (objective && objective.length > 2_000) return [400, { ok: false, error: 'invalid_payload', message: 'Objective must be at most 2000 characters.' }]
      fake.calls.push({ callId: `call-${Date.now()}-${++count}`, destination, mode, voiceId: String(payload.voiceId ?? 'af_heart'), ...(objective && { objective }), status: 'CallPrepared', turnCount: 0 })
      return [200, snapshot()]
    }
    if (action === 'approveAndDial') {
      const call = fake.calls.find(c => c.callId === payload.callId), no = (error: string, message: string): [number, unknown] => [409, { ok: false, error, message }]
      if (call?.status !== 'CallPrepared') return no('action_rejected', `Call ${String(payload.callId)} cannot transition to live.`)
      if (call.mode === 'Carrier') return no('not_available', 'Nobody would talk in this call.')
      if (call.mode === 'MacContinuity' && fake.calls.some(c => c.mode === 'MacContinuity' && c.status === 'CallLive')) return no('audio_lease_busy', "Another call is using this Mac's phone line. End it first.")
      if (fake.refuseApprove) return no('NO_KEY', fake.refuseApprove)
      call.status = 'CallLive'
      if (call.mode === 'Rehearsal') fake.person.turn(call.callId, 'TurnSystem', 'Rehearsal started. Nobody is being called.')
      return [200, snapshot()]
    }
    if (action === 'killCall') {
      const call = fake.calls.find(c => c.callId === payload.callId)
      if (!call || OVER.includes(call.status)) return [409, { ok: false, error: 'action_rejected', message: `Cannot kill call ${String(payload.callId)}.` }]
      call.status = 'CallKilled'
      return [200, snapshot()]
    }
    return [400, { ok: false, error: 'unknown_action', message: `Unknown console action "${action}".` }]
  }
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const route = `${req.method} ${req.url}`, answer = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
      fake.requests.push(route)
      if (fake.broken) { res.writeHead(200, { 'content-type': 'text/html' }); return void res.end('<html>') }
      if (route === 'GET /health') return answer(200, { ok: true, service: fake.service, version: '0.1.1', activeCalls: fake.calls.filter(c => !OVER.includes(c.status)).length })
      if (!/^(127\.0\.0\.1|localhost)(:|$)/.test(req.headers.host ?? '')) return answer(403, { ok: false, error: 'forbidden_host', message: 'Disallowed Host header for Console API.' })
      if (req.headers['x-bluebox-console'] !== key) return answer(401, { ok: false, error: 'console_key_required', message: 'The Control Panel is locked. Run "bluebox console" on this computer to open it.' })
      if (route === 'GET /api/console/snapshot') return answer(200, snapshot())
      if (route !== 'POST /api/console/action') return answer(404, { ok: false, error: 'not_found' })
      const { action, payload } = JSON.parse(Buffer.concat(chunks).toString()) as { action: string; payload: Record<string, unknown> }
      const said = act(action, payload ?? {})
      if (fake.losesAnswer && action === 'approveAndDial') return void req.socket.destroy()
      setTimeout(() => answer(...said), action === 'approveAndDial' ? fake.thinks : 0)
    })
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return fake
}
