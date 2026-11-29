import { getSheetClient, colLetter, updateRowStatus } from './sheets';
import { SHEET_COLS } from './types';
import { runTest } from './runner';
import { updateRowSuccess, updateRowFailed } from './sheets';
import { logger } from './logger';
import { notifyResult } from './notify';

const SPREADSHEET_ID  = process.env['SPREADSHEET_ID'] ?? '';
const SHEET_NAME      = process.env['SHEET_NAME'] || undefined;
const SCREENSHOT_DIR  = process.env['SCREENSHOT_DIR'] ?? './screenshots';
const HEADLESS        = process.env['HEADLESS'] !== 'false';
const POLL_ACTIVE_MS  = 1 * 60 * 1000;  // 업무시간 : 1분
const POLL_IDLE_MS    = 30 * 60 * 1000; // 비업무시간: 30분

/** 평일 09:00~19:00 KST 이면 true */
function isBusinessHours(): boolean {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
  const day = now.getDay();   // 0=일, 6=토
  const hour = now.getHours();
  return day >= 1 && day <= 5 && hour >= 10 && hour < 21;
}

async function processPendingRows(): Promise<void> {
  if (!SPREADSHEET_ID) return;

  let client;
  try {
    client = await getSheetClient();
  } catch {
    logger.warn('[Poller] Sheets 클라이언트 초기화 실패');
    return;
  }

  const range = `${SHEET_NAME ? `'${SHEET_NAME}'!` : ''}A2:${colLetter(SHEET_COLS.STATUS)}1000`;
  const res = await client.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
  const rows = (res.data.values ?? []) as string[][];

  const pending = rows
    .map((row, i) => ({
      rowNum: i + 2,
      name:   (row[SHEET_COLS.NAME]   ?? '').trim(),
      status: (row[SHEET_COLS.STATUS] ?? '').trim(),
    }))
    .filter(r => r.name && (!r.status || r.status === 'PENDING' || r.status === 'FAILED'));

  if (pending.length === 0) return;

  logger.info(`[Poller] PENDING ${pending.length}건 발견 → 자동 처리 시작`);

  for (const { rowNum, name } of pending) {
    try {
      logger.info(`[Poller] Row ${rowNum} (${name}) 처리 중...`);
      await updateRowStatus(client, SPREADSHEET_ID, rowNum, 'RUNNING', SHEET_NAME);

      const { getRowData } = await import('./sheets');
      const rowData = await getRowData(client, SPREADSHEET_ID, rowNum, SHEET_NAME);

      if (rowData.answers.length !== 60) {
        logger.warn(`[Poller] Row ${rowNum} 답변 수 오류 (${rowData.answers.length}개) → 건너뜀`);
        await updateRowStatus(client, SPREADSHEET_ID, rowNum, 'FAILED', SHEET_NAME);
        continue;
      }

      const result = await runTest(rowData.answers, SCREENSHOT_DIR, `${rowNum}_${name}`, HEADLESS);
      await updateRowSuccess(client, SPREADSHEET_ID, rowNum, result.resultType, result.resultTraits, result.resultUrl, SHEET_NAME);
      logger.info(`[Poller] Row ${rowNum} → DONE  (${result.resultType})`);
      await notifyResult({ client, spreadsheetId: SPREADSHEET_ID, rowNumber: rowNum, sheetName: SHEET_NAME, name: rowData.name || name, timestamp: rowData.timestamp, result });
    } catch (err) {
      logger.error(`[Poller] Row ${rowNum} 실패`, err);
      try { await updateRowFailed(client, SPREADSHEET_ID, rowNum, SHEET_NAME); } catch {}
    }
  }
}

export function startPoller(): void {
  logger.info(`[Poller] 업무시간(평일 9~19시) 1분 / 비업무시간 30분 간격으로 PENDING 자동 처리`);

  function scheduleNext() {
    setTimeout(async () => {
      if (isBusinessHours()) {
        await processPendingRows().catch(err => logger.error('[Poller] 오류', err));
      }
      scheduleNext();
    }, POLL_ACTIVE_MS);
  }

  scheduleNext();
}
