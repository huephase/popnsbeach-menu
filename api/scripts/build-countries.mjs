import { writeFileSync } from 'node:fs';
import { getCountries, getCountryCallingCode } from 'libphonenumber-js/max';

const UAE_MOBILE_PREFIXES = ['050', '052', '053', '054', '055', '056', '058'];
const SHORT_NAMES = new Map([
  ['AE', 'UAE'],
  ['GB', 'UK'],
  ['US', 'USA'],
]);
const names = new Intl.DisplayNames(['en'], { type: 'region' });

const rows = getCountries()
  .map((iso2) => ({
    iso2,
    name: names.of(iso2) ?? iso2,
    shortName: SHORT_NAMES.get(iso2) ?? null,
    dialCode: getCountryCallingCode(iso2),
    mobilePrefixes: iso2 === 'AE' ? UAE_MOBILE_PREFIXES : [],
  }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));

const body = rows
  .map(
    (row) =>
      `  { iso2: ${JSON.stringify(row.iso2)}, name: ${JSON.stringify(row.name)}, shortName: ${JSON.stringify(row.shortName)}, dialCode: ${JSON.stringify(row.dialCode)}, mobilePrefixes: ${JSON.stringify(row.mobilePrefixes)} },`,
  )
  .join('\n');

const output = `// Generated from libphonenumber-js metadata. Regenerate with: npm run build:countries
export interface CountrySeed {
  iso2: string;
  name: string;
  shortName: string | null;
  dialCode: string;
  mobilePrefixes: string[];
}

export const countries: CountrySeed[] = [
${body}
];
`;

writeFileSync(new URL('../src/migrations/data/countries.ts', import.meta.url), output);
console.log(`wrote ${rows.length} countries`);
