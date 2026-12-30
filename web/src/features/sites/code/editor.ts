import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { githubDarkInit, githubLightInit } from '@uiw/codemirror-theme-github'
import { Compartment, Decoration, EditorState, EditorView, getDefaultExtensions, keymap, RangeSetBuilder, ViewPlugin, type Extension } from '@uiw/react-codemirror'
import { attributes, cssWords, htmlWords } from './complete'
import { fromElsewhere, type Source } from './source'

export type Language = 'html' | 'css' | 'js' | 'text'
export const languageOf = (key: string): Language => { const end = key.startsWith('/') ? /\.([a-z0-9]+)$/i.exec(key)?.[1].toLowerCase() ?? '' : 'html'; return /^(html?|svg|xml)$/.test(end) ? 'html' : end === 'css' ? 'css' : /^(m?js|json|webmanifest)$/.test(end) ? 'js' : 'text' }

const soft = (color: string, share: number) => `color-mix(in oklab, var(--${color}) ${share}%, transparent)`
const settings = { background: 'transparent', foreground: 'var(--foreground)', caret: 'var(--foreground)', selection: soft('brand', 24), selectionMatch: soft('brand', 14), lineHighlight: soft('foreground', 4), gutterBackground: 'var(--background)', gutterForeground: soft('muted-foreground', 75), gutterActiveForeground: 'var(--foreground)', gutterBorder: 'transparent', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace', fontSize: '12.5px' }
const LOOKS = { light: githubLightInit({ settings }), dark: githubDarkInit({ settings }) }
const field = { height: '28px', margin: '0', padding: '0 8px', border: '1px solid var(--input)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--background)', backgroundImage: 'none', color: 'var(--foreground)', fontSize: '13px', fontFamily: 'inherit' }
const frame = EditorView.theme({
  '&': { height: '100%' }, '&.cm-focused': { outline: 'none' }, '.cm-scroller': { lineHeight: '1.65' }, '.cm-content': { paddingBlock: '10px 40vh' }, '.cm-line': { paddingInline: '6px 16px' },
  '.cm-gutters': { borderRight: 'none' }, '.cm-lineNumbers .cm-gutterElement': { minWidth: '36px', paddingInline: '8px 4px' }, '.cm-foldGutter .cm-gutterElement': { width: '14px', opacity: '0', transition: 'opacity 120ms' }, '.cm-gutters:hover .cm-foldGutter .cm-gutterElement': { opacity: '1' },
  '.cm-foldPlaceholder': { textIndent: '0', margin: '0 2px', padding: '0 5px', border: 'none', borderRadius: '4px', backgroundColor: soft('foreground', 8), color: 'var(--muted-foreground)' },
  '.cm-tooltip': { border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--popover)', color: 'var(--popover-foreground)', boxShadow: '0 4px 16px rgb(0 0 0 / 0.1)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit', fontSize: '12.5px', maxHeight: '15em', padding: '4px' }, '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 8px', borderRadius: '4px' }, '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-foreground)' },
  '.cm-completionIcon': { display: 'none' }, '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--brand)' }, '.cm-completionDetail': { marginLeft: '12px', fontStyle: 'normal', color: 'var(--muted-foreground)' },
  '.cm-panels': { backgroundColor: 'var(--background)', color: 'var(--foreground)' }, '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' }, '.cm-panel.cm-search': { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', padding: '8px 36px 8px 12px', fontFamily: 'var(--font-sans)' }, '.cm-panel.cm-search br, .cm-panel.cm-search [name=select]': { display: 'none' }, '.cm-panel.cm-search .cm-textfield': { flex: '1 0 calc(100% - 172px)', minWidth: '0', margin: '0' }, '.cm-panel.cm-search .cm-button': { margin: '0' }, '.cm-panel.cm-search label': { order: '1', display: 'inline-flex', alignItems: 'center', gap: '5px', margin: '0 8px 0 0', fontSize: '12px', color: 'var(--muted-foreground)' }, '.cm-panel.cm-search input[type=checkbox]': { margin: '0', accentColor: 'var(--brand)' },
  '.cm-panel.cm-search [name=close]': { top: '8px', right: '10px', width: '24px', height: '24px', borderRadius: '4px', fontSize: '18px', color: 'var(--muted-foreground)' }, '.cm-textfield': field, '.cm-textfield:focus': { borderColor: 'var(--ring)', outline: `2px solid ${soft('ring', 40)}` }, '.cm-button': field, '.cm-button:hover': { backgroundColor: 'var(--accent)' },
  '.cm-searchMatch': { backgroundColor: soft('warning', 28) }, '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: soft('warning', 55) }, '&.cm-focused .cm-matchingBracket': { backgroundColor: soft('brand', 18), outline: 'none' }, '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: soft('destructive', 18) },
})
const phrases = EditorState.phrases.of({ next: 'Next', previous: 'Previous', all: 'All', 'match case': 'Same case', regexp: 'Pattern', 'by word': 'Whole words', replace: 'Replace', 'replace all': 'Replace all', close: 'Close', 'Control character': 'Hidden character' })

const hang = (view: EditorView) => {
  const set = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) for (let at = from; at <= to;) { const line = view.state.doc.lineAt(at), by = Math.min(24, /^ */.exec(line.text)![0].length) + 2; set.add(line.from, line.from, Decoration.line({ attributes: { style: `text-indent:-${by}ch;padding-left:calc(6px + ${by}ch)` } })); at = line.to + 1 }
  return set.finish()
}
const wrapped = [EditorView.lineWrapping, ViewPlugin.define(view => ({ lines: hang(view), update(u) { if (u.docChanged || u.viewportChanged) this.lines = hang(u.view) } }), { decorations: plugin => plugin.lines })]
function speak(source: Source): Extension {
  const language = languageOf(source.key)
  if (language === 'html') { const main = html({ extraGlobalAttributes: attributes, selfClosingTags: true, matchClosingTags: true }); return [main, main.language.data.of({ autocomplete: htmlWords(source) })] }
  if (language === 'css') { const main = css(); return [main, main.language.data.of({ autocomplete: cssWords })] }
  return language === 'js' ? javascript() : []
}
const theme = new Compartment(), wrapping = new Compartment(), language = new Compartment()
export const lookEffects = (dark: boolean, wrap: boolean) => [theme.reconfigure(LOOKS[dark ? 'dark' : 'light']), wrapping.reconfigure(wrap ? wrapped : [])]
export const languageEffect = (source: Source) => language.reconfigure(speak(source))
export const extensionsFor = (source: Source): Extension => [
  keymap.of([{ key: 'Shift-Alt-f', run: () => { void source.tidy(); return true } }]),
  getDefaultExtensions({ theme: 'none', basicSetup: { tabSize: 2 } }), phrases, frame, theme.of(LOOKS.light), wrapping.of([]), language.of(speak(source)),
  EditorView.contentAttributes.of({ 'aria-label': 'Code' }), EditorView.domEventHandlers({ blur: () => { void source.flush().catch(() => {}) } }),
  EditorView.updateListener.of(u => { if (u.docChanged || u.selectionSet || u.transactions.length) source.changed(u.state, u.docChanged && !u.transactions.some(t => t.annotation(fromElsewhere))) }),
]
