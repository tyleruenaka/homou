import type { FormContent, FormEnd, FormField, FormKind, FormOption, FormRule, FormStep, FormTemplate } from '../forms.ts'

type Extra = Partial<FormField>
const q = (id: string, type: FormField['type'], label: string, extra: Extra = {}): FormField => ({ id, type, label, ...extra })
const must = { required: true }
const pick = (...labels: (string | [label: string, points: number])[]): FormOption[] => labels.map((l, i) => (Array.isArray(l) ? { id: `o${i + 1}`, label: l[0], points: l[1] } : { id: `o${i + 1}`, label: l }))
const when = (field: string, op: FormRule['when'][number]['op'], value = ''): FormRule => ({ match: 'all', when: [{ field, op, value }] })
const step = (id: string, fields: FormField[], extra: Partial<FormStep> = {}): FormStep => ({ id, fields, ...extra })
const end = (id: string, title: string, text: string, extra: Partial<FormEnd> = {}): FormEnd => ({ id, title, text, ...extra })
const content = (steps: FormStep[], ends: FormEnd[], extra: Partial<FormContent> = {}): FormContent => ({ steps, ends, one: false, button: 'Send', look: { color: '#2563eb', corners: 'soft', theme: 'auto', labels: 'above' }, progress: true, showScore: false, ...extra })

const names = [q('first_name', 'first_name', 'First name', { ...must, half: true }), q('last_name', 'last_name', 'Last name', { ...must, half: true })]
const name = q('name', 'name', 'Name', must), email = q('email', 'email', 'Email', must), phone = q('phone', 'phone', 'Phone')
const callMe = { ...phone, ...must }

export const START: Record<FormKind, FormContent> = {
  form: content([step('s1', [name, email, q('message', 'longtext', 'Message')])], [end('thanks', 'Thank you', 'We got your message and will get back to you soon.')]),
  survey: content([step('s1', [q('rating', 'rating', 'How was it?', must), q('why', 'longtext', 'What could we do better?')])], [end('thanks', 'Thank you', 'Your answer helps us get better.')], { one: true }),
  quiz: content([step('s1', [q('q1', 'choice', 'Your first question', { ...must, options: pick(['First answer', 1], ['Second answer', 2], ['Third answer', 3]) })])], [end('low', 'Your first result', 'Say what it means, and what to do next.', { from: 0, to: 1 }), end('high', 'Your second result', 'Say what it means, and what to do next.', { from: 2 })], { one: true, button: 'See my result' }),
}

const often: Extra = { type: 'scale', min: 1, max: 5, from: 'Not at all', to: 'Completely', required: true }
export const TEMPLATES: FormTemplate[] = [
  { key: 'contact', name: 'Contact', kind: 'form', icon: 'mail', description: 'Name, email, phone and a message. The one every website needs.', content: content(
    [step('s1', [...names, email, phone, q('message', 'longtext', 'How can we help?', { ...must, placeholder: 'Tell us a little about it' })])],
    [end('thanks', 'Thank you, we got it', 'We read every message ourselves and get back to you as soon as we can.')], { button: 'Send message' }) },
  { key: 'quote', name: 'Quote request', kind: 'form', icon: 'file-text', description: 'What they need, where and by when, with photos. Enough to send a price.', content: content([
    step('job', [
      q('need', 'choice', 'What do you need?', { ...must, options: pick('Something new', 'A repair', 'Regular service', 'A second opinion'), other: true }),
      q('details', 'longtext', 'Tell us about it', { ...must, placeholder: 'Size, condition, anything we should know', help: 'The more we know, the closer the first price is to the final one.' }),
      q('photos', 'file', 'Photos or plans', { accept: 'any', many: true, help: 'A few pictures from your phone are perfect.' }),
    ], { title: 'What is it about?' }),
    step('plan', [
      q('address', 'address', 'Where is it?'),
      q('when', 'select', 'When should it be done?', { ...must, options: pick('As soon as possible', 'Within a month', 'In one to three months', 'I am only comparing prices') }),
      q('budget', 'select', 'Do you have a budget in mind?', { options: pick('Not yet', 'Under $1,000', '$1,000 to $5,000', '$5,000 to $20,000', 'More than $20,000') }),
    ], { title: 'Where and when' }),
    step('you', [...names, email, callMe], { title: 'Where should we send the price?' }),
  ], [end('thanks', 'Your request is in', 'We look at it and send you a price, or call if we have a question first.')], { button: 'Ask for my quote' }) },
  { key: 'booking-request', name: 'Booking request', kind: 'form', icon: 'calendar-plus', description: 'They ask for a day, you confirm it. For when you decide the times yourself.', content: content(
    [step('s1', [
      q('what', 'choice', 'What would you like to book?', { ...must, options: pick('A first meeting', 'An appointment', 'A follow-up visit'), other: true }),
      q('day', 'date', 'Which day suits you?', { ...must, half: true }), q('second', 'date', 'And if that is taken?', { half: true }),
      q('time', 'choices', 'What time of day?', { ...must, options: pick('Morning', 'Midday', 'Afternoon', 'Evening') }),
      name, { ...email, half: true }, { ...callMe, half: true }, q('note', 'longtext', 'Anything we should know?'),
    ])],
    [end('thanks', 'We are checking the calendar', 'This is a request, not a booking yet. We confirm the exact time by email or phone.')], { button: 'Ask for this day' }) },
  { key: 'order', name: 'Order', kind: 'form', icon: 'shopping-bag', description: 'What they want, how much and for which day, picked up or delivered. You confirm it.', content: content([
    step('order', [
      q('what', 'longtext', 'What would you like?', { ...must, placeholder: 'What, which size and how many' }),
      q('day', 'date', 'For which day?', { ...must, half: true }), q('time', 'select', 'Around what time?', { half: true, options: pick('In the morning', 'Around noon', 'In the afternoon', 'In the evening') }),
      q('how', 'choice', 'How do you get it?', { ...must, options: pick('I pick it up', 'Please deliver it') }), q('address', 'address', 'Where should it go?', { ...must, showIf: when('how', 'is', 'o2') }),
    ], { title: 'Your order' }),
    step('you', [name, { ...callMe, half: true }, { ...email, half: true }, q('note', 'longtext', 'Anything else we should know?')], { title: 'Who is it for?' }),
  ], [end('thanks', 'Your order is with us', 'We look at it and write or call to confirm it. Until then, nothing is fixed.')], { button: 'Send my order' }) },
  { key: 'reservation', name: 'Table reservation', kind: 'form', icon: 'utensils', description: 'The day, the time and how many people. You confirm it.', content: content(
    [step('s1', [
      q('day', 'date', 'Which day?', { ...must, half: true }), q('time', 'text', 'What time?', { ...must, half: true, placeholder: '7 pm' }),
      q('guests', 'select', 'How many are you?', { ...must, options: pick('1', '2', '3', '4', '5', '6', '7', '8', 'More than 8') }),
      name, { ...callMe, half: true }, { ...email, half: true }, q('note', 'longtext', 'Anything we should know?', { placeholder: 'Allergies, a high chair, a birthday' }),
    ])],
    [end('thanks', 'We are looking for a table', 'This is a request, not a reservation yet. We write or call to confirm it.')], { button: 'Ask for this table' }) },
  { key: 'lead', name: 'Project request', kind: 'form', icon: 'filter', description: 'A few questions first. Whoever does not fit hears it kindly, the others leave their details.', content: content([
    step('s1', [q('goal', 'choice', 'What are you trying to get done?', { ...must, options: pick('Get more customers', 'Save time', 'Cut costs', 'Start something new'), other: true })], { title: 'What can we do for you?', text: 'Five short questions, and you know whether we are the right people.' }),
    step('s2', [q('when', 'choice', 'When do you want to start?', { ...must, options: pick('Right away', 'In the next three months', 'Later this year', 'I am only looking around') })]),
    step('s3', [q('budget', 'choice', 'What can you spend on it?', { ...must, help: 'A rough idea is enough. It tells us whether we are the right people.', options: pick('Less than $1,000', '$1,000 to $5,000', '$5,000 to $15,000', 'More than $15,000', 'I do not know yet') })], { jumps: [{ rule: when('budget', 'is', 'o1'), to: 'not_fit' }] }),
    step('s4', [q('decide', 'yesno', 'Do you decide this yourself?', must), q('who', 'text', 'Who decides it with you?', { showIf: when('decide', 'is', 'no'), placeholder: 'My partner, the board, ...' })]),
    step('you', [...names, email, callMe, q('company', 'company', 'Company')], { title: 'It looks like we can help', text: 'Where can we reach you?' }),
  ], [
    end('thanks', 'Good, let us talk', 'We go through your answers and call you.'),
    end('not_fit', 'We are probably not the right people for this', 'Our projects start at a higher budget, and we would rather tell you now than waste your time. If something changes, come back any time.', { notFit: true }),
  ], { button: 'Request a call' }) },
  { key: 'callback', name: 'Call me back', kind: 'form', icon: 'phone-incoming', description: 'A name, a number and a good time. Thirty seconds to fill in.', content: content(
    [step('s1', [name, callMe, q('when', 'choice', 'When is a good time?', { ...must, options: pick('As soon as you can', 'In the morning', 'In the afternoon', 'After 5 pm') }), q('about', 'text', 'What is it about?')])],
    [end('thanks', 'We will call you', 'Keep your phone close. If we miss you, we leave a message and try again.')], { button: 'Call me back' }) },
  { key: 'event', name: 'Event sign-up', kind: 'form', icon: 'ticket', description: 'Who comes, how many, and what they eat. Add a limit and it closes by itself when it is full.', content: content(
    [step('s1', [
      ...names, email, phone,
      q('guests', 'select', 'How many people are coming?', { ...must, options: pick('Only me', 'Two of us', 'Three of us', 'Four of us', 'Five or more') }),
      q('food', 'choices', 'Anything we should know about food?', { options: pick('Vegetarian', 'Vegan', 'No gluten', 'No nuts'), other: true }),
      q('question', 'longtext', 'A question for us?'),
    ])],
    [end('thanks', 'You are on the list', 'We saved your place and send you everything you need by email before the day.')], { button: 'Save my place' }) },
  { key: 'newsletter', name: 'Newsletter', kind: 'form', icon: 'newspaper', description: 'Only a first name and an email. The shorter it is, the more people sign up.', content: content(
    [step('s1', [q('first_name', 'first_name', 'First name', { half: true }), { ...email, half: true }, q('agree', 'accept', 'Yes, send me news by email. I can stop at any time.', must)])],
    [end('thanks', 'You are in', 'The next one goes straight to your inbox. If it hides in spam, move it over once and it stays.')], { button: 'Sign me up' }) },
  { key: 'job', name: 'Job application', kind: 'form', icon: 'briefcase', description: 'Contact details, experience, a few honest questions and the resume.', content: content([
    step('you', [...names, email, callMe, q('city', 'text', 'Where do you live?', { saveTo: 'contact.city', placeholder: 'City' })], { title: 'About you' }),
    step('work', [
      q('role', 'text', 'Which job are you applying for?', must),
      q('years', 'choice', 'How long have you done this kind of work?', { ...must, options: pick('I am new to it', 'One to two years', 'Three to five years', 'More than five years') }),
      q('why', 'longtext', 'Why do you want to work with us?', { ...must, help: 'A few honest sentences say more than a cover letter.' }),
      q('start', 'date', 'When could you start?', { half: true }), q('hours', 'select', 'How much do you want to work?', { half: true, options: pick('Full time', 'Part time', 'A few hours a week', 'I am flexible') }),
    ], { title: 'The job' }),
    step('papers', [q('resume', 'file', 'Your resume', { ...must, accept: 'documents', help: 'A PDF is best.' }), q('link', 'website', 'A link to your work', { saveTo: '', placeholder: 'Your portfolio or profile' })], { title: 'Your papers' }),
  ], [end('thanks', 'Thank you for applying', 'We read every application ourselves and write back, also when the answer is no.')], { button: 'Send my application' }) },
  { key: 'feedback', name: 'Feedback', kind: 'survey', icon: 'message-circle', description: 'How it went, what was good and what to change. One question at a time.', content: content([
    step('s1', [
      q('rating', 'rating', 'How happy are you with us?', must),
      q('wrong', 'longtext', 'What went wrong?', { showIf: when('rating', 'less', '4'), help: 'Be as direct as you like. We want to fix it.' }),
      q('best', 'choices', 'What did you like most?', { showIf: when('rating', 'more', '3'), options: pick('The people', 'The result', 'How fast it was', 'The price', 'How easy it was'), other: true }),
      q('change', 'longtext', 'If you could change one thing, what would it be?'),
      q('answer', 'yesno', 'May we write to you about this?', must),
      { ...email, showIf: when('answer', 'is', 'yes') },
    ]),
  ], [end('thanks', 'Thank you for being honest', 'The whole team reads this, and it decides what we work on next.')], { one: true, button: 'Send feedback' }) },
  { key: 'nps', name: 'Would you recommend us?', kind: 'survey', icon: 'gauge', description: 'The well-known 0 to 10 question, and why. Two taps for them, one clear number for you.', content: content([
    step('s1', [
      q('nps', 'scale', 'How likely are you to recommend us to a friend?', { ...must, min: 0, max: 10, from: 'Never', to: 'Any time' }),
      q('low', 'longtext', 'What is missing for a better number?', { showIf: when('nps', 'less', '7') }),
      q('middle', 'longtext', 'What would make it a 10?', { showIf: { match: 'all', when: [{ field: 'nps', op: 'more', value: '6' }, { field: 'nps', op: 'less', value: '9' }] } }),
      q('high', 'longtext', 'What do you tell your friends about us?', { showIf: when('nps', 'more', '8') }),
    ]),
  ], [end('thanks', 'Thank you', 'That was all. Your answer goes straight to the people who can do something about it.')], { one: true }) },
  { key: 'satisfaction', name: 'Customer satisfaction', kind: 'survey', icon: 'smile', description: 'Quality, speed, service and price, each rated by itself. Good after a finished job.', content: content([
    step('rate', [
      q('overall', 'rating', 'Overall, how was it?', must), q('quality', 'rating', 'The quality of the work', must), q('speed', 'rating', 'How fast we were', must), q('service', 'rating', 'How we treated you', must), q('price', 'rating', 'What you got for the money', must),
    ], { title: 'How did we do?', text: 'It takes about a minute.' }),
    step('more', [
      q('expected', 'choice', 'Was it what you expected?', { ...must, options: pick('Better', 'About the same', 'Worse') }),
      q('again', 'yesno', 'Would you come back?', must), q('words', 'longtext', 'Anything else you want to tell us?'),
      q('quote', 'yesno', 'May we show your words on our website?', { showIf: when('words', 'filled') }), q('name', 'name', 'Your name', { showIf: when('quote', 'is', 'yes') }),
    ], { title: 'Two more things' }),
  ], [end('thanks', 'Thank you for your time', 'Every answer is read by a person. If something was not right, we will make it right.')], { button: 'Send my answers' }) },
  { key: 'onboarding', name: 'New customer questions', kind: 'survey', icon: 'handshake', description: 'Everything you need before the first meeting, so nobody has to ask twice.', content: content([
    step('you', [...names, email, phone, q('company', 'company', 'Company', { half: true }), q('website', 'website', 'Website', { half: true })], { title: 'Welcome', text: 'A few questions before we start. It takes about five minutes.' }),
    step('goals', [
      q('goal', 'longtext', 'What should be different three months from now?', must), q('tried', 'longtext', 'What have you tried already?'),
      q('important', 'choices', 'What matters most to you?', { ...must, max: 2, help: 'Pick up to two.', options: pick('Speed', 'Quality', 'Price', 'Little effort for me', 'Being kept up to date') }),
    ], { title: 'What you want' }),
    step('work', [
      q('talk', 'choice', 'How should we stay in touch?', { ...must, options: pick('Email', 'Phone', 'Text message', 'Video calls') }), q('people', 'text', 'Who else should be in the loop?', { placeholder: 'Names and what they do' }),
      q('start', 'date', 'When do you want to start?'), q('files', 'file', 'Anything we should see first?', { many: true, accept: 'any', help: 'Logos, plans, earlier work.' }),
    ], { title: 'How we work together' }),
  ], [end('thanks', 'All set', 'We go through this before we meet, so the first conversation starts where it matters.')], { button: 'Done' }) },
  { key: 'product-finder', name: 'Which one suits you?', kind: 'quiz', icon: 'compass', description: 'Five quick questions lead to the offer that fits, from small to large.', content: content([
    step('s1', [
      q('who', 'choice', 'Who is it for?', { ...must, options: pick(['Only me', 1], ['Me and a few others', 2], ['A whole team', 3]) }),
      q('often', 'choice', 'How often will you use it?', { ...must, options: pick(['Now and then', 1], ['Every week', 2], ['Every day', 3]) }),
      q('help', 'choice', 'How much help do you want?', { ...must, options: pick(['I do it myself', 1], ['A little help to get going', 2], ['Please take care of all of it', 3]) }),
      q('matters', 'choice', 'What matters most?', { ...must, options: pick(['A small price', 1], ['Good value', 2], ['The best there is', 3]) }),
      q('soon', 'choice', 'When do you need it?', { ...must, options: pick(['No rush', 1], ['This month', 2], ['As soon as possible', 3]) }),
    ]),
    step('you', [q('first_name', 'first_name', 'First name', { ...must, half: true }), { ...email, half: true }], { title: 'Who are you?' }),
  ], [
    end('small', 'Start small', 'Our smallest offer has everything you need, and nothing you would pay for without using it. You can move up any time.', { from: 5, to: 8 }),
    end('middle', 'The middle one is yours', 'You want it to work well without thinking about it every day. This is what most of our customers choose, and they stay with it.', { from: 9, to: 12 }),
    end('large', 'Go for the full package', 'You rely on it every day, so it has to be right. We set everything up with you and stay close.', { from: 13 }),
  ], { one: true, button: 'See my result' }) },
  { key: 'readiness', name: 'Are you ready?', kind: 'quiz', icon: 'list-checks', description: 'Seven statements, one score, and honest advice for each result. Good for getting leads.', content: content([
    step('s1', [
      q('goal', 'scale', 'We know exactly what we want to reach this year.', often), q('time', 'scale', 'Somebody has the time to work on it every week.', often), q('money', 'scale', 'There is a budget for it.', often),
      q('people', 'scale', 'Everybody who has to agree is on board.', often), q('numbers', 'scale', 'We measure whether things get better.', often), q('tools', 'scale', 'Our tools help us more than they hold us back.', often), q('before', 'scale', 'We finished the last thing we started.', often),
    ]),
    step('you', [name, { ...email, half: true }, q('company', 'company', 'Company', { half: true })], { title: 'Your score is ready', text: 'Tell us who it is for, and you see it on the next page.' }),
  ], [
    end('early', 'A little early', 'Starting now would cost you more than it brings. Settle the goal and find one person who owns it. Those two things change everything else.', { from: 7, to: 17 }),
    end('nearly', 'Nearly there', 'The base is good, and one or two things still hold you back. Look at the statements you rated lowest: that is where a week of work pays off most.', { from: 18, to: 27 }),
    end('ready', 'You are ready', 'Goal, people and money are in place. Do not wait for a better moment. Pick the first step and put a date on it.', { from: 28 }),
  ], { one: true, button: 'Show my score', showScore: true }) },
]
export const templateOf = (key: string) => TEMPLATES.find(t => t.key === key)
