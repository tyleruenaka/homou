import { baseOf } from '@shared/workspaces'

export const workspaceName = (name: string | undefined) => name || 'Homou'
export const homeOf = (id: string) => `${baseOf(id)}/`
