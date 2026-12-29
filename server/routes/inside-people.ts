import { Hono } from 'hono'
import { addFromElsewhere } from '../services/leave.ts'
import { aboutSession, bring, claim, devicesOf, enter, enterCode, hear, isPassword, letIn, standingOf, takeCode, unclaim, whoIs, wrongPassword, type From } from '../services/logins.ts'
import { mailOfLink } from '../services/team.ts'

type Entering = { email: string; password: string; from: From; here: string }
type Typing = { step?: string; code: string; from: From; here: string }
const DOES: Record<string, (body: any) => unknown> = {
  who: whoIs, session: aboutSession, bring, devices: devicesOf, standing: standingOf, hear, add: addFromElsewhere, 'mail-of-link': mailOfLink,
  enter: ({ email, password, from, here }: Entering) => enter(email, password, from, here), 'enter-code': ({ step, code, from, here }: Typing) => enterCode(step, code, from, here),
  'take-code': takeCode, 'let-in': letIn, 'wrong-password': wrongPassword, 'is-password': isPassword, claim, unclaim,
}
export const insidePeople = new Hono()
for (const [what, does] of Object.entries(DOES)) insidePeople.post(`/${what}`, async c => c.json(await does(await c.req.json()) ?? null))
