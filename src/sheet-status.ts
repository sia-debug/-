import * as dotenv from 'dotenv';
dotenv.config();

import { getSheetClient, colLetter } from './sheets';
import { SHEET_COLS } from './types';

const SPREADSHEET_ID = process.env['SPREADSHEET_ID']!;
const SHEET_NAME = process.env['SHEET_NAME'] || '시트1';

(async () => {
  const client = await getSheetClient();
  const endCol = colLetter(SHEET_COLS.PROCESSED_AT);
  const range = `'${SHEET_NAME}'!A2:${endCol}1000`;

  const res = await client.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
  const rows = (res.data.values ?? []) as string[][];

  console.log(`\n총 ${rows.length}행 (헤더 제외)\n`);
  console.log('행번호 | 이름 | 상태 | 결과타입');
  console.log('-'.repeat(70));

  rows.forEach((row, i) => {
    const rowNum = i + 2;
    const name = (row[SHEET_COLS.NAME] ?? '').trim();
    const status = (row[SHEET_COLS.STATUS] ?? '').trim() || 'PENDING';
    const resultType = (row[SHEET_COLS.RESULT_TYPE] ?? '').trim();
    if (!name) return;
    console.log(`${String(rowNum).padStart(4)} | ${name.padEnd(8)} | ${status.padEnd(8)} | ${resultType}`);
  });
})();
