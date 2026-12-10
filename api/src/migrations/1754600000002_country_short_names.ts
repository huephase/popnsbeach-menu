import type { MigrationBuilder } from 'node-pg-migrate';
import { countries } from './data/countries.js';

export const up = (pgm: MigrationBuilder): void => {
  pgm.sql(`
    ALTER TABLE contact_countries
      ADD COLUMN short_name text
      CHECK (short_name IS NULL OR char_length(short_name) BETWEEN 1 AND 40);
  `);

  for (const country of countries) {
    if (country.shortName === null) {
      continue;
    }
    const shortName = country.shortName.replace(/'/g, "''");
    pgm.sql(
      `UPDATE contact_countries SET short_name = '${shortName}', updated_at = now() WHERE iso2 = '${country.iso2}'`,
    );
  }
};

export const down = (pgm: MigrationBuilder): void => {
  pgm.sql('ALTER TABLE contact_countries DROP COLUMN short_name;');
};
