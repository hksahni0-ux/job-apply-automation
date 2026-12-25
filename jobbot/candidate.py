"""Where the active user lives and may work: their home country, citizenships
and the countries they can work in without a visa. Screening, form answers and
cover letters read these instead of assuming one country.

Sources: profile.personal.country / city (the CV profile, or the web app's
Profile page) and facts: citizenships + authorized_countries (web app), or the
owner's answers.json work_authorization {citizenship, authorized_countries}.
"""
import re

from . import context

# Main cities (as job locations name them) and the region words a remote job
# open to that country might use. Countries not listed match on their name only.
CITIES = {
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
    "Czech Republic": "czechia|prague",
}
EU = {"Austria", "Belgium", "Bulgaria", "Croatia", "Cyprus", "Czech Republic", "Denmark", "Estonia", "Finland", "France",
      "Germany", "Greece", "Hungary", "Ireland", "Italy", "Latvia", "Lithuania", "Luxembourg", "Malta", "Netherlands",
      "Poland", "Portugal", "Romania", "Slovakia", "Slovenia", "Spain", "Sweden"}
EEA = EU | {"Iceland", "Liechtenstein", "Norway"}
APAC = {"India", "Singapore", "Australia", "New Zealand", "Japan", "Philippines", "Malaysia", "Indonesia", "Thailand",
        "Vietnam", "Pakistan", "Bangladesh", "Sri Lanka", "Nepal", "China", "Hong Kong", "Taiwan", "South Korea"}
AMERICAS = {"United States", "Canada", "Mexico", "Brazil", "Argentina", "Colombia", "Chile", "Peru", "Uruguay", "Costa Rica"}
EMEA = EEA | {"United Kingdom", "Switzerland", "Israel", "United Arab Emirates", "Saudi Arabia", "Egypt", "South Africa",
              "Nigeria", "Kenya", "Morocco", "Turkey", "Serbia", "Ukraine"}
GLOBAL_WORDS = "anywhere|worldwide|global|globally|international"

DEMONYMS = {"India": "Indian", "United States": "American", "United Kingdom": "British", "Ireland": "Irish", "Canada": "Canadian",
            "Germany": "German", "France": "French", "Netherlands": "Dutch", "Spain": "Spanish", "Portugal": "Portuguese",
            "Italy": "Italian", "Poland": "Polish", "Australia": "Australian", "New Zealand": "New Zealander",
            "Pakistan": "Pakistani", "Bangladesh": "Bangladeshi", "Sri Lanka": "Sri Lankan", "Nepal": "Nepalese",
            "Nigeria": "Nigerian", "Kenya": "Kenyan", "South Africa": "South African", "Philippines": "Filipino",
            "Brazil": "Brazilian", "Mexico": "Mexican", "Singapore": "Singaporean", "China": "Chinese", "Japan": "Japanese",
            "United Arab Emirates": "Emirati", "Egypt": "Egyptian", "Turkey": "Turkish", "Ukraine": "Ukrainian",
            "Sweden": "Swedish", "Switzerland": "Swiss", "Greece": "Greek", "Romania": "Romanian", "Israel": "Israeli"}

DIAL_CODES = {"1": "United States", "7": "Russia", "20": "Egypt", "27": "South Africa", "30": "Greece", "31": "Netherlands",
              "32": "Belgium", "33": "France", "34": "Spain", "36": "Hungary", "39": "Italy", "40": "Romania", "41": "Switzerland",
              "43": "Austria", "44": "United Kingdom", "45": "Denmark", "46": "Sweden", "47": "Norway", "48": "Poland",
              "49": "Germany", "52": "Mexico", "54": "Argentina", "55": "Brazil", "56": "Chile", "57": "Colombia",
              "60": "Malaysia", "61": "Australia", "62": "Indonesia", "63": "Philippines", "64": "New Zealand",
              "65": "Singapore", "66": "Thailand", "81": "Japan", "82": "South Korea", "84": "Vietnam", "86": "China",
              "90": "Turkey", "91": "India", "92": "Pakistan", "94": "Sri Lanka", "234": "Nigeria", "254": "Kenya",
              "351": "Portugal", "353": "Ireland", "358": "Finland", "380": "Ukraine", "420": "Czech Republic",
              "880": "Bangladesh", "971": "United Arab Emirates", "972": "Israel", "977": "Nepal"}


def _personal():
    return (context.profile() or {}).get("personal") or {}


def _facts():
    return context.facts() or {}


def home_country():
    return (_personal().get("country") or "").strip() or "India"


def home_city():
    return (_personal().get("city") or "").strip()


def citizenships():
    f = _facts()
    wa = f.get("work_authorization") if isinstance(f.get("work_authorization"), dict) else {}
    vals = f.get("citizenships") or wa.get("citizenships") or f.get("citizenship") or wa.get("citizenship") or []
    if isinstance(vals, str):
        vals = [v.strip() for v in vals.split(",") if v.strip()]
    return list(vals)


def work_countries():
    """Countries the candidate can work in without a visa: home, the ones they
    listed, their citizenships, and all of the EEA for an EU/EEA citizen (plus the
    UK-Ireland Common Travel Area)."""
    f = _facts()
    wa = f.get("work_authorization") if isinstance(f.get("work_authorization"), dict) else {}
    out = {home_country()} | set(f.get("authorized_countries") or wa.get("authorized_countries") or []) | set(citizenships())
    if out & EEA and set(citizenships()) & EEA:
        out |= EEA
    if {"Ireland", "United Kingdom"} & set(citizenships()):
        out |= {"Ireland", "United Kingdom"}
    return out


def _names(country):
    extra = CITIES.get(country, "")
    return re.escape(country.lower()) + (f"|{extra}" if extra else "")


def regions(country):
    return [name for name, members in (("apac|asia|asia[- ]pacific", APAC), ("emea|europe|european union|\\beu\\b", EMEA),
                                       ("americas|north america|latam|latin america", AMERICAS)) if country in members]


_RE = {}


def _compiled(key, pattern):
    if key not in _RE:
        _RE[key] = re.compile(rf"\b({pattern})\b", re.I)
    return _RE[key]


def home_ok():
    """A job location the candidate can take without a visa: one of their work
    countries (or its cities), a region containing their home, or anywhere."""
    countries = sorted(work_countries())
    parts = [_names(c) for c in countries] + regions(home_country()) + [GLOBAL_WORDS]
    return _compiled(("ok",) + tuple(countries), "|".join(parts))


def in_work_country(text):
    """True if `text` (a country or location) is one of the candidate's work countries."""
    countries = sorted(work_countries())
    return bool(text) and bool(_compiled(("in",) + tuple(countries), "|".join(_names(c) for c in countries)).search(text))


def the(country):
    """'the United Kingdom', 'India' -- for sentences."""
    return f"the {country}" if re.match(r"(united |netherlands|philippines|czech republic|bahamas|gambia|maldives)", country or "", re.I) else country


def demonym(country=None):
    c = country or home_country()
    return DEMONYMS.get(c, c)


def dial_country():
    """The country of the candidate's phone number (for forms' phone-country pickers)."""
    digits = re.sub(r"\D", "", _personal().get("phone") or "")
    if (_personal().get("phone") or "").strip().startswith("+"):
        for n in (3, 2, 1):
            if digits[:n] in DIAL_CODES:
                return DIAL_CODES[digits[:n]], digits[:n]
    return home_country(), next((k for k, v in DIAL_CODES.items() if v == home_country()), "")


def phone_national():
    """The phone number without its country code (for forms with a separate country picker)."""
    p = _personal()
    if p.get("phone_national"):
        return p["phone_national"]
    country, code = dial_country()
    digits = re.sub(r"\D", "", p.get("phone") or "")
    return digits[len(code):] if code and (p.get("phone") or "").strip().startswith("+") else digits


def describe():
    """One line for prompts: where the candidate lives and may work."""
    where = f"{home_city()}, {home_country()}" if home_city() else the(home_country())
    cit = ", ".join(citizenships()) or "not stated"
    others = sorted(work_countries() - {home_country()})
    return (f"lives in {where}; citizen of {cit}; can work without a visa in {home_country()}"
            + (f" and {', '.join(others)}" if others else ""))
