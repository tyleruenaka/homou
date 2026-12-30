import type { Filling, SiteTemplate, SiteTheme } from '../sites.ts'
import { DAYS, REVIEW, REVIEWS } from './plain.ts'
import { DEFAULT_THEME, FONT_PAIRS, PALETTES } from './theme.ts'

const theme = (palette: string, pair: string, corners: SiteTheme['corners'], spacing: SiteTheme['spacing']): SiteTheme => {
  const { heading, body } = FONT_PAIRS.find(f => f.key === pair)!
  return { palette, colors: PALETTES.find(p => p.key === palette)!.colors, fonts: { heading, body }, corners, spacing }
}
const go = (label: string, href: string) => ({ label, href })
const pic = (name: string, alt: string) => ({ src: `/_homou/pic/${name}.svg`, alt })
const say = (title: string, text: string, more: Filling = {}): Filling => ({ title, text, ...more })
const iconed = (...rows: [icon: string, title: string, text?: string][]): Filling[] => rows.map(([icon, title, text]) => ({ icon, title, text }))
const priced = (price: string, ...rows: [title: string, text: string][]): Filling[] => rows.map(([title, text]) => ({ title, text, price }))
const points = (...titles: string[]): Filling[] => titles.map(title => ({ title }))
const ALL: SiteTemplate[] = [
  {
    key: 'blank', name: 'Blank', description: 'A menu, a title and a footer. The rest is yours.', icon: 'square', theme: DEFAULT_THEME,
    header: { key: 'header-line', fill: { button: go('Write to us', 'mailto:'), icon: 'circle-dot' } }, footer: { key: 'footer-line', fill: { icon: 'circle-dot' } },
    pages: [{ path: '/', name: 'Home', sections: [{ key: 'hero-words', fill: say('Say in one line what you do', 'Then say in two sentences who it is for, and why they should come to you.', { button: go('Call us', 'tel:'), button2: go('Write to us', 'mailto:') }) }] }],
  },
  {
    key: 'home-services', name: 'Home services', description: 'Repairs, cleaning, painting, plumbing, garden. The quote form comes first.', icon: 'wrench', theme: theme('ember', 'confident', 'soft', 'normal'),
    header: { key: 'header-strip', fill: { button: go('Get a quote', '/contact'), icon: 'hammer' } },
    footer: { key: 'footer-invite', fill: { title: 'Your home has a list. Give it to us.', button: go('Get a quote', '/contact'), icon: 'hammer' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-form', fill: say('What does your home need?', 'Tell us in two sentences what it is about. A photo helps, but a few words are enough.', { items: iconed(['message-circle', 'You tell us what it is about'], ['search', 'We look at it with you'], ['file-text', 'You decide when you know the price']) }) },
        { key: 'services-bento', fill: say('What we do for your home', 'Not sure if it is something for us? Ask. We tell you honestly.', { items: [
          say('Repairs', 'Taps, hinges, shelves, sockets. Collect the little things and we do them in one visit.', { icon: 'wrench', image: pic('tools', 'Tools laid out in a row') }),
          say('Painting', 'One wall or the whole house. Floors covered, furniture back in its place.', { icon: 'paint-roller' }), say('Cleaning', 'Every week, or once before the guests arrive.', { icon: 'sparkles' }),
          say('Garden', 'Mowing, hedges and beds, from the first warm day to the last leaf.', { icon: 'trees', image: pic('garden', 'A garden with round hedges') }),
        ] }) },
        { key: 'steps-line', fill: { title: 'From your first message to a finished job', button: go('Start with a message', '/contact'), items: [say('You write or call', 'A photo helps, but a sentence is enough.'), say('We look at it', 'We ask what we need to know, or come by and see for ourselves.'), say('You get a price', 'Then you decide, in your own time.'), say('We do the work', 'You look at it with us before we leave.')] } },
        { key: 'proof-before-after', look: 'soft', fill: say('Before and after', 'See the difference for yourself.', { items: [{ title: 'Before', image: pic('chair', 'Before the work') }, { title: 'After', image: pic('window', 'After the work') }] }) },
        { key: 'proof-reviews', look: 'plain', fill: { title: 'What people say', items: REVIEWS } },
        { key: 'cta-phone', fill: say('Rather talk to a person?', 'Call us. If we cannot pick up right away, leave a message.') },
      ] },
      { path: '/services', name: 'Services', sections: [
        { key: 'services-rows', fill: say('What we can do for you', 'Something else on your list? Ask us.', { items: [
          say('Repairs', 'Write down everything that squeaks, drips or hangs crooked. We go through the list with you.', { image: pic('tools', 'Tools laid out in a row'), button: go('Send us your list', '/contact') }),
          say('Painting', 'Inside or outside, one wall or the whole house. We talk about colors before anybody opens a can.', { image: pic('chair', 'A painted living room'), button: go('Ask about painting', '/contact') }),
          say('Cleaning', 'Kitchen, bathrooms, floors and the corners nobody sees. Once, or on a day that we agree on.', { image: pic('kitchen', 'A clean kitchen'), button: go('Ask about cleaning', '/contact') }),
          say('Garden', 'We mow, cut, plant and clear up. Once, or all through the year.', { image: pic('garden', 'A garden with a path'), button: go('Ask about your garden', '/contact') }),
        ] }) },
        { key: 'faq-side', look: 'soft', fill: say('Questions we hear a lot', 'Yours is not here? Ask us.', { button: go('Ask your question', '/contact'), items: [
          say('Do I have to be at home?', 'That depends on the job. We agree on it with you before we come.'), say('How soon can you come?', 'Tell us when you need us, and we tell you what is possible. If it cannot wait, call instead of writing.'),
          say('What does it cost?', 'It depends on the work. Tell us what it is about, and you hear the price before we start.'), say('What if something is not right?', 'Tell us. We want to know, and we look for a way to put it right.'),
        ] }) },
        { key: 'cta-band', fill: say('What has been on your list the longest?', 'Start with that one.', { button: go('Get a quote', '/contact') }) },
      ] },
      { path: '/about', name: 'About', sections: [
        { key: 'about-story', fill: say('Who comes to your door', 'It is a good question, and you should ask it. Letting somebody into your home takes trust, and trust starts with knowing each other.\n\nSo ask us anything: how we work, what it costs, and what we would do in your place. We would rather answer one question too many.', { button: go('Send us a message', '/contact'), image: pic('door', 'A front door between two small trees') }) },
        { key: 'about-facts', look: 'soft', fill: say('Good to know before you call', 'The questions that come up in every first talk.', { image: pic('house', 'A house with a tidy front garden'), items: [say('Where we work', 'Ask us about your street. We tell you honestly if it is too far.'), say('When we come', 'On a day that we agree on together.'), say('What it costs', 'It depends on the job. You hear the price before we start.'), say('If something is not right', 'Tell us. We want to know, and we look for a way to put it right.')] }) },
      ] },
      { path: '/contact', name: 'Contact', sections: [
        { key: 'form-steps', fill: say('Send this and lean back', 'This is what happens once your message is with us.', { items: [say('We get in touch', 'A short talk, so we understand what you need.'), say('We look at it', 'At your place, if that helps, and at a time that suits you.'), say('You get a price', 'And you decide in your own time.')] }) },
        { key: 'contact-lines', fill: say('Or call or write', 'Whichever is easier for you.') },
      ] },
    ],
  },
  {
    key: 'salon', name: 'Salon or studio', description: 'Hair, nails, beauty, massage. Pictures and prices first, then a time to come by.', icon: 'scissors', theme: theme('plum', 'elegant', 'round', 'airy'),
    header: { key: 'header-middle', fill: { button: go('Book a time', '/book'), icon: 'flower-2' } }, footer: { key: 'footer-middle', fill: { text: 'Come as you are. Leave feeling like yourself.', icon: 'flower-2' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-collage', fill: say('An hour that is only yours', 'Sit down, lean back, and tell us what you would like today.', { button: go('Book a time', '/book'), button2: go('See prices', '/prices'), items: [{ image: pic('window', 'Afternoon light in the salon') }, { image: pic('plant', 'A plant in the corner') }, { image: pic('coffee', 'A cup of coffee') }, { image: pic('mirror', 'A round mirror above a shelf with bottles') }] }) },
        { key: 'about-statement', fill: { eyebrow: 'How we work', title: 'We listen first', text: 'Every appointment starts with a short talk. What do you like, how much time do you have in the morning, and what has never worked for you? Then we begin.', button: go('Find a time', '/book') } },
        { key: 'services-tabs', look: 'plain', fill: { title: 'What would you like?', items: [
          say('Cut and style', 'Washed, cut and dried, with time to talk about how it falls at home.', { image: pic('drape', 'Soft fabric falling in folds'), button: go('Book a cut', '/book') }), say('Color', 'From a soft change to something new. We tell you honestly what your hair can take.', { image: pic('paper', 'Layers of color'), button: go('Book color', '/book') }),
          say('Care', 'A treatment for hair that has had a long summer.', { image: pic('stones', 'Smooth stones in water'), button: go('Book care', '/book') }), say('Wedding and evening', 'Tell us about the day, and we plan it with you.', { image: pic('leaves', 'Large leaves'), button: go('Ask us', '/book') }),
        ] } },
        { key: 'proof-quote', fill: { ...REVIEW, image: pic('arch', 'A row of arches') } },
        { key: 'contact-hours', fill: say('Come by', 'We look forward to seeing you.', { image: pic('storefront', 'The salon from the street'), items: DAYS, button: go('Book a time', '/book') }) },
      ] },
      { path: '/prices', name: 'Prices', sections: [
        { key: 'pricing-list', fill: say('Our prices', 'Not sure what you need? Ask us, and we tell you before we start.', { note: 'Something else in mind? Ask us.', button: go('Book a time', '/book'), items: priced('$00', ['Cut and style', 'Washed, cut and dried'], ['Fringe trim', 'Between two cuts'], ['Full color', 'From root to tip'], ['Highlights', 'Fine or bold'], ['Color refresh', 'Gloss and tone'], ['Deep care', 'For hair that is tired'], ['Evening hair', 'Up or down'], ['Wedding hair', 'Planned with you']) }) },
        { key: 'faq-boxes', fill: { title: 'Before you come', button: go('Something else? Ask us', '/book'), items: [say('What if I am late?', 'Call us, and we see what is still possible.'), say('Can I bring somebody?', 'Ask us when you book, and we tell you if there is room.'), say('What if I cannot come?', 'Let us know as early as you can, so somebody else can have the time.'), say('Which products do you use?', 'Ask us. If you react to something, tell us before we start, and we look for another way.')] } },
      ] },
      { path: '/book', name: 'Book', sections: [
        { key: 'booking-wide', fill: say('When does it suit you?', 'Pick a day and a time that are free.') }, { key: 'contact-map', fill: say('Where to find us', 'We look forward to seeing you.', { items: DAYS }) },
      ] },
    ],
  },
  {
    key: 'restaurant', name: 'Restaurant or cafe', description: 'A big picture, the menu, the opening hours and the way to your door.', icon: 'utensils', theme: theme('clay', 'editorial', 'sharp', 'normal'),
    header: { key: 'header-large', fill: { button: go('Reserve a table', '/visit'), icon: 'utensils' } }, footer: { key: 'footer-name', look: 'dark', fill: { text: 'Come hungry. See you soon.' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-picture', fill: { eyebrow: 'Food and drink', title: 'Come hungry', text: 'Have a look at the menu, and bring somebody you like.', button: go('Reserve a table', '/visit'), button2: go('See the menu', '/menu'), image: pic('table', 'A laid table seen from above') } },
        { key: 'about-story', fill: say('We make what we like to eat', 'Good food needs good things, somebody who cares, and a little time. The rest happens at the table.\n\nIs there something you cannot eat? Tell us, and we tell you what we can do.', { button: go('Read the menu', '/menu'), image: pic('kitchen', 'The kitchen with its long shelf') }) },
        { key: 'services-prices', fill: say('On the menu', 'A first look. There is more where this comes from.', { image: pic('still', 'A bottle and a bowl of fruit'), button: go('The whole menu', '/menu'), items: priced('$00', ['Bread and salted butter', 'To start with'], ['Roasted beets', 'With goat cheese and walnuts'], ['Fish of the day', 'Ask us what came in'], ['Slow roast shoulder', 'For two'], ['Lemon tart', 'Until it is gone']) }) },
        { key: 'gallery-edge', fill: say('Have a look inside', 'The rest you have to taste.', { button: go('Come and see us', '/visit'), items: [pic('window', 'Afternoon light in the room'), pic('coffee', 'A cup of coffee on dark wood'), pic('storefront', 'The front with its striped awning'), pic('plant', 'A plant in the corner')].map(image => ({ image })) }) },
      ] },
      { path: '/menu', name: 'Our menu', sections: [
        { key: 'pricing-list', fill: say('The menu', 'Tell us about allergies, and we tell you what is in it.', { note: 'Looking for something else? Ask us.', button: go('Reserve a table', '/visit'), items: priced('$00', ['Bread and salted butter', 'To start with'], ['Roasted beets', 'Goat cheese, walnuts, honey'], ['Tomato soup', 'With basil oil'], ['Hand cut pasta', 'Mushrooms, lemon, parsley'], ['Fish of the day', 'Greens and potatoes'], ['Slow roast shoulder', 'For two'], ['Lemon tart', 'With thick cream'], ['Cheese', 'Three kinds, with fruit']) }) },
        { key: 'cta-line', look: 'brand', fill: say('See you soon', 'We look forward to it.', { button: go('Reserve a table', '/visit') }) },
      ] },
      { path: '/visit', name: 'Visit', sections: [
        { key: 'form-picture', fill: say('Tell us when you are coming', 'The day, the time and how many you are. We write back to confirm.', { image: pic('storefront', 'The front with its striped awning') }) },
        { key: 'contact-map', fill: say('How to get here', 'We look forward to seeing you.', { items: DAYS }) },
      ] },
    ],
  },
  {
    key: 'consultant', name: 'Consultant or coach', description: 'Your offer in clear words, a personal letter and a calendar for the first talk.', icon: 'message-circle', theme: theme('ocean', 'technical', 'soft', 'airy'),
    header: { key: 'header-line', fill: { button: go('Book a talk', '/book'), icon: 'compass' } }, footer: { key: 'footer-columns', fill: { text: 'Clear thinking for people who run something.', icon: 'compass' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-type', fill: say('Make the next decision easier', 'For people who have too much on the table, and would like somebody to ask the right questions.', { button: go('Book a talk', '/book'), button2: go('How I work', '/offer'), image: pic('desk', 'A desk with a laptop, a notebook and coffee') }) },
        { key: 'services-numbers', fill: say('Where people get stuck', 'You do not need help with all of it. Start with what keeps you awake.', { items: [say('Direction', 'Too many good ideas, and no order to do them in.'), say('People', 'The team is busy, and still things fall between the chairs.'), say('Numbers', 'There is work enough, but not enough left at the end.'), say('Time', 'Everything lands on your desk, and it stays there.')] }) },
        { key: 'about-letter', look: 'plain', fill: { title: 'Hello, and good that you are here.', text: 'If you are here, something is probably on your mind. Tell me about it. I listen, I ask, and I tell you honestly whether I can help.\n\nAnd if I am not the right person for it, I say so.', name: 'Your name', role: 'What you do', button: go('Book a talk', '/book'), image: pic('coffee', 'A cup of coffee and a notebook') } },
        { key: 'steps-panel', look: 'soft', fill: say('How we start', 'One step at a time.', { items: [say('We talk', 'You tell me what keeps you busy. I tell you whether I can help.', { note: 'First' }), say('We look closely', 'At the one thing that matters most right now.', { note: 'Then' }), say('You have a plan', 'And you know what to do next.', { note: 'After that' })] }) },
        { key: 'proof-quote', fill: { ...REVIEW, image: pic('arch', 'A row of arches') } },
        { key: 'cta-band', look: 'dark', fill: say('Let us talk', 'If I am not the right person, I say so.', { button: go('Pick a time', '/book') }) },
      ] },
      { path: '/offer', name: 'What I offer', sections: [
        { key: 'pricing-plans', fill: say('Ways to work together', 'Not sure which one fits? Ask me.', { items: [
          say('One session', 'For one clear question.', { price: '$00', note: 'a session', button: go('Book a session', '/book'), items: points('Your question, and nothing else', 'Time to think it through', 'A next step you can take') }),
          say('Side by side', 'For a change that should last.', { price: '$00', note: 'a month', button: go('Start with a talk', '/book'), items: points('We talk regularly', 'One plan we both keep an eye on', 'We change it when things change', 'A look back at the end') }),
          say('For your team', 'A day together, away from the desk.', { price: '$00', note: 'a day', button: go('Ask about a day', '/book'), items: points('We plan it together', 'Everybody gets a say', 'You know what comes next') }),
        ] }) },
        { key: 'faq-large', look: 'plain', fill: { title: 'Short answers to good questions', items: [say('Do we meet in person?', 'Tell me what you prefer, and we see what works for both of us.'), say('How long does it take?', 'That depends on the question. After the first talk you know what comes next.'), say('What if it does not fit?', 'Then we say so, and nobody is angry.'), say('What does it cost?', 'It depends on what you need. You hear it before anything starts.')] } },
      ] },
      { path: '/book', name: 'Book', sections: [{ key: 'booking-side', fill: say('Your first talk', 'Pick a time. Bring the question that keeps coming back.', { items: iconed(['clock', 'Pick a day and a time'], ['message-circle', 'Tell me what it is about'], ['lightbulb', 'We start with your question']) }) }] },
    ],
  },
  {
    key: 'real-estate', name: 'Real estate', description: 'Homes with pictures, buying and selling explained, and the people behind it.', icon: 'key-round', theme: theme('navy', 'refined', 'sharp', 'normal'),
    header: { key: 'header-card', fill: { button: go('What is my home worth?', '/contact'), icon: 'key-round' } }, footer: { key: 'footer-columns', fill: { text: 'Buying and selling homes, one good conversation at a time.', icon: 'key-round' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-split', fill: say('The right door is closer than you think', 'We help you sell a home well, and find the one that comes after it.', { button: go('See homes', '/homes'), button2: go('Sell your home', '/contact'), image: pic('house', 'A modern house with trees') }) },
        { key: 'gallery-projects', fill: say('Homes on our list', 'Have a look around. If one of them feels right, call us.', { items: [say('Name of the first home', 'Say in one line what makes it special.', { image: pic('garden', 'A garden with a white fence') }), say('Name of the second home', 'Say in one line what makes it special.', { image: pic('city', 'The city in the evening') }), say('Name of the third home', 'Say in one line what makes it special.', { image: pic('door', 'An old front door between two small trees') })] }) },
        { key: 'services-tabs', fill: { title: 'What brings you here?', items: [
          say('I want to sell', 'We walk through your home with you, tell you what it can bring and what is worth fixing first. Then we plan the rest together.', { image: pic('street', 'A street with a row of houses'), button: go('Ask for a price', '/contact') }),
          say('I want to buy', 'Tell us how you want to live, not only how many rooms you need.', { image: pic('chair', 'A bright living room'), button: go('Tell us what you look for', '/contact') }),
          say('I am only looking', 'Good. Ask us everything you always wanted to know about the market.', { image: pic('coffee', 'A cup of coffee'), button: go('Come by', '/contact') }),
        ] } },
        { key: 'steps-side', fill: say('Selling, step by step', 'You always know what happens next, and who does it.', { image: pic('stairs', 'Stairs that lead up to an open door'), button: go('Start with a visit', '/contact'), items: [say('We visit', 'We look at every room and listen to its story.'), say('You get a price', 'With the reasons behind it.'), say('We show your home', 'To people who are really looking.'), say('You hand over the keys', 'And nobody rushes you before you sign.')] }) },
        { key: 'cta-panel', fill: say('What is your home worth today?', 'Tell us the address. We look at the street, the house and the market, and tell you what we think.', { button: go('Find out', '/contact'), image: pic('window', 'Morning light in a living room') }) },
      ] },
      { path: '/homes', name: 'Homes', sections: [
        { key: 'gallery-mosaic', fill: { title: 'A look inside', button: go('Ask for a visit', '/contact'), items: [pic('house', 'A house in the evening'), pic('chair', 'A living room'), pic('kitchen', 'A kitchen'), pic('window', 'Morning light'), pic('stairs', 'A staircase'), pic('garden', 'A garden')].map(image => ({ image })) } },
        { key: 'cta-line', look: 'soft', fill: say('Found nothing yet?', 'Tell us how you want to live, and we keep our eyes open.', { button: go('Leave your wishes', '/contact') }) },
      ] },
      { path: '/about', name: 'About', sections: [
        { key: 'about-wide', fill: say('A home is a big step', 'You should know who walks it with you. Ask us how we work, what it costs, and what we would do in your place.', { button: go('Meet us', '/contact'), image: pic('street', 'A street with a row of houses') }) },
        { key: 'team-portraits', fill: say('Who you will meet', 'We look forward to meeting you, too.', { items: ['window', 'plant', 'desk', 'coffee'].map(name => ({ name: 'Name', role: 'What they do', image: pic(name, 'A picture to replace with a portrait') })) }) },
      ] },
      { path: '/contact', name: 'Contact', sections: [{ key: 'form-side', fill: say('Tell us about your home', 'Or about the one you are looking for. We read every message.') }, { key: 'contact-hours', fill: say('Our office', 'Call before you come, so that somebody is here for you.', { image: pic('storefront', 'Our office from the street'), items: DAYS, button: go('Call us', 'tel:') }) }] },
    ],
  },
  {
    key: 'fitness', name: 'Gym or fitness studio', description: 'Dark, loud and quick. Classes, memberships and a first visit to try it out.', icon: 'dumbbell', theme: theme('volt', 'sturdy', 'sharp', 'snug'),
    header: { key: 'header-line', fill: { button: go('Try a class', '/try'), icon: 'zap' } }, footer: { key: 'footer-name', fill: { text: 'The hard part is getting up.' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-type', fill: say('Show up. The rest we do together.', 'For people who have never trained, and for those who never stopped.', { button: go('Try a class', '/try'), button2: go('See memberships', '/prices'), image: pic('weights', 'A kettlebell, a dumbbell and a ball') }) },
        { key: 'services-bento', look: 'soft', fill: say('Pick your kind of tired', 'Not sure where to start? Ask us.', { items: [say('Strength', 'Squat, press, pull. We start with your technique and add the weight later.', { icon: 'dumbbell', image: pic('stairs', 'Stairs in the sun') }), say('Conditioning', 'Short, sharp and over before you want to quit.', { icon: 'timer' }), say('Mobility', 'For hips that sit all day and shoulders that carry everything.', { icon: 'person-standing' }), say('Outdoors', 'Stairs, hills and fresh air.', { icon: 'mountain', image: pic('hills', 'Hills in the evening') })] }) },
        { key: 'steps-line', look: 'brand', fill: { title: 'Your first week', items: [say('Come and look', 'Meet us and tell us what you want.'), say('Try it', 'At your own speed.'), say('Make a plan', 'What to do, how often, and when to rest.'), say('Come back', 'That is the whole secret.')] } },
        { key: 'proof-reviews', look: 'plain', fill: { title: 'What members say', items: REVIEWS } },
        { key: 'cta-line', look: 'soft', fill: say('See you soon', 'The first step is the hardest. We help with the others.', { button: go('Try a class', '/try') }) },
      ] },
      { path: '/prices', name: 'Memberships', sections: [
        { key: 'pricing-plans', fill: say('What fits your week?', 'Not sure? Ask us what makes sense for you.', { items: [
          say('Once a week', 'To get into it.', { price: '$00', note: 'a month', button: go('Start here', '/try'), items: points('One class a week', 'At your own speed', 'Add more when you want to') }), say('All classes', 'For people who mean it.', { price: '$00', note: 'a month', button: go('Join us', '/try'), items: points('Every class we have', 'As often as you like', 'Mix what you enjoy', 'Rest when you need to') }),
          say('One on one', 'You, a coach and a goal.', { price: '$00', note: 'an hour', button: go('Find a coach', '/try'), items: points('Somebody who looks only at you', 'At a time we agree on', 'Built around your goal') }),
        ] }) },
        { key: 'faq-large', look: 'soft', fill: { title: 'Before you ask', items: [say('I have never trained. Is that a problem?', 'No. Everybody starts somewhere. Tell us, and we start there.'), say('What do I bring?', 'Clothes you can move in, and something to drink.'), say('What if I am hurt?', 'Tell us before you start, and ask your doctor first.')] } },
      ] },
      { path: '/try', name: 'Try it', sections: [{ key: 'booking-picture', fill: say('Come and try it', 'Pick a time, and come a few minutes early.', { image: pic('weights', 'A kettlebell, a dumbbell and a ball') }) }, { key: 'contact-hours', look: 'soft', fill: say('When the lights are on', 'We look forward to seeing you.', { image: pic('city', 'The city in the evening'), items: DAYS, button: go('Call us', 'tel:') }) }] },
    ],
  },
  {
    key: 'clinic', name: 'Clinic or practice', description: 'Doctors, dentists, therapists. Calm, friendly and easy to book.', icon: 'stethoscope', theme: theme('mint', 'friendly', 'round', 'normal'),
    header: { key: 'header-strip', fill: { button: go('Book a visit', '/contact'), icon: 'heart-pulse' } }, footer: { key: 'footer-columns', fill: { text: 'In an emergency, call 911. For everything else, call us.', icon: 'heart-pulse' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-proof', fill: say('Good care starts with listening', 'Tell us what is wrong and since when. We explain what comes next, in words you understand.', { note: 'Add a real review from a patient here, if they agree.', button: go('Book a visit', '/contact'), button2: go('Our treatments', '/treatments'), image: pic('window', 'Morning light in a calm room'), items: iconed(['ear', 'We listen first', 'You know best how it feels.'], ['message-circle', 'Plain words', 'Ask until it is clear.'], ['calendar-check', 'A time that suits you', 'Book one here, or call us.'], ['heart', 'No question is too small', 'That is what we are here for.']) }) },
        { key: 'services-icons', fill: { title: 'What we can help you with', button: go('All treatments', '/treatments'), items: iconed(['stethoscope', 'Check-ups', 'Once a year, or when something feels off.'], ['heart-pulse', 'Heart and circulation', 'Tests, and results in clear words.'], ['syringe', 'Vaccinations', 'For you, your children and your travels.'], ['baby', 'Children', 'Patient hands, and time for questions.'], ['bone', 'Back and joints', 'Find the cause, then treat it.'], ['brain', 'Mind and sleep', 'A door that closes, and time to talk.'], ['pill', 'Long-term care', 'We keep an eye on your medicines.'], ['house', 'Home visits', 'When you cannot come to us.']) } },
        { key: 'steps-side', look: 'soft', fill: say('Your first visit', 'Bring your questions. We want to get to know you.', { image: pic('plant', 'A plant in a bright room'), button: go('Book a visit', '/contact'), items: [say('Arrive', 'Bring what you have, such as a list of your medicines.'), say('Talk', 'Tell us what is wrong and since when.'), say('Look', 'We examine you and explain what we see.'), say('Plan', 'You go home knowing the next step.')] }) },
        { key: 'cta-phone', look: 'brand', fill: say('Not sure if you should come?', 'Call us, and we talk about it.') },
      ] },
      { path: '/treatments', name: 'Treatments', sections: [
        { key: 'services-list', fill: say('Our treatments', 'If you do not find what you need, ask us.', { button: go('Book a visit', '/contact'), items: [say('Check-ups', 'Blood, heart, skin and a proper talk about how you live.'), say('Vaccinations', 'We look at your record and tell you what is missing.'), say('Children', 'All the regular checks, and the fevers in between.'), say('Back and joints', 'Exercises you can do at home, and help when they are not enough.'), say('Long-term care', 'For blood pressure, diabetes, asthma and thyroid.')] }) },
        { key: 'faq-boxes', fill: { title: 'Good to know', button: go('Ask us something else', '/contact'), items: [say('How do I become a patient?', 'Call us or book a first visit. Tell us what it is about.'), say('Is it covered by my insurance?', 'Tell us which one you have, and we tell you before you come.'), say('What should I bring?', 'A list of your medicines, older results if you have them, and your questions.'), say('What if I cannot come?', 'Please tell us as early as you can, so somebody else can have the time.')] } },
      ] },
      { path: '/team', name: 'Our team', sections: [{ key: 'team-list', look: 'plain', fill: say('The people who look after you', 'It is good to know who you will meet.', { button: go('Book a visit', '/contact'), items: ['plant', 'stones', 'window', 'coffee'].map(name => ({ name: 'Name', role: 'What they do', text: 'What they are good at, and what people like about them.', image: pic(name, 'A picture to replace with a portrait') })) }) }, { key: 'cta-line', look: 'soft', fill: say('Come and meet us', 'A first talk tells you more than any website.', { button: go('Book a visit', '/contact') }) }] },
      { path: '/contact', name: 'Contact', sections: [{ key: 'booking-side', fill: say('Book a visit', 'Choose a time that suits you. For something urgent, please call.', { items: iconed(['clock', 'Pick a day and a time'], ['file-text', 'Bring a list of your medicines'], ['calendar-sync', 'Tell us if you cannot come']) }) }, { key: 'contact-map', fill: say('How to find us', 'Call us if you do not find the door.', { items: DAYS }) }] },
    ],
  },
  {
    key: 'law', name: 'Law or accounting', description: 'Quiet and clear. What you do, who does it and how a case begins.', icon: 'scale', theme: theme('forest', 'classic', 'sharp', 'normal'),
    header: { key: 'header-middle', fill: { button: go('Ask for a call', '/contact'), icon: 'scale' } }, footer: { key: 'footer-columns', fill: { text: 'What you read on this website is general information. It is not legal or tax advice for your case.', icon: 'scale' } },
    pages: [
      { path: '/', name: 'Home', sections: [
        { key: 'hero-split', look: 'soft', fill: say('Good advice is short enough to use', 'We tell you where you stand, what it costs, and what we would do in your place.', { button: go('Ask for a call', '/contact'), button2: go('What we do', '/services'), image: pic('columns', 'The front of a building with columns') }) },
        { key: 'services-list', fill: say('How we can help', 'Not sure where your question belongs? Ask us.', { button: go('Ask for a call', '/contact'), items: [say('Family', 'Separation, children and everything that has to be agreed on paper.'), say('Wills and estates', 'So that the people you love do not have to guess.'), say('Your business', 'Contracts, partners, employees, and the letter that arrived this morning.'), say('Property', 'Buying, selling and renting, with every page read.'), say('Taxes', 'Returns, questions from the tax office, and a plan for next year.')] }) },
        { key: 'about-statement', look: 'dark', fill: { eyebrow: 'What you can expect', title: 'We say no when the answer is no.', text: 'Not every case is worth fighting. If yours is not, you hear it from us before it costs you more. If it is, you have somebody on your side.', button: go('Tell us about it', '/contact') } },
        { key: 'steps-line', fill: { title: 'How it begins', button: go('Take the first step', '/contact'), items: [say('You call or write', 'A few lines are enough. Please leave out confidential details.'), say('We look at it', 'We check that we can take it, and get back to you.'), say('We meet', 'You bring the papers, we bring the questions.'), say('You decide', 'With the cost and the chances in front of you.')] } },
        { key: 'faq-side', look: 'soft', fill: say('What people ask first', 'Everything else we talk about in person.', { button: go('Ask your question', '/contact'), items: [say('What does the first talk cost?', 'Ask us when you call or write. You hear it before we meet.'), say('Which papers do I bring?', 'Everything you have, unsorted. Sorting is our job.'), say('How long will it take?', 'That depends on the matter. We give you an honest range, and tell you when it changes.'), say('Is what I tell you confidential?', 'What you tell your lawyer or accountant in a meeting is treated as confidential. Please do not send details through the website.')] }) },
      ] },
      { path: '/services', name: 'Services', sections: [
        { key: 'services-numbers', look: 'plain', fill: say('What we work on', 'We do not do everything. Ask us, and we tell you if we are the right ones.', { items: [say('Family', 'Calm in the talks, firm in the papers.'), say('Estates', 'Wills, trusts and the time after.'), say('Business', 'From the first contract to the sale.'), say('Taxes', 'Returns, letters and planning.')] }) },
        { key: 'content-columns', look: 'soft', fill: { title: 'What it costs', items: [say('Before we start', 'You hear what it will cost, and what that depends on.'), say('While we work', 'If something changes, you hear it from us first.'), say('What comes on top', 'Fees of courts and offices are not ours. We tell you which ones to expect.')] } },
        { key: 'cta-band', fill: say('A letter arrived and you do not like it?', 'Do not wait too long. Many deadlines are shorter than they look.', { button: go('Ask for a call', '/contact') }) },
      ] },
      { path: '/people', name: 'People', sections: [{ key: 'team-lead', fill: { title: 'Who works on your case', items: ['desk', 'columns', 'coffee', 'still', 'window'].map(name => ({ name: 'Name', role: 'What they do', text: 'What they are good at, and what people like about them.', image: pic(name, 'A picture to replace with a portrait') })) } }, { key: 'cta-line', look: 'soft', fill: say('Come and meet us', 'A first talk tells you more than any website.', { button: go('Ask for a call', '/contact') }) }] },
      { path: '/contact', name: 'Contact', sections: [{ key: 'form-middle', fill: say('Ask for a call', 'Tell us in one or two lines what it is about, without names or details. A message does not yet make you our client.') }, { key: 'contact-lines', look: 'soft', fill: say('Or reach us directly', 'Call or write, whichever is easier for you.') }] },
    ],
  },
  {
    key: 'photographer', name: 'Photographer or portfolio', description: 'Your pictures get the room. A few words, one clear offer, one way to write to you.', icon: 'camera', theme: theme('graphite', 'bold', 'sharp', 'airy'),
    header: { key: 'header-large', fill: { button: go('Write to me', '/contact'), icon: 'aperture' } }, footer: { key: 'footer-line', fill: { icon: 'aperture' } },
    pages: [
      { path: '/', name: 'Work', sections: [
        { key: 'hero-words', fill: { title: 'Pictures that still feel true in ten years', text: 'Portraits, weddings and quiet places.', button: go('Ask for a date', '/contact'), button2: go('About me', '/about') } },
        { key: 'gallery-columns', look: 'plain', fill: { title: 'Lately', text: 'A few that I like to look at again.', items: [pic('sea', 'A boat in the evening'), pic('door', 'A front door'), pic('hills', 'Hills with the sun behind them'), pic('plant', 'A plant against a wall'), pic('city', 'The city in the evening'), pic('stairs', 'Stairs in hard light'), pic('window', 'Light on a wall'), pic('still', 'A bottle and a bowl of fruit'), pic('arch', 'A row of arches')].map(image => ({ image })) } },
        { key: 'proof-quote', look: 'dark', fill: { ...REVIEW, image: pic('leaves', 'Leaves in many shades') } },
        { key: 'cta-line', look: 'plain', fill: say('Is your date free?', 'Tell me the day and the place.', { button: go('Ask me', '/contact') }) },
      ] },
      { path: '/about', name: 'About', sections: [
        { key: 'about-letter', look: 'plain', fill: { title: 'Hello. I am the one behind the pictures.', text: 'Before I press the button, I would like to know what matters to you. Who has to be in the picture? What should I not miss, and what do you not like at all?\n\nTell me, and we plan the rest together.', name: 'Your name', role: 'Photographer', button: go('Write to me', '/contact'), image: pic('frames', 'A wall with framed pictures') } },
        { key: 'pricing-one', look: 'soft', fill: say('One day, one price', 'From the first coffee to the last dance, or any day that matters to you.', { price: '$00', note: 'for the whole day', button: go('Ask for a date', '/contact'), items: points('A talk beforehand', 'The whole day, at your side', 'Your pictures, picked with care', 'To look at, to share and to keep') }) },
      ] },
      { path: '/contact', name: 'Contact', sections: [{ key: 'form-picture', fill: say('Tell me about your day', 'When is it, where is it, and what should I not miss?', { image: pic('frames', 'A wall with framed pictures') }) }] },
    ],
  },
]
export const TEMPLATES: SiteTemplate[] = ALL.map(t => ({ ...t, pages: t.pages.map(p => ({ ...p, sections: p.sections.map((s, i) => (i ? s : { ...s, fill: { ...s.fill, top: true } })) })) }))
export const templateOf = (key: string) => TEMPLATES.find(t => t.key === key)
