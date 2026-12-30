/**
 * The industry starter pack (Week 2 plan day 10; D18): the suggestions for the describing questions
 * when the AI cannot write them (unavailable, paused, or this user is rate-limited), so onboarding
 * never stops. Keyed by the Brain's `profile.industry` value; `other` when it is not answered yet.
 *
 * Draft wording, Raja to confirm: changing it needs no code (data, CLAUDE.md rule 7). Each
 * suggestion is a starting point the user taps and edits, so it is generic and true for most
 * businesses of the industry: no names, prices, places or claims.
 */
import type { AD_BUDGET_OPTIONS, INDUSTRY_OPTIONS } from './brain.js';

type IndustryValue = (typeof INDUSTRY_OPTIONS)[number]['value'];
/** The describing questions (ONBOARDING_QUESTIONS with `suggestions: true`). */
export type StarterPackQuestionId = 'description' | 'offerings' | 'differentiator' | 'customers';
export type StarterPack = Readonly<Record<StarterPackQuestionId, readonly string[]>>;

export const ONBOARDING_STARTER_PACK: Readonly<Record<IndustryValue, StarterPack>> = Object.freeze({
  clinic_health: {
    description: [
      'A neighbourhood clinic offering consultations, check-ups and follow-up care for the whole family.',
      'A specialist practice where patients get unhurried consultations and clear advice.',
      'A health care centre with experienced doctors, simple booking and care close to home.',
    ],
    offerings: [
      'General consultations, health check-ups and follow-up visits.',
      'Specialist consultations, diagnostic tests and treatment plans.',
      'Preventive health packages, vaccinations and home sample collection.',
    ],
    differentiator: [
      'Short waiting times and doctors who take time to explain.',
      'Experienced doctors and clean, modern facilities.',
      'Easy appointments by phone or WhatsApp and friendly staff.',
    ],
    customers: [
      'Families living nearby who want a trusted doctor.',
      'Working adults who need quick appointments around their schedule.',
      'Older patients who need regular check-ups and care.',
    ],
  },
  education: {
    description: [
      'A coaching centre that helps students understand their subjects and do well in exams.',
      'A training institute teaching practical skills with hands-on classes.',
      'Small-batch classes where every learner gets personal attention.',
    ],
    offerings: [
      'Classroom coaching, practice tests and doubt-clearing sessions.',
      'Online and offline courses with study material.',
      'One-to-one tutoring and exam preparation programmes.',
    ],
    differentiator: [
      'Small batches, so every student gets attention.',
      'Experienced teachers and a proven track record of results.',
      'Regular tests and progress updates for parents.',
    ],
    customers: [
      'School students and their parents.',
      'College students preparing for entrance or competitive exams.',
      'Working professionals who want to learn a new skill.',
    ],
  },
  real_estate: {
    description: [
      'A real estate firm helping people buy, sell and rent homes with confidence.',
      'A developer building quality homes in well-connected locations.',
      'Property advisers who guide buyers from the first visit to registration.',
    ],
    offerings: [
      'Apartments, villas and plots for sale.',
      'Rental homes and commercial spaces.',
      'Site visits, home loan help and paperwork support.',
    ],
    differentiator: [
      'Verified properties and clear, honest pricing.',
      'Help with every step, from site visit to registration.',
      'Good locations close to schools, offices and transport.',
    ],
    customers: [
      'Families looking for their first home.',
      'Investors looking for good returns on property.',
      'People moving to the city who need a place to rent.',
    ],
  },
  restaurant_food: {
    description: [
      'A restaurant serving fresh, tasty food in a friendly setting.',
      'A café where people meet over good coffee and snacks.',
      'A kitchen offering home-style meals for dine-in, takeaway and delivery.',
    ],
    offerings: [
      'Dine-in meals, takeaway and home delivery.',
      'Breakfast, lunch and dinner menus with daily specials.',
      'Catering and party orders.',
    ],
    differentiator: [
      'Fresh ingredients and recipes made in-house.',
      'Generous portions at fair prices.',
      'A welcoming place that families and friends enjoy.',
    ],
    customers: [
      'Families and friends eating out together.',
      'Office workers looking for a quick, good lunch.',
      'People ordering food home in the evening.',
    ],
  },
  retail_shop: {
    description: [
      'A shop offering a wide range of quality products at fair prices.',
      'A local store known for good service and products people trust.',
      'A store where customers find what they need in one place.',
    ],
    offerings: [
      'Everyday products for home and family.',
      'Branded and quality products in many sizes and styles.',
      'Home delivery and orders on WhatsApp.',
    ],
    differentiator: [
      'Good prices and genuine products.',
      'Helpful staff who know the products.',
      'A wide choice, so customers find what they need.',
    ],
    customers: [
      'Families living nearby who shop every week.',
      'People looking for good value on quality products.',
      'Regular customers who like personal service.',
    ],
  },
  beauty_wellness: {
    description: [
      'A salon offering hair, skin and beauty services in a relaxing space.',
      'A spa and wellness centre where people unwind and feel cared for.',
      'A fitness studio helping people get stronger and healthier.',
    ],
    offerings: [
      'Haircuts, styling, colouring and hair treatments.',
      'Facials, skin care, massages and spa therapies.',
      'Group classes, personal training and membership plans.',
    ],
    differentiator: [
      'Trained professionals and hygienic, quality products.',
      'A calm, welcoming space and personal attention.',
      'Results customers can see and flexible timings.',
    ],
    customers: [
      'Women and men who want to look and feel their best.',
      'Brides and families preparing for special occasions.',
      'Working professionals looking to stay fit and relax.',
    ],
  },
  home_services: {
    description: [
      'A home services company providing reliable repairs and maintenance.',
      'Trained professionals who come to your home on time and do the job right.',
      'A one-stop service for cleaning, repairs and installations at home.',
    ],
    offerings: [
      'Repairs, servicing and installation at home.',
      'Deep cleaning, pest control and maintenance.',
      'Annual maintenance plans for homes and offices.',
    ],
    differentiator: [
      'On-time visits and trained, verified staff.',
      'Clear prices told before the work starts.',
      'Quick service and a guarantee on the work.',
    ],
    customers: [
      'Families who need help with repairs at home.',
      'Busy working people who want reliable service.',
      'Offices and shops that need regular maintenance.',
    ],
  },
  professional_services: {
    description: [
      'A firm helping businesses and individuals with expert advice.',
      'Professionals offering clear, practical solutions to complex problems.',
      'A trusted adviser for growing businesses.',
    ],
    offerings: [
      'Consulting, advice and planning.',
      'Accounting, tax and compliance services.',
      'Legal, documentation and registration support.',
    ],
    differentiator: [
      'Experienced professionals who explain things simply.',
      'Timely work and transparent fees.',
      'Personal attention for every client.',
    ],
    customers: [
      'Small and growing businesses.',
      'Individuals who need expert help with paperwork or planning.',
      'Startups setting up for the first time.',
    ],
  },
  travel_hospitality: {
    description: [
      'A travel company planning comfortable, memorable trips.',
      'A hotel offering comfortable rooms and warm hospitality.',
      'A homestay where guests feel at home while they travel.',
    ],
    offerings: [
      'Holiday packages, tours and travel bookings.',
      'Rooms, meals and event spaces.',
      'Airport transfers, sightseeing and local experiences.',
    ],
    differentiator: [
      'Carefully planned trips and support throughout the journey.',
      'Clean, comfortable stays at good value.',
      'Friendly staff and a great location.',
    ],
    customers: [
      'Families planning holidays.',
      'Couples and groups of friends looking for getaways.',
      'Business travellers who need a comfortable stay.',
    ],
  },
  automotive: {
    description: [
      'A car and bike service centre offering reliable repairs and servicing.',
      'A vehicle dealership helping customers find the right car or bike.',
      'A workshop known for honest work and quick turnaround.',
    ],
    offerings: [
      'Servicing, repairs and spare parts.',
      'New and used vehicles with finance options.',
      'Car wash, detailing and accessories.',
    ],
    differentiator: [
      'Trained mechanics and genuine spare parts.',
      'Clear estimates before work starts.',
      'Pick-up and drop service and quick delivery.',
    ],
    customers: [
      'Car and bike owners who want reliable servicing.',
      'People buying their first vehicle.',
      'Businesses with vehicles that need regular maintenance.',
    ],
  },
  manufacturing_b2b: {
    description: [
      'A manufacturer supplying quality products to businesses.',
      'A supplier businesses rely on for consistent quality and on-time delivery.',
      'A company making products to the specifications our clients need.',
    ],
    offerings: [
      'Standard products in bulk quantities.',
      'Custom manufacturing to client specifications.',
      'Supply contracts with regular, scheduled delivery.',
    ],
    differentiator: [
      'Consistent quality checked at every step.',
      'Reliable delivery schedules.',
      'Competitive prices for bulk orders.',
    ],
    customers: [
      'Businesses that need a dependable supplier.',
      'Distributors and dealers.',
      'Companies that need custom-made products.',
    ],
  },
  ecommerce: {
    description: [
      'An online store delivering quality products to your door.',
      'A brand selling its own products online.',
      'An online shop with easy ordering and fast delivery.',
    ],
    offerings: [
      'Products for everyday use, ordered online.',
      'Our own range of products, made with care.',
      'Gift sets and combos for special occasions.',
    ],
    differentiator: [
      'Quality products and easy returns.',
      'Fast delivery and secure payment.',
      'Responsive customer support on WhatsApp.',
    ],
    customers: [
      'People who prefer to shop online.',
      'Young professionals looking for quality products.',
      'Gift buyers looking for something special.',
    ],
  },
  other: {
    description: [
      'A local business serving customers with care and quality.',
      'A business known for good service and fair prices.',
      'A team that helps customers get what they need, simply.',
    ],
    offerings: [
      'Our main products and services for customers nearby.',
      'Services tailored to what each customer needs.',
      'Quality products with helpful advice.',
    ],
    differentiator: [
      'Personal service and attention to detail.',
      'Good quality at a fair price.',
      'Years of experience and happy customers.',
    ],
    customers: [
      'People living and working nearby.',
      'Customers who value quality and good service.',
      'Families and small businesses.',
    ],
  },
});

/**
 * The monthly ad budget suggested for an industry (D42): our starting point, never the AI's guess and never what the
 * business spends. `other` has none. Draft values, Raja to confirm (data).
 */
export const ONBOARDING_BUDGET_STARTER: Readonly<
  Record<IndustryValue, (typeof AD_BUDGET_OPTIONS)[number]['value'] | null>
> = Object.freeze({
  clinic_health: '10k_25k',
  education: '25k_50k',
  real_estate: '25k_50k',
  restaurant_food: '10k_25k',
  retail_shop: '10k_25k',
  beauty_wellness: '10k_25k',
  home_services: '10k_25k',
  professional_services: '10k_25k',
  travel_hospitality: '25k_50k',
  automotive: '25k_50k',
  manufacturing_b2b: '25k_50k',
  ecommerce: '25k_50k',
  other: null,
});

/** The reason shown with it. Draft wording, Raja to confirm. */
export const ONBOARDING_BUDGET_REASON =
  'A starting point we suggest for your industry. You can change it any time.';
