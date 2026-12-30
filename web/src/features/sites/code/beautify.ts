import beautifier from 'js-beautify'
import type { Language } from './editor'

const HOW = { indent_size: 2, end_with_newline: true, preserve_newlines: true, max_preserve_newlines: 2, wrap_line_length: 0 }
export const beautify = (text: string, language: Language) => (language === 'html' ? beautifier.html(text, { ...HOW, extra_liners: [], indent_inner_html: true, content_unformatted: ['pre', 'textarea'] }) : language === 'css' ? beautifier.css(text, HOW) : language === 'js' ? beautifier.js(text, HOW) : text)
