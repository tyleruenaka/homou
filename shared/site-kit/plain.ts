import type { Filling } from '../sites.ts'

const say = (title: string, text?: string, more: Filling = {}): Filling => ({ title, text, ...more })
export const REVIEW: Filling = { text: 'Add a real review from a customer. Pick the one you would read out loud.', name: 'Customer name', role: 'What you did for them' }
export const REVIEWS: Filling[] = [REVIEW, { ...REVIEW, text: 'Add a real review from a customer. You can copy it from Google, word for word.' }, { ...REVIEW, text: 'Add a real review from a customer. Short ones work well.' }]
export const STAND_IN = /^(Add a real review|Customer name|What (you|we) did for them|Where they live, or|Your (name|hours|certificate|partner|supplier|association)$|Name$|\$00|0{2,3}%?$|Say in one line what this number)/
export const DAYS: Filling[] = ['Monday to Friday', 'Saturday', 'Sunday'].map(title => ({ title, note: 'Your hours' }))
const YOURS: Filling[] = ['first', 'second', 'third', 'fourth', 'fifth'].map(n => ({ title: `Your ${n} service`, text: 'Say in one or two sentences what people get.', icon: 'check' }))
const POINTS: Filling[] = ['first', 'second', 'third', 'fourth', 'fifth'].map(n => ({ title: `The ${n} thing it includes` }))

export const PLAIN: Record<string, Filling> = {
  hero: say('Good that you are here', 'Have a look around, and ask us anything you want to know.', { note: 'Add a real review from a customer here. Two sentences are enough.', items: [
    say('Ask us anything', 'We answer in plain words.', { icon: 'message-circle' }), say('Tell us when it suits you', 'We find a time together.', { icon: 'calendar-check' }), say('Take your time', 'You decide when you are ready.', { icon: 'handshake' }), say('Tell us how it went', 'We want to know, good or bad.', { icon: 'heart' }),
  ] }),
  services: say('What we do', 'Not sure which one you need? We help you choose.', { items: YOURS }),
  'services-prices': say('What we do', 'Ask us, and you hear the price before anything starts.', { note: 'Something else in mind? Ask us.', items: YOURS }),
  about: say('It starts with a conversation', 'Tell us what you need and what matters to you. We listen, we ask, and then we tell you honestly how we can help.', { eyebrow: 'How we work', name: 'Your name', role: 'What you do', items: [
    say('How it starts', 'You call or write, and tell us what you need.'), say('Who you talk to', 'Us. We do the work, so we know the answers.'), say('What it costs', 'It depends on what you need. Ask us, and you hear it before anything starts.'), say('If something is not right', 'Tell us. We want to know, and we look for a way to put it right.'),
  ] }),
  proof: say('What people say'),
  'proof-results': say('In numbers', 'Ask us about any of them. We are glad to tell you more.'),
  'proof-logos': { text: 'Who we work with' },
  'proof-badges': say('What you can count on', undefined, { items: [say('Straight answers', 'Also when the answer is no.', { icon: 'message-circle' }), say('The price first', 'You hear it before anything starts.', { icon: 'receipt-text' }), say('A time that suits you', 'We find it together.', { icon: 'calendar-check' }), say('Not right yet?', 'Tell us, and we look at it again.', { icon: 'rotate-ccw' })] }),
  'proof-before-after': say('Before and after', 'See the difference for yourself.', { items: [say('Before'), say('After')] }),
  gallery: say('A look at what we do', 'Pictures say it better than we can.', { items: ['first', 'second', 'third'].map(n => say(`Your ${n} picture`, 'Say in one line what people see here.')) }),
  steps: say('How it works', 'It takes less than you may think.', { items: [
    say('You get in touch', 'A few lines or a short call are enough.', { note: 'First' }), say('We talk it through', 'You tell us what matters to you, and we tell you what we can do.', { note: 'Then' }), say('You decide', 'In your own time, with everything you need to know.', { note: 'After that' }), say('We get to work', 'And you always know what happens next.', { note: 'And then' }),
  ] }),
  pricing: say('What we do, and what it costs', 'Ask us, and you hear the price before anything starts.', { note: 'Something else in mind? Ask us.', items: YOURS }),
  'pricing-plans': say('Choose what fits you', 'Not sure which one it is? Tell us what you need.', { items: [say('To start', 'A first step, to see if we fit.', { items: POINTS }), say('A little more', 'For when you know what you want.', { items: POINTS }), say('All of it', 'For when it should be complete.', { items: POINTS })] }),
  'pricing-two': say('Two ways to start', undefined, { items: [say('A small one', 'To get to know each other.', { items: POINTS }), say('A big one', 'For when you know what you want.', { items: POINTS })] }),
  'pricing-one': say('One offer, one price', 'Everything you need to get started with us.', { items: POINTS }),
  team: say('Who you will meet', 'We look forward to meeting you, too.', { items: [{ name: 'Name', role: 'What they do', text: 'What they are good at, and what people like about them.' }] }),
  faq: say('Questions people ask', 'Yours is not here? Ask us.', { items: [
    say('How do I get started?', 'Call or write to us. Tell us in a few words what you need, and we take it from there.'), say('What does it cost?', 'It depends on what you need. Ask us, and you hear the price before anything starts.'), say('How long does it take?', 'That depends on what you have in mind. Tell us when you need it, and we tell you what is possible.'), say('What if something is not right?', 'Tell us. We want to know, and we look for a way to put it right.'),
  ] }),
  content: say('What you can expect', undefined, { items: [say('Clear answers', 'We tell you what we can do, and also what we cannot.'), say('No surprises', 'You know what it costs before anything starts.'), say('An open ear', 'If something is on your mind, say it. We listen.')] }),
  'content-video': say('See for yourself', 'Press play and have a look.'),
  'content-bar': { text: 'Is there something you want to know? Ask us.' },
  booking: say('When does it suit you?', 'Pick a day and a time that are free.', { items: [say('Pick a time', undefined, { icon: 'clock' }), say('Tell us what it is about', undefined, { icon: 'message-circle' }), say('See you then', undefined, { icon: 'calendar-check' })] }),
  form: say('Tell us what you need', 'A few lines are enough. We read every message.', { items: [say('You write to us', 'What you need, in your own words.'), say('We get back to you', 'By phone or email, whichever you prefer.'), say('You decide', 'In your own time.')] }),
  contact: say('Here is how you reach us', 'Whichever way is easiest for you.', { items: DAYS }),
  cta: say('Ready when you are', 'Send us a few lines, or call.'),
  'cta-line': say('Just ask', 'Is there something you want to know?'),
  'cta-phone': say('Rather talk to a person?', 'Call us. If we cannot pick up right away, leave a message.'),
  footer: say('Tell us what you need', 'Good that you are here.'),
}
export const PAGES: Record<string, [path: string, name: string]> = { '/': ['/', 'Home'], '/services': ['/services', 'Services'], '/offer': ['/services', 'Services'], '/treatments': ['/services', 'Services'], '/prices': ['/prices', 'Prices'], '/menu': ['/prices', 'Prices'], '/homes': ['/work', 'Our work'], '/about': ['/about', 'About'], '/team': ['/team', 'Team'], '/people': ['/team', 'Team'], '/book': ['/book', 'Book'], '/try': ['/book', 'Book'], '/contact': ['/contact', 'Contact'], '/visit': ['/contact', 'Contact'] }
export const LABELS: Record<string, string> = { '/services': 'Our services', '/prices': 'See prices', '/menu': 'See the menu', '/work': 'See our work', '/about': 'About us', '/team': 'Meet the team', '/book': 'Book a time', '/contact': 'Get in touch', 'tel:': 'Call us', 'mailto:': 'Write to us' }
export const PICTURES_FOR_ANY: [name: string, alt: string][] = [['window', 'Light falling through a window'], ['plant', 'A plant in a pot'], ['desk', 'A desk with a notebook'], ['arch', 'A row of arches'], ['leaves', 'Leaves in many shades'], ['paper', 'Layers of colored paper'], ['stones', 'Smooth stones'], ['hills', 'Hills in the evening light']]
