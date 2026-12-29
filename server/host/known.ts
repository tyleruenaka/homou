const AGAIN = 2_000
export const known = new Set<string>()
let askedAt = 0, learntAt = 0
export async function isKnown(id: string, list: () => Promise<string[]>): Promise<boolean> {
  for (const came = Date.now(); !known.has(id) && learntAt < came;) {
    const now = Date.now(), wait = askedAt + AGAIN - now
    if (wait > 0) { await new Promise(done => setTimeout(done, wait)); continue }
    askedAt = now
    for (const there of await list()) known.add(there)
    learntAt = now
  }
  return known.has(id)
}
