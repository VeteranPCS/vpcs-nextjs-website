import geography from '@/content/_data/installation-geography.json';

// These reference locations are Census places. A duty station may span several cities.
// Never replace them with gate coordinates or report-to locations.
export const MAP_EDITION = 'places-2026-12-28';
export const MAP_REVIEW_DATE = '2026-12-28';
export const CENSUS_BOUNDARIES = 'https://www.census.gov/geographies/mapping-files/2024/geo/carto-boundary-file.html';
export const CENSUS_PLACES = 'https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html';
const ga = 'https://installations.militaryonesource.mil/state/GA/state-installations';
const ca = 'https://militarycouncil.ca.gov/s_californiamilitarybases/';
const inGuard = 'https://www.in.gov/indiana-national-guard/visitor-information/maps-and-directions';
const inAir = 'https://www.in.gov/indiana-national-guard/indiana-air-national-guard/';

export type Region = 'North' | 'Central' | 'South' | 'Coast';

type Location = {
  id: string;
  name: string;
  service: string;
  city: string;
  region: Region;
  geoid: string;
  // Numbered labels are offset to keep adjacent targets separate. Dots stay at place points.
  label: [number, number];
  source: string;
  guide?: string;
};

type State = {
  name: string;
  fips: keyof typeof geography;
  locations: Location[];
};

const states: Record<string, State> = {
  georgia: {
    name: 'Georgia',
    fips: '13',
    locations: [
      { id: 'dobbins-arb', name: 'Dobbins Air Reserve Base', service: 'Air Force Reserve', city: 'Marietta', region: 'North', geoid: '1349756', label: [74, 65], source: 'https://www.afrc.af.mil/dobbins/', guide: 'air-force-bases-in-georgia' },
      { id: 'fort-gordon', name: 'Fort Gordon', service: 'Army', city: 'Augusta', region: 'Central', geoid: '1304204', label: [242, 98], source: ga, guide: 'pcs-to-fort-gordon' },
      { id: 'fort-benning', name: 'Fort Benning', service: 'Army', city: 'Columbus', region: 'Central', geoid: '1319000', label: [53, 150], source: ga, guide: 'pcs-to-fort-benning-2026-guide' },
      { id: 'robins-afb', name: 'Robins Air Force Base', service: 'Air Force', city: 'Warner Robins', region: 'Central', geoid: '1380508', label: [158, 139], source: ga, guide: 'pcs-to-robins-afb-warner-robins-2026-guide' },
      { id: 'hunter-aaf', name: 'Hunter Army Airfield', service: 'Army', city: 'Savannah', region: 'Coast', geoid: '1369000', label: [282, 174], source: 'https://home.army.mil/stewart/about/Garrison/hunter-army-airfield', guide: 'pcs-to-fort-stewart-hunter-aaf-2026-guide' },
      { id: 'fort-stewart', name: 'Fort Stewart', service: 'Army', city: 'Hinesville', region: 'Coast', geoid: '1338964', label: [207, 191], source: 'https://home.army.mil/stewart/', guide: 'pcs-to-fort-stewart-hunter-aaf-2026-guide' },
      { id: 'kings-bay', name: 'Naval Submarine Base Kings Bay', service: 'Navy', city: 'St. Marys', region: 'Coast', geoid: '1367984', label: [267, 248], source: ga, guide: 'pcs-to-naval-submarine-base-kings-bay-2026-guide' },
      { id: 'mclb-albany', name: 'Marine Corps Logistics Base Albany', service: 'Marine Corps', city: 'Albany', region: 'South', geoid: '1301052', label: [83, 215], source: 'https://installations.militaryonesource.mil/military-installation/marine-corps-logistics-base-albany' },
      { id: 'moody-afb', name: 'Moody Air Force Base', service: 'Air Force', city: 'Valdosta', region: 'South', geoid: '1378800', label: [174, 235], source: ga, guide: 'pcs-to-moody-afb-valdosta-2026-guide' },
    ],
  },
  indiana: {
    name: 'Indiana',
    fips: '18',
    locations: [
      { id: 'station-michigan-city', name: 'Coast Guard Station Michigan City', service: 'Coast Guard', city: 'Michigan City', region: 'North', geoid: '1848798', label: [107, 46], source: 'https://www.atlanticarea.uscg.mil/Our-Organization/Great-Lakes-District/Units/Sector-Lake-Michigan/Units/Michigan-City/' },
      { id: 'fort-wayne-ang', name: 'Fort Wayne Air National Guard Base', service: 'Air National Guard', city: 'Fort Wayne', region: 'North', geoid: '1825000', label: [255, 58], source: inAir },
      { id: 'grissom-arb', name: 'Grissom Air Reserve Base', service: 'Air Force Reserve', city: 'Peru', region: 'North', geoid: '1859328', label: [149, 83], source: 'https://www.miamicountyin.gov/623/Grissom-Air-Reserve-Base' },
      { id: 'stout-field', name: 'Stout Field', service: 'Army National Guard', city: 'Indianapolis', region: 'Central', geoid: '1836003', label: [149, 136], source: inGuard },
      { id: 'hulman-field', name: 'Hulman Field', service: 'Air National Guard', city: 'Terre Haute', region: 'Central', geoid: '1875428', label: [81, 169], source: inAir },
      { id: 'camp-atterbury', name: 'Camp Atterbury', service: 'Army National Guard', city: 'Edinburgh', region: 'Central', geoid: '1820404', label: [217, 163], source: inGuard },
      { id: 'muscatatuck', name: 'Muscatatuck Training Center', service: 'Army National Guard', city: 'Butlerville', region: 'South', geoid: '1809622', label: [236, 224], source: inGuard },
      { id: 'navwepsta-crane', name: 'Naval Weapons Station Crane', service: 'Navy', city: 'Crane', region: 'South', geoid: '1815652', label: [110, 239], source: 'https://cnrma.cnic.navy.mil/Installations/NAVWEPSTA-Crane/' },
    ],
  },
  california: {
    name: 'California',
    fips: '06',
    locations: [
      { id: 'beale-afb', name: 'Beale Air Force Base', service: 'Air Force', city: 'Marysville', region: 'North', geoid: '0646170', label: [138, 87], source: ca, guide: 'pcs-to-beale-afb-2026-guide' },
      { id: 'travis-afb', name: 'Travis Air Force Base', service: 'Air Force', city: 'Fairfield', region: 'North', geoid: '0623182', label: [65, 123], source: ca, guide: 'pcs-to-travis-afb-fairfield-2026-guide' },
      { id: 'presidio-monterey', name: 'Presidio of Monterey', service: 'Army', city: 'Monterey', region: 'Central', geoid: '0648872', label: [69, 190], source: ca, guide: 'pcs-to-presidio-of-monterey-dli-2026-guide' },
      { id: 'nas-lemoore', name: 'Naval Air Station Lemoore', service: 'Navy', city: 'Lemoore', region: 'Central', geoid: '0641152', label: [169, 158], source: ca, guide: 'pcs-to-nas-lemoore-2026-guide' },
      { id: 'edwards-afb', name: 'Edwards Air Force Base', service: 'Air Force', city: 'Rosamond', region: 'South', geoid: '0662826', label: [149, 217], source: ca, guide: 'pcs-to-edwards-afb-2026-guide' },
      { id: 'fort-irwin', name: 'Fort Irwin', service: 'Army', city: 'Barstow', region: 'South', geoid: '0604030', label: [235, 202], source: ca, guide: 'pcs-to-fort-irwin-2026-guide' },
      { id: 'camp-pendleton', name: 'Camp Pendleton', service: 'Marine Corps', city: 'Oceanside', region: 'South', geoid: '0653322', label: [165, 272], source: ca, guide: 'pcs-to-mcb-camp-pendleton-2026-guide' },
      { id: 'naval-base-san-diego', name: 'Naval Base San Diego', service: 'Navy', city: 'San Diego', region: 'South', geoid: '0666000', label: [242, 282], source: ca, guide: 'pcs-to-san-diego-naval-bases-2026-guide' },
    ],
  },
};

export function installationMap(state: string) {
  const entry = Object.hasOwn(states, state) && states[state];
  if (!entry) throw new Error(`No reviewed installation map for ${state}`);
  const { path, places } = geography[entry.fips];
  const points: Record<string, { x: number; y: number; locality: string }> = places;
  const locations = entry.locations.map((location, i) => ({
    ...location,
    number: i + 1,
    point: points[location.geoid],
    href: location.guide ? `/blog/${location.guide}` : location.source,
  }));
  return { name: entry.name, locations, path };
}

export function mapMarkdown(state: string, baseUrl: string) {
  const { name, locations } = installationMap(state);
  return [
    `**Selected installations in ${name} by nearby community**`,
    '',
    'Points show nearby communities. Use official directions for arrival.',
    '',
    ...locations.map(({ city, region, service, name, guide, source }) =>
      `- ${region} · ${city} · ${service} · [${name}](${source})` +
      (guide ? ` · [PCS guide](${baseUrl}/blog/${guide})` : '')),
    '',
    `Map data from the U.S. Census Bureau [2024 boundaries](${CENSUS_BOUNDARIES}) and [2025 places](${CENSUS_PLACES}).`,
  ].join('\n');
}
