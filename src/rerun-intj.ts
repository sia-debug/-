import * as dotenv from 'dotenv';
dotenv.config();

import * as path from 'path';
import { getSheetClient, colLetter, updateRowSuccess, updateRowFailed } from './sheets';
import { SHEET_COLS } from './types';
import { runTest } from './runner';

const SPREADSHEET_ID = process.env['SPREADSHEET_ID']!;
const SHEET_NAME = process.env['SHEET_NAME'] || '시트1';

(async () => {
  const client = await getSheetClient();
  const endCol = colLetter(SHEET_COLS.PROCESSED_AT);
  const range = `'${SHEET_NAME}'!A2:${endCol}1000`;

  const res = await client.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
  const rows = (res.data.values ?? []) as string[][];

  const targets = rows
    .map((row, i) => ({
      rowNum:     i + 2,
      name:       (row[SHEET_COLS.NAME] ?? '').trim(),
      resultType: (row[SHEET_COLS.RESULT_TYPE] ?? '').trim(),
      answers:    row.slice(SHEET_COLS.ANSWERS_START, SHEET_COLS.ANSWERS_END + 1).map(v => {
        const n = parseInt(v, 10);
        return isNaN(n) ? 4 : Math.min(7, Math.max(1, n));
      }),
    }))
    .filter(r => r.name && r.resultType.includes('건축가'));

  if (targets.length === 0) {
    console.log('✅ 건축가 행 없음. 이미 모두 전략가로 처리됨!');
    return;
  }

  console.log(`\n🔄 건축가 → 전략가 재처리 대상: ${targets.length}건\n`);

  const screenshotDir = path.join(__dirname, '..', 'screenshots-rerun');

  for (const { rowNum, name, answers } of targets) {
    console.log(`▶ 행 ${rowNum} (${name}) 재처리 중...`);
    try {
      const result = await runTest(answers, screenshotDir, `${rowNum}_${name}`);
      await updateRowSuccess(client, SPREADSHEET_ID, rowNum, result.resultType, result.resultTraits, result.resultUrl, SHEET_NAME);
      console.log(`  ✅ → ${result.resultType}`);
    } catch (err) {
      await updateRowFailed(client, SPREADSHEET_ID, rowNum, SHEET_NAME);
      console.error(`  ❌ 실패:`, err);
    }
  }

  console.log('\n✅ 재처리 완료!');
})();
