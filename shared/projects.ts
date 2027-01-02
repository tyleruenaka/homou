export const NO_PROJECT = 'none'
type InProject = { projectId: string | null }
type Projects = { id: string }[]

export const fitsProject = (x: InProject, projectId: string | null | undefined, projects: Projects) => !projectId || x.projectId === projectId || !projects.some(p => p.id === x.projectId)
export const shownPipeline = <T extends { id: string }>(all: T[], { asked, saved }: { asked: string | null; saved: string | null }): T | undefined => all.find(p => p.id === asked) ?? all.find(p => p.id === saved) ?? all[0]
