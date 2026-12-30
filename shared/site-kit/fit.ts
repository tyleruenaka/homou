export const ALTS: Record<string, string> = {
  window: 'Light falling through a window', paper: 'Layers of colored paper', hills: 'Hills in the evening light', still: 'A bottle and a bowl of fruit', tools: 'Tools laid out in a row', storefront: 'A shop with a striped awning', table: 'A laid table seen from above',
  plant: 'A plant in a pot', stairs: 'Stairs in the sun', arch: 'A row of arches', house: 'A house with a tidy front garden', kitchen: 'A tidy kitchen', chair: 'An armchair and a lamp', street: 'A street with a row of houses', leaves: 'Leaves in many shades', roof: 'A roof with a chimney',
  coffee: 'A cup of coffee', mirror: 'A round mirror above a shelf', weights: 'A kettlebell and a dumbbell', columns: 'The front of a building with columns', desk: 'A desk with a notebook', stones: 'Smooth stones in water', sea: 'A boat in the evening', drape: 'Soft fabric falling in folds',
  city: 'The city in the evening', door: 'A front door between two small trees', garden: 'A garden with a path', frames: 'Pictures on a wall',
}
const FITS: [find: RegExp, pictures: string[]][] = [
  [/roof|gutter|siding|storm/, ['roof', 'house']], [/drain|leak|pipe|plumb|faucet|\btaps?\b|bath|shower/, ['mirror', 'kitchen']], [/emergenc|repair|fix|handyman|tool|heater|boiler|install/, ['tools']], [/electric|wiring|outlet|panel|light|lamp/, ['chair', 'tools']],
  [/clean|maid|wash|polish/, ['kitchen', 'window', 'mirror']], [/paint|wallpaper|drywall/, ['paper', 'frames', 'chair']], [/garden|lawn|tree|hedge|mow|yard|landscap|patio|plant/, ['garden', 'leaves', 'plant']], [/kitchen|cabinet/, ['kitchen']], [/window|door/, ['door', 'window']], [/floor|remodel|renovat|stair/, ['stairs', 'chair']],
  [/coffee|\btea\b|drink/, ['coffee']], [/menu|lunch|dinner|brunch|food|cater|takeout|bread|cake|pastr|bak|table|meal/, ['table', 'still', 'coffee', 'kitchen']], [/wedding|event|part(y|ies)/, ['table', 'arch']],
  [/hair|\bcuts?\b|beard|style|styling|highlight/, ['mirror', 'drape']], [/nail|facial|skin|massage|\bspa\b|lash|brow|wax|care\b/, ['stones', 'leaves', 'mirror']], [/class|training|gym|strength|fitness|yoga|workout/, ['weights']],
  [/\blaw|legal|contract|court|dispute|estates|notary/, ['columns', 'desk']], [/tax|account|payroll|bookkeep|plan|strateg|business|workshop|coach|consult/, ['desk']], [/photo|portrait|print|album|famil/, ['frames']], [/home|house|propert|rent/, ['house', 'street', 'door']], [/move|moving|haul|deliver/, ['street']],
]
const ANY = ['window', 'plant', 'leaves', 'arch', 'stones', 'hills', 'paper', 'desk']
export function pictureFor(words: string, used: Set<string>, liked: string[] = []): string {
  const fit = FITS.flatMap(([find, names]) => (find.test(words.toLowerCase()) ? names : [])), name = [...fit, ...liked, ...ANY, ...Object.keys(ALTS)].find(n => !used.has(n)) ?? fit[0] ?? ANY[0]
  used.add(name)
  return name
}
export const nameIn = (src = '') => /\/_homou\/pic\/([\w-]+)\.svg/.exec(src)?.[1]
export const standIn = (name: string, alt = ALTS[name]) => ({ src: `/_homou/pic/${name}.svg`, alt })
