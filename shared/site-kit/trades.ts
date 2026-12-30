import type { SiteWish } from '../sites.ts'

export type Trade = { key: string; match: RegExp; template: string; offers: string[] }
const TRADES: Trade[] = [
  { key: 'plumbing', match: /\b(plumb|drain|water heater)/, template: 'home-services', offers: ['Leaks and repairs', 'Drain cleaning', 'Water heaters', 'Bathroom remodels', 'New pipes', 'Emergency calls'] },
  { key: 'electric', match: /\b(electric|wiring)/, template: 'home-services', offers: ['Repairs and safety checks', 'New outlets and switches', 'Lighting', 'Panel upgrades', 'Car chargers', 'Emergency calls'] },
  { key: 'heating', match: /\b(hvac|heating|cooling|air condition|furnace)/, template: 'home-services', offers: ['Air conditioning repair', 'Heating repair', 'New systems', 'Yearly check-ups', 'Duct cleaning', 'Emergency calls'] },
  { key: 'roofing', match: /\b(roof|gutter|siding)/, template: 'home-services', offers: ['Roof repair', 'New roofs', 'Roof inspections', 'Gutters', 'Storm damage', 'Siding'] },
  { key: 'cleaning', match: /\b(clean(?!.*(pool|drain|gutter))|maid|janitor)/, template: 'home-services', offers: ['Regular home cleaning', 'Deep cleaning', 'Moving in or out', 'Offices', 'Windows', 'After a renovation'] },
  { key: 'painting', match: /\b(paint(?!.*(portrait|canvas|oil)))/, template: 'home-services', offers: ['Interior painting', 'Exterior painting', 'Cabinets', 'Fences and decks', 'Wallpaper', 'Drywall repair'] },
  { key: 'garden', match: /\b(garden|landscap|lawn|trees?\b|yard)/, template: 'home-services', offers: ['Mowing and edging', 'Garden design', 'Planting', 'Tree trimming', 'Patios and paths', 'Seasonal clean-up'] },
  { key: 'building', match: /\b(handyman|repair|remodel|renovat|contractor|construction|build(er|ing)|carpent|floor|kitchens\b|window|fence|concrete|garage|solar|pool|pest|mov(ing|er)|haul|junk)/, template: 'home-services', offers: ['Small repairs', 'Kitchens and bathrooms', 'Floors and walls', 'Doors and windows', 'Outdoor work', 'Free estimates'] },
  { key: 'hair', match: /\b(hair|barber)/, template: 'salon', offers: ['Cuts', 'Color', 'Highlights', 'Styling for events', 'Treatments', 'Beard trims'] },
  { key: 'beauty', match: /\b(nail|lash|brow|beaut|makeup|wax|facial|skin|spas?\b|massage|salon|tattoo)/, template: 'salon', offers: ['Manicure and pedicure', 'Facials', 'Lashes and brows', 'Massage', 'Waxing', 'Gift cards'] },
  { key: 'bakery', match: /\b(bak(er|ing|es)|cake|pastr)/, template: 'restaurant', offers: ['Fresh bread', 'Cakes to order', 'Pastries', 'Coffee', 'Wedding cakes', 'Catering'] },
  { key: 'food', match: /\b(restaurant|cafe|café|coffee|food|cater|pizza|kitchen|bistro|grill|bar\b|taco|sushi|brunch|diner)/, template: 'restaurant', offers: ['Lunch and dinner', 'Brunch', 'Takeout', 'Private events', 'Catering', 'Drinks'] },
  { key: 'homes', match: /\b(real estate|realtor|propert(y|ies)|homes for|house(s)? for|mortgage|wholesal|rental|landlord)/, template: 'real-estate', offers: ['Buying a home', 'Selling a home', 'What your home is worth', 'Rentals', 'Investment properties', 'First-time buyers'] },
  { key: 'fitness', match: /\b(gym|fitness|yoga|pilates|personal train|crossfit|boxing|martial|dance|cycling)/, template: 'fitness', offers: ['Group classes', 'Personal training', 'Beginner course', 'Open gym', 'Nutrition coaching', 'Free first visit'] },
  { key: 'dentist', match: /\b(dent(ist|al)|orthodon)/, template: 'clinic', offers: ['Check-ups and cleaning', 'Fillings and crowns', 'Whitening', 'Aligners and braces', 'Implants', 'Emergencies'] },
  { key: 'clinic', match: /\b(clinic|doctor|physio|chiro|therap|medical|health|vet(s|erinar\w*)?\b|acupunct|counsel|psycho|nurs(e|ing)\b|care home|optom)/, template: 'clinic', offers: ['First visit', 'Check-ups', 'Treatment plans', 'Pain relief', 'Follow-up care', 'Online visits'] },
  { key: 'law', match: /\b(law|attorney|legal|notary|immigration)/, template: 'law', offers: ['First consultation', 'Contracts', 'Family law', 'Wills and estates', 'Business law', 'Disputes'] },
  { key: 'tax', match: /\b(account|tax(es)?\b|bookkeep|payroll|insur|financ)/, template: 'law', offers: ['Tax returns', 'Bookkeeping', 'Payroll', 'Starting a business', 'Tax planning', 'Yearly accounts'] },
  { key: 'photo', match: /\b(photo|film|video|portrait|artist|illustrat|design(er)?\b)/, template: 'photographer', offers: ['Weddings', 'Portraits', 'Families', 'Events', 'Products', 'Prints and albums'] },
  { key: 'advice', match: /\b(coach|consult|advis|market|agency|strateg|speak|teach|tutor|train|software|it\b|web|ai\b|automation|freelanc|recruit)/, template: 'consultant', offers: ['First conversation', 'One-on-one coaching', 'Workshops', 'Strategy and plan', 'Done for you', 'Monthly support'] },
]
const ANY = ['What people ask for most', 'A first visit or call', 'A bigger project', 'Something for regulars']
export const tradeOf = (about: string): Trade | null => TRADES.find(t => t.match.test(about.toLowerCase())) ?? null
export const tradeFor = ({ about, services, name }: Pick<SiteWish, 'about' | 'services' | 'name'>) => tradeOf(about) ?? tradeOf(services.join(' ')) ?? tradeOf(name)
export const tradeNamed = (key?: string | null): Trade | null => TRADES.find(t => t.key === key) ?? null
export const offersFor = (about: string) => tradeOf(about)?.offers ?? ANY
