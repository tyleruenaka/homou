export async function reload() {
  const saved = performance.getEntriesByType('resource').map(e => e.name).filter(name => name.startsWith(`${location.origin}/assets/`))
  await Promise.allSettled(saved.map(async file => { if ((await fetch(file, { cache: 'force-cache' })).headers.get('content-type')?.includes('html')) await fetch(file, { cache: 'reload' }) }))
  location.reload()
}
