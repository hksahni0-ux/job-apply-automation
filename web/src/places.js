// Which places a job is in, read from its posting's location: the country names, the
// main cities (the same table as jobbot/candidate.py CITIES) and the region words
// postings use. Used by the Applications list's Country filter.
import { COUNTRIES } from './countries.js';

// Main cities per country, as job locations name them (keep in step with jobbot/candidate.py).
const CITIES = {
  "India": "bangalore|bengaluru|delhi|new delhi|ncr|gurgaon|gurugram|noida|hyderabad|pune|mumbai|chennai|kolkata|ahmedabad|jaipur|kochi|chandigarh|indore",
  "United States": "usa|u\\.s\\.a?|new york|nyc|san francisco|sf bay area|bay area|seattle|austin|boston|chicago|los angeles|denver|atlanta|miami|washington,? d\\.?c\\.?|dallas|houston|san diego|san jose|portland|philadelphia|phoenix|salt lake city|raleigh",
  "United Kingdom": "uk|u\\.k\\.|britain|great britain|england|scotland|wales|northern ireland|london|manchester|edinburgh|glasgow|bristol|birmingham|leeds|cambridge|oxford|belfast|southampton",
  "Ireland": "dublin|cork|galway|limerick",
  "Canada": "toronto|vancouver|montreal|ottawa|calgary|waterloo|edmonton",
  "Germany": "berlin|munich|münchen|hamburg|frankfurt|cologne|köln|stuttgart|düsseldorf|dusseldorf|dach",
  "France": "paris|lyon|toulouse|nantes|lille|marseille",
  "Netherlands": "amsterdam|rotterdam|utrecht|the hague|eindhoven|holland",
  "Spain": "madrid|barcelona|valencia|seville|malaga|málaga",
  "Portugal": "lisbon|lisboa|porto",
  "Italy": "milan|milano|rome|roma|turin|torino",
  "Poland": "warsaw|warszawa|krakow|kraków|wroclaw|wrocław|gdansk|gdańsk",
  "Sweden": "stockholm|gothenburg|göteborg|malmö|malmo",
  "Switzerland": "zurich|zürich|geneva|genève|basel|lausanne|zug",
  "Australia": "sydney|melbourne|brisbane|perth|adelaide|canberra",
  "New Zealand": "auckland|wellington|christchurch",
  "Singapore": "",
  "United Arab Emirates": "uae|dubai|abu dhabi",
  "Japan": "tokyo|osaka",
  "Brazil": "são paulo|sao paulo|rio de janeiro",
  "Mexico": "mexico city|ciudad de m[eé]xico|guadalajara|monterrey",
  "Philippines": "manila|cebu",
  "Pakistan": "karachi|lahore|islamabad",
  "Nigeria": "lagos|abuja",
  "Kenya": "nairobi",
  "South Africa": "cape town|johannesburg",
  "Israel": "tel aviv|jerusalem|haifa",
  "Denmark": "copenhagen",
  "Norway": "oslo",
  "Finland": "helsinki",
  "Austria": "vienna|wien",
  "Belgium": "brussels|antwerp",
  "Czech Republic": "czechia|prague"
};
// Names that are also places elsewhere (US states, first names) are matched only through cities.
const AMBIGUOUS = new Set(['Georgia', 'Jordan', 'Chad', 'Dominica', 'Guinea']);
export const REGIONS = [
  ['Worldwide', 'anywhere|worldwide|global|globally'], ['Europe', 'europe|european'], ['EMEA', 'emea'],
  ['APAC', 'apac|asia[ -]pacific'], ['Americas', 'americas|north america'], ['Latin America', 'latam|latin america'],
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = [
  ...COUNTRIES.map((c) => [c, [AMBIGUOUS.has(c) ? '' : esc(c.toLowerCase()), CITIES[c] || ''].filter(Boolean).join('|')]),
  ...Object.keys(CITIES).filter((c) => !COUNTRIES.includes(c)).map((c) => [c, [esc(c.toLowerCase()), CITIES[c]].filter(Boolean).join('|')]),
].filter(([, p]) => p);

// SQL: a text[] of the places named in expr (a SQL text expression), or {unknown} when none is.
export function placesSql(expr) {
  const lit = (s) => `'${s.replace(/'/g, "''")}'`;
  const hits = [...PATTERNS, ...REGIONS].map(([name, p]) => `case when ${expr} ~* ${lit(`\\m(${p})\\M`)} then ${lit(name)} end`);
  return `coalesce(nullif(array_remove(array[${hits.join(', ')}], null), '{}'), array['unknown'])`;
}

export const placeLabel = (id) => (id === 'unknown' ? 'Remote, no country named' : id);
export const isRegion = (id) => REGIONS.some(([r]) => r === id);
