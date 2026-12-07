/**
 * Excel rendering of the journal entries (exceljs). The file is made deterministic — same entries,
 * same bytes, same hash — by fixing the document dates and the ZIP entries' modification times.
 */
import ExcelJS from 'exceljs';
import { accounting } from '@hm/database';

/** DOS time / date of 1980-01-01 00:00 in the local and central ZIP headers (CRC unaffected). */
export function normalizeZipTimestamps(buf: Buffer): Buffer {
  const out = Buffer.from(buf);
  const DOS_DATE = (0 << 9) | (1 << 5) | 1;
  // End of central directory: last occurrence of its signature.
  let eocd = -1;
  for (let i = out.length - 22; i >= 0; i--)
    if (out.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) return out;
  const entries = out.readUInt16LE(eocd + 10);
  let p = out.readUInt32LE(eocd + 16);
  for (let k = 0; k < entries && out.readUInt32LE(p) === 0x02014b50; k++) {
    out.writeUInt16LE(0, p + 12);
    out.writeUInt16LE(DOS_DATE, p + 14);
    const local = out.readUInt32LE(p + 42);
    if (out.readUInt32LE(local) === 0x04034b50) {
      out.writeUInt16LE(0, local + 10);
      out.writeUInt16LE(DOS_DATE, local + 12);
    }
    p += 46 + out.readUInt16LE(p + 28) + out.readUInt16LE(p + 30) + out.readUInt16LE(p + 32);
  }
  return out;
}

export async function renderXlsx(
  entries: readonly accounting.Entry[],
  profile: accounting.ExportProfile,
  currency: string,
  meta: {
    title: string;
    date: string;
    balance: { account: string; name: string | null; aux: string; debit: bigint; credit: bigint }[];
  },
): Promise<Buffer> {
  const def = accounting.PROFILES[profile];
  const wb = new ExcelJS.Workbook();
  const stamp = new Date(`${meta.date}T00:00:00.000Z`);
  wb.created = stamp;
  wb.modified = stamp;
  wb.creator = 'Hotel management — export SYSCOHADA';
  wb.lastModifiedBy = wb.creator;
  wb.title = meta.title;
  const ws = wb.addWorksheet('Écritures', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.addRow(def.columns).font = { bold: true };
  const exp = accounting.currencyExponent(currency);
  const amountCols = new Set([6, 7]);
  for (const row of accounting.exportRows(entries, profile, currency))
    ws.addRow(
      row.map((c, i) => {
        if (!amountCols.has(i) || c === '') return c;
        // Amounts as numbers (minor units → units) so that the sheet sums them.
        const v = Number(c.replace(',', '.'));
        return Number.isFinite(v) ? v : c;
      }),
    );
  ws.columns.forEach((c, i) => {
    c.width = [8, 12, 15, 10, 14, 48, 14, 14, 18, 14][i] ?? 14;
    if (amountCols.has(i)) c.numFmt = exp ? `#,##0.${'0'.repeat(exp)}` : '#,##0';
  });
  const bs = wb.addWorksheet('Balance');
  bs.addRow(['Compte', 'Intitulé', 'Compte auxiliaire', 'Débit', 'Crédit', 'Solde']).font = {
    bold: true,
  };
  const unit = (v: bigint) => Number(v) / 10 ** exp;
  for (const r of meta.balance)
    bs.addRow([
      r.account,
      r.name ?? '',
      r.aux,
      unit(r.debit),
      unit(r.credit),
      unit(r.debit - r.credit),
    ]);
  bs.columns.forEach((c, i) => {
    c.width = [10, 48, 16, 16, 16, 16][i] ?? 14;
    if (i >= 3) c.numFmt = exp ? `#,##0.${'0'.repeat(exp)}` : '#,##0';
  });
  return normalizeZipTimestamps(Buffer.from(await wb.xlsx.writeBuffer()));
}
