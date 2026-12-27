import type { ReactNode } from 'react'
import type { FileRow } from '@shared/types'
import { FolderPicker } from '@/components/app/folder-picker'
import { useFolderNames } from '@/components/app/folder-rail'
import { folderOf, FROM_MESSAGES, GENERAL, patchFile, useFiles } from './files'

export function useFolders() {
  const { rows } = useFiles()
  return useFolderNames('file_folders', (rows ?? []).filter(f => !f.messageId).map(folderOf), { home: GENERAL, taken: FROM_MESSAGES })
}

export function MoveMenu({ file, ...rest }: { file: FileRow; children: ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const { names, add } = useFolders()
  const move = (name: string | null) => { const to = name && add(name); if (to) void patchFile(file.id, { folder: to }) }
  return <FolderPicker names={names} value={folderOf(file)} onPick={move} {...rest} />
}
