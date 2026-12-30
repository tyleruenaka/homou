import { EditorView } from '@uiw/react-codemirror'
import { useLayoutEffect, useRef } from 'react'
import { lookEffects } from './editor'
import type { Source } from './source'

export function Pane({ source, dark, wrap }: { source: Source; dark: boolean; wrap: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const view = new EditorView({ state: source.editor, parent: box.current!, scrollTo: source.top as undefined })
    source.view = view
    return () => { source.top = view.scrollSnapshot(); source.view = null; view.destroy() }
  }, [source])
  useLayoutEffect(() => source.view?.dispatch({ effects: lookEffects(dark, wrap) }), [source, dark, wrap])
  return <div ref={box} className="h-full min-h-0 overflow-hidden" />
}
