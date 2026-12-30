import { createContext, use } from 'react'
import type { FormContent, FormView } from '@shared/forms'
import type { Draft } from './draft'

export type Build = {
  form: FormView; content: FormContent; edit: Draft['edit']; name: string; setName: Draft['setName']
  selected: string | null; select: (id: string | null) => void
  problems: Map<string, string>
  remove: (id: string) => void
}
export const BuildContext = createContext<Build | null>(null)
export const useBuild = () => use(BuildContext)!
