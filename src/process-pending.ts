import * as dotenv from 'dotenv';
dotenv.config();

import { getSheetClient, colLetter } from './sheets';
import { SHEET_COLS } from './types';
import * as http from 'http';

const SPREADSHEET_ID = process.env['SPREADSHEET_ID']!;
const SHEET_NAME = process.env['SHEET_NAME'] || '시트1';
const PORT = parseInt(process.env['PORT'] ?? '8080', 10);

function callProcess(rowNumber: number): Promise<void> {
  return new Promise((resolve) => {
    const body = JSON.stringify({ spreadsheetId: SPREADSHEET_ID, sheetName: SHEET_NAME, rowNumber });
    const req = http.request({ hostname: 'localhost', port: PORT, path: '/process', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        const result = JSON.parse(data);
        if (result.success) {
          console.log(`✅ 행 ${rowNumber} → ${result.resultType}`);
        } else {
          console.log(`❌ 행 ${rowNumber} 실패: ${result.error}`);
        }
        resolve();
      });
    });
    req.on('error', (e) => { console.log(`❌ 행 ${rowNumber} 연결오류: ${e.message}`); resolve(); });
    req.write(body);
    req.end();
  });
}

(async () => {
  const client = await getSheetClient();
  const range = `'${SHEET_NAME}'!A2:${colLetter(SHEET_COLS.STATUS)}1000`;
  const res = await client.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
  const rows = (res.data.values ?? []) as string[][];

  const pending = rows
    .map((row, i) => ({ rowNum: i + 2, name: (row[SHEET_COLS.NAME] ?? '').trim(), status: (row[SHEET_COLS.STATUS] ?? '').trim() }))
    .filter(r => r.name && (!r.status || r.status === 'PENDING' || r.status === 'FAILED'));

  if (pending.length === 0) {
    console.log('✅ PENDING 행 없음. 모두 처리 완료!');
    return;
  }

  console.log(`\n🔄 PENDING ${pending.length}건 처리 시작:\n`);
  for (const { rowNum, name } of pending) {
    console.log(`▶ 행 ${rowNum} (${name}) 처리 중...`);
    await callProcess(rowNum);
  }
  console.log('\n✅ 전체 처리 완료!');
})();
