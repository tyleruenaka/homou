import { createContext, use, useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Component } from 'grapesjs'
import { speak, type Voice } from '@shared/site-kit/speak'
import type { SectionInfo, SitePage, SiteView } from '@shared/sites'
import { useLibrary } from '../data'
import type { Canvas, CanvasState } from './canvas'
import type { Draft } from './draft'
import type { Device } from './types'

export type PanelKey = 'add' | 'pages' | 'look' | 'outline' | 'pictures'
export type Editor = {
  site: SiteView; page: SitePage; draft: Draft; canvas: Canvas; device: Device
  panel: PanelKey | null; openPanel: (panel: PanelKey | null) => void
  place: number | null; setPlace: (at: number | null) => void
  goTo: (pageId: string) => void; showCode: () => void
  askAi: (on: Component, ask: string) => Promise<void>
  upload: (files: File[]) => Promise<string[]>
}
export const EditorContext = createContext<Editor>(null!)
export const useEditor = () => use(EditorContext)
const IDLE: CanvasState = { ready: false, selected: null, hovered: null, editing: null, place: null, fresh: null, busy: [], drop: null, marks: 0 }, never = () => () => {}, idle = () => IDLE
export const useCanvas = (canvas: Canvas | null): CanvasState => useSyncExternalStore(canvas?.subscribe ?? never, canvas?.snapshot ?? idle)

const voiceOf = (site: SiteView, page: SitePage, { header, footer, html }: Draft['doc']): Voice => ({ header, footer, pages: site.pages.map(p => ({ path: p.path, html: p.id === page.id ? html : p.html })), trade: site.settings.trade, services: site.settings.offers, page: page.path })
export function useSections() {
  const { site, page, draft, canvas } = useEditor(), { data: library } = useLibrary(), { editing } = useCanvas(canvas), now = useSyncExternalStore(draft.subscribe, () => draft.doc), settled = useRef(now)
  if (!editing) settled.current = now
  const doc = settled.current, { pages, settings: { trade, offers }, facts } = site, voice = useMemo(() => voiceOf(site, page, doc), [pages, trade, offers, facts, page.id, doc])
  const said = useMemo(() => new Map<string, string>(), [voice]), say = useCallback((s: SectionInfo) => { const known = said.get(s.key) ?? speak(s, voice, facts); said.set(s.key, known); return known }, [said])
  return { sections: library?.sections, say }
}
