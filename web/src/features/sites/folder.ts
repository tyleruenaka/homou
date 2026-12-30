export type Found = { path: string; file: File }
const SKIP = /(^|\/)(node_modules|\.git|__MACOSX)\/|(^|\/)(\.DS_Store|Thumbs\.db)$/

async function insideOf(entry: FileSystemEntry): Promise<Found[]> {
  if (entry.isFile) return [{ path: entry.fullPath.slice(1), file: await new Promise<File>((done, fail) => (entry as FileSystemFileEntry).file(done, fail)) }]
  const reader = (entry as FileSystemDirectoryEntry).createReader(), all: FileSystemEntry[] = []
  for (;;) { const some = await new Promise<FileSystemEntry[]>((done, fail) => reader.readEntries(done, fail)); if (!some.length) break; all.push(...some) }
  return (await Promise.all(all.filter(e => !SKIP.test(`${e.fullPath}${e.isDirectory ? '/' : ''}`)).map(insideOf))).flat()
}
export const dropped = (data: DataTransfer): Promise<Found[]> => Promise.all([...data.items].map(i => { const entry = i.webkitGetAsEntry(), file = entry ? null : i.getAsFile(); return entry ? insideOf(entry) : file ? [{ path: file.name, file }] : [] })).then(all => all.flat())
export const picked = (list: FileList | null): Found[] => [...list ?? []].map(file => ({ path: file.webkitRelativePath || file.name, file }))
export const useful = (found: Found[]) => found.filter(f => !SKIP.test(f.path))
export const zipIn = (files: Found[]) => (files.length === 1 && /\.zip$/i.test(files[0].path) ? files[0].file : null)
export async function packed(files: Found[]): Promise<Blob> {
  const { zipSync } = await import('fflate')
  return zipIn(files) ?? new Blob([zipSync(Object.fromEntries(await Promise.all(files.map(async f => [f.path, new Uint8Array(await f.file.arrayBuffer())] as const))), { level: 1 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}
