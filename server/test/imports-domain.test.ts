/**
 * L21 — Import assistant, pure rules: CSV parsing (separators, encodings, BOM, quotes), XLSX,
 * column auto-mapping (FR / EN), cell validation (FR dates, integer XOF amounts, +228 phones),
 * templates, formula neutralisation. No database.
 */
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  applyMapping,
  cleanMapping,
  ENTITIES,
  IMPORT_ENTITIES,
  missingRequired,
  suggestMapping,
} from '../src/modules/imports/fields.js';
import { knownCodes, renderIssue } from '../src/modules/imports/messages.js';
import {
  parseAmount,
  parseBool,
  parseCount,
  parseDate,
  parseGender,
  parsePhone,
  parseQuantity,
} from '../src/modules/imports/normalize.js';
import {
  decodeText,
  detectDelimiter,
  parseCsv,
  parseCsvRecords,
  parseImportFile,
  parseXlsx,
} from '../src/modules/imports/parse.js';
import {
  buildTemplate,
  neutralise,
  templateRows,
  toCsv,
  toXlsx,
} from '../src/modules/imports/templates.js';

const utf8 = (s: string) => Buffer.from(s, 'utf8');
const latin1 = (s: string) => Buffer.from(s, 'latin1');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

describe('CSV parsing', () => {
  it('detects ; , tab and | separators', () => {
    for (const [sep, name] of [
      [';', 'semicolon'],
      [',', 'comma'],
      ['\t', 'tab'],
      ['|', 'pipe'],
    ] as const) {
      const p = parseCsv(utf8(`Nom${sep}Prénom${sep}Téléphone\nAgbodjan${sep}Kofi${sep}90123456\n`));
      expect(p.delimiter, name).toBe(sep);
      expect(p.headers, name).toEqual(['Nom', 'Prénom', 'Téléphone']);
      expect(p.rows[0]!.cells, name).toEqual(['Agbodjan', 'Kofi', '90123456']);
    }
  });

  it('is not fooled by a separator inside quotes', () => {
    const p = parseCsv(utf8('Nom;Adresse\n"Mensah; Ama";"Rue 1, Lomé"\n'));
    expect(p.delimiter).toBe(';');
    expect(p.rows[0]!.cells).toEqual(['Mensah; Ama', 'Rue 1, Lomé']);
  });

  it('handles escaped quotes, multi-line cells and CRLF', () => {
    const p = parseCsv(utf8('Nom;Notes\r\nKofi;"Il a dit ""bonjour""\r\nsur deux lignes"\r\nAma;ok\r\n'));
    expect(p.rows).toHaveLength(2);
    expect(p.rows[0]!.cells[1]).toBe('Il a dit "bonjour"\r\nsur deux lignes');
    expect(p.rows[1]!.cells).toEqual(['Ama', 'ok']);
    // Row numbers are the lines of the file (header = line 1).
    expect(p.rows.map((r) => r.rowNumber)).toEqual([2, 4]);
  });

  it('decodes UTF-8, UTF-8 with BOM, UTF-16 and Latin-1 (Windows-1252)', () => {
    const text = 'Nom;Prénom\nAgbodjan;Éloïse\n';
    const a = decodeText(utf8(text));
    expect(a.encoding).toBe('utf-8');
    expect(a.text).toBe(text);

    const b = decodeText(Buffer.concat([BOM, utf8(text)]));
    expect(b.encoding).toBe('utf-8-bom');
    expect(b.text).toBe(text);

    const c = decodeText(latin1(text));
    expect(c.encoding).toBe('windows-1252');
    expect(c.text).toBe(text);

    const d = decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    expect(d.encoding).toBe('utf-16le');
    expect(d.text).toBe(text);

    // The accents survive end to end.
    expect(parseCsv(latin1(text)).rows[0]!.cells).toEqual(['Agbodjan', 'Éloïse']);
  });

  it('removes the BOM from the first header', () => {
    const p = parseCsv(Buffer.concat([BOM, utf8('Nom;Prénom\nA;B\n')]));
    expect(p.headers[0]).toBe('Nom');
  });

  it('ignores blank lines and trailing separators', () => {
    const p = parseCsv(utf8('Nom;Prénom\n\nA;B\n\n;\nC;D\n'));
    expect(p.rows.map((r) => r.cells)).toEqual([
      ['A', 'B'],
      ['C', 'D'],
    ]);
  });

  it('refuses an empty file, a header without rows, duplicate headers and too many rows', () => {
    expect(() => parseCsv(Buffer.alloc(0))).toThrow();
    expect(() => parseCsv(utf8('Nom;Prénom\n'))).toThrow();
    expect(() => parseCsv(utf8('Nom;Nom\nA;B\n'))).toThrow();
    const big = `Nom\n${Array.from({ length: 11 }, (_, i) => `n${i}`).join('\n')}\n`;
    expect(() => parseCsv(utf8(big), { maxRows: 10, maxColumns: 60 })).toThrow();
    expect(() => parseCsv(Buffer.from([0x41, 0x00, 0x00, 0x42]))).toThrow();
  });

  it('detectDelimiter falls back to ; on a single column', () => {
    expect(detectDelimiter('Nom\nA\n')).toBe(';');
  });

  it('keeps the raw records with their line numbers', () => {
    const r = parseCsvRecords('a;b\n1;2\n', ';');
    expect(r).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['1', '2'] },
    ]);
  });
});

describe('XLSX parsing', () => {
  it('reads the first filled sheet, dates as ISO and text as is', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Vide');
    const ws = wb.addWorksheet('Clients');
    ws.addRow(['Nom', 'Prénom', 'Naissance', 'Téléphone']);
    ws.addRow(['Agbodjan', 'Kofi', new Date(Date.UTC(1985, 2, 14)), '90123456']);
    ws.addRow(['Mensah', 'Ama', '14/03/1990', 90123457]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const p = await parseXlsx(buf);
    expect(p.format).toBe('xlsx');
    expect(p.headers).toEqual(['Nom', 'Prénom', 'Naissance', 'Téléphone']);
    expect(p.rows[0]!.cells).toEqual(['Agbodjan', 'Kofi', '1985-03-14', '90123456']);
    expect(p.rows[1]!.cells).toEqual(['Mensah', 'Ama', '14/03/1990', '90123457']);
  });

  it('decides on the content, not on the extension', async () => {
    const buf = await toXlsx([['Nom'], ['A']], 'Feuille');
    expect((await parseImportFile(buf, 'clients.csv')).format).toBe('xlsx');
    await expect(parseImportFile(utf8('pas un zip'), 'x.xlsx')).rejects.toThrow();
    await expect(parseImportFile(utf8('a;b\n1;2\n'), 'old.xls')).rejects.toThrow();
  });

  it('refuses a corrupted workbook', async () => {
    const buf = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('garbage')]);
    await expect(parseXlsx(buf)).rejects.toThrow();
  });
});

describe('column auto-mapping', () => {
  const guests = ENTITIES.guests.fields;

  it('maps French and English headers, with or without accents and case', () => {
    const m = suggestMapping(guests, ['NOM', 'prenoms', 'Tel', 'E-mail', 'Date naissance', 'Nationalite']);
    expect(m).toMatchObject({
      lastName: 'NOM',
      firstName: 'prenoms',
      phone: 'Tel',
      email: 'E-mail',
      birthDate: 'Date naissance',
      nationality: 'Nationalite',
    });
    const en = suggestMapping(guests, ['Last name', 'First name', 'Mobile', 'Email', 'Birth date']);
    expect(en).toMatchObject({
      lastName: 'Last name',
      firstName: 'First name',
      phone: 'Mobile',
      email: 'Email',
      birthDate: 'Birth date',
    });
  });

  it('never feeds two fields from the same column and leaves unknown columns alone', () => {
    const m = suggestMapping(guests, ['Nom', 'Colonne inconnue', 'Prénom']);
    const used = Object.values(m);
    expect(new Set(used).size).toBe(used.length);
    expect(used).not.toContain('Colonne inconnue');
  });

  it('maps the exact template headers of every type (round trip)', () => {
    for (const entity of IMPORT_ENTITIES) {
      for (const locale of ['fr', 'en'] as const) {
        const headers = templateRows(entity, locale)[0]!;
        const m = suggestMapping(ENTITIES[entity].fields, headers);
        for (const f of ENTITIES[entity].fields) expect(m[f.key], `${entity}.${f.key}.${locale}`).toBe(f[locale]);
        expect(missingRequired(entity, m)).toEqual([]);
      }
    }
  });

  it('reports the required fields still unmapped', () => {
    expect(missingRequired('guests', { lastName: 'Nom' })).toEqual(['firstName']);
  });

  it('cleans a saved mapping against the columns of a new file', () => {
    const c = cleanMapping('guests', ['Nom', 'Prénom'], {
      lastName: 'nom',
      firstName: 'Prénom',
      phone: 'Tel',
      bogus: 'Nom',
    });
    expect(c.mapping).toEqual({ lastName: 'Nom', firstName: 'Prénom' });
    expect(c.missingHeaders).toEqual(['Tel']);
    expect(c.unknownFields).toEqual(['bogus']);
  });

  it('applies a mapping to a row', () => {
    expect(applyMapping(['Nom', 'Prénom'], [' Agbodjan ', 'Kofi'], { lastName: 'Nom', firstName: 'Prénom' })).toEqual({
      lastName: 'Agbodjan',
      firstName: 'Kofi',
    });
  });
});

describe('cell validation', () => {
  it('accepts French dates and refuses impossible or ambiguous ones', () => {
    expect(parseDate('14/03/2027')).toEqual({ ok: true, value: '2027-03-14' });
    expect(parseDate('1/3/2027')).toEqual({ ok: true, value: '2027-03-01' });
    expect(parseDate('2027-03-14')).toEqual({ ok: true, value: '2027-03-14' });
    expect(parseDate('29/02/2028')).toEqual({ ok: true, value: '2028-02-29' });
    for (const bad of ['29/02/2027', '31/04/2027', '32/01/2027', '13/13/2027', '14/03/27', 'demain', '03-14-2027'])
      expect(parseDate(bad), bad).toMatchObject({ ok: false });
  });

  it('accepts whole XOF amounts only', () => {
    expect(parseAmount('45000')).toEqual({ ok: true, value: 45_000 });
    expect(parseAmount('45 000')).toEqual({ ok: true, value: 45_000 });
    expect(parseAmount('45.000')).toEqual({ ok: true, value: 45_000 });
    expect(parseAmount('1 250 000 FCFA')).toEqual({ ok: true, value: 1_250_000 });
    expect(parseAmount('45000,00')).toEqual({ ok: true, value: 45_000 });
    expect(parseAmount('45 000 F CFA')).toEqual({ ok: true, value: 45_000 });
    expect(parseAmount('45000,50')).toMatchObject({ ok: false, code: 'AMOUNT_DECIMAL' });
    expect(parseAmount('45000.5')).toMatchObject({ ok: false, code: 'AMOUNT_DECIMAL' });
    expect(parseAmount('-100')).toMatchObject({ ok: false, code: 'AMOUNT_NEGATIVE' });
    expect(parseAmount('0')).toMatchObject({ ok: false, code: 'AMOUNT_ZERO' });
    expect(parseAmount('0', { allowZero: true })).toEqual({ ok: true, value: 0 });
    expect(parseAmount('beaucoup')).toMatchObject({ ok: false, code: 'AMOUNT_INVALID' });
  });

  it('normalises Togolese phone numbers to +228XXXXXXXX', () => {
    for (const raw of ['90 12 34 56', '90123456', '+228 90 12 34 56', '00228 90123456', '228 90123456', '(90) 12-34-56'])
      expect(parsePhone(raw), raw).toMatchObject({ ok: true, value: '+22890123456' });
    expect(parsePhone('+33 6 12 34 56 78')).toMatchObject({ ok: true, value: '+33612345678' });
    expect(parsePhone('12345')).toMatchObject({ ok: false, code: 'PHONE_INVALID' });
    expect(parsePhone('90 12 34 5x')).toMatchObject({ ok: false, code: 'PHONE_INVALID' });
    // Unusual prefix: accepted with a warning.
    expect(parsePhone('40123456')).toMatchObject({ ok: true, value: '+22840123456', warning: 'PHONE_PREFIX' });
  });

  it('parses counts, quantities, booleans and genders', () => {
    expect(parseCount('2')).toEqual({ ok: true, value: 2 });
    expect(parseCount('2.5')).toMatchObject({ ok: false });
    expect(parseCount('-1')).toMatchObject({ ok: false });
    expect(parseQuantity('2,5')).toEqual({ ok: true, value: 2.5 });
    expect(parseQuantity('0.250')).toEqual({ ok: true, value: 0.25 });
    expect(parseQuantity('1,2345')).toMatchObject({ ok: false });
    expect(parseBool('Oui')).toEqual({ ok: true, value: true });
    expect(parseBool('non')).toEqual({ ok: true, value: false });
    expect(parseBool('peut-être')).toMatchObject({ ok: false });
    expect(parseGender('Madame')).toMatchObject({ ok: true });
  });

  it('has a French and an English message for every code', () => {
    for (const code of knownCodes()) {
      const params = { message: 'detail', value: 'v', first: 2, min: 1, max: 9, date: 'd' };
      expect(renderIssue({ field: null, code, params }, 'fr').length, code).toBeGreaterThan(3);
      expect(renderIssue({ field: null, code, params }, 'en').length, code).toBeGreaterThan(3);
    }
    expect(renderIssue({ field: 'x', code: 'SERVICE_ERROR', params: { message: 'Boom' } }, 'fr')).toBe('Boom');
  });
});

describe('templates', () => {
  it('has a CSV and an XLSX template per type: FR headers and one Togolese example row', async () => {
    for (const entity of IMPORT_ENTITIES) {
      const rows = templateRows(entity, 'fr');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(ENTITIES[entity].fields.map((f) => f.fr));

      const csv = await buildTemplate(entity, 'csv', 'fr');
      expect(csv.fileName).toMatch(/^modele-import-.*\.csv$/);
      expect(csv.body.subarray(0, 3).equals(BOM)).toBe(true);
      const parsed = parseCsv(csv.body as Buffer);
      expect(parsed.headers).toEqual(rows[0]);
      expect(parsed.rows[0]!.cells).toEqual(rows[1]);

      const xlsx = await buildTemplate(entity, 'xlsx', 'en');
      expect(xlsx.fileName).toMatch(/^import-template-.*\.xlsx$/);
      const px = await parseXlsx(xlsx.body as Buffer);
      expect(px.headers).toEqual(templateRows(entity, 'en')[0]);
    }
    // The example row of the guests is Togolese.
    expect(templateRows('guests', 'fr')[1]).toContain('90 12 34 56');
  });

  it('the example rows pass the cell normalisers they illustrate', () => {
    for (const entity of IMPORT_ENTITIES) {
      for (const f of ENTITIES[entity].fields) {
        if (f.kind === 'amount') expect(parseAmount(f.example, { allowZero: true }), `${entity}.${f.key}`).toMatchObject({ ok: true });
        if (f.kind === 'date') expect(parseDate(f.example), `${entity}.${f.key}`).toMatchObject({ ok: true });
        if (f.kind === 'phone') expect(parsePhone(f.example), `${entity}.${f.key}`).toMatchObject({ ok: true });
      }
    }
  });

  it('neutralises formulas in generated cells', () => {
    for (const bad of ['=1+1', '+cmd|calc', '-cmd', '@SUM(A1)', '\tx', '\rx'])
      expect(neutralise(bad).startsWith("'"), bad).toBe(true);
    // Signed numbers and international phone numbers are not formulas.
    for (const ok of ['+22890123456', '-2', '+33 6 12 34 56 78']) expect(neutralise(ok), ok).toBe(ok);
    expect(neutralise('Agbodjan')).toBe('Agbodjan');
    const csv = toCsv([['a'], ['=cmd|calc']]).toString('utf8');
    expect(csv).toContain("'=cmd|calc");
  });
});
