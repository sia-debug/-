import { google } from 'googleapis';
import type { sheets_v4 } from 'googleapis';
import * as path from 'path';
import * as fs from 'fs';
import { SHEET_COLS, TOTAL_QUESTIONS, SurveyRow, ProcessStatus } from './types';

// ──────────────────────────────────────────────
// 헬퍼: 0-based 컬럼 인덱스 → A1 표기
// 예) 0→A, 25→Z, 26→AA, 63→BL
// ──────────────────────────────────────────────
export function colLetter(index: number): string {
  let result = '';
  let n = index + 1;
  while (n > 0) {
    n--;
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26);
  }
  return result;
}

// ──────────────────────────────────────────────
// Google Sheets 클라이언트 생성
//  - 로컬: GOOGLE_KEY_FILE 환경변수의 JSON 키 파일 사용
//  - Cloud Run: Application Default Credentials(ADC) 자동 사용
// ──────────────────────────────────────────────
export async function getSheetClient(): Promise<sheets_v4.Sheets> {
  const keyFile    = process.env['GOOGLE_KEY_FILE'];
  const resolvedKey = keyFile ? path.resolve(keyFile) : null;
  const useKeyFile  = resolvedKey !== null && fs.existsSync(resolvedKey);

  const auth = new google.auth.GoogleAuth({
    ...(useKeyFile ? { keyFile: resolvedKey! } : {}),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });

  return google.sheets({ version: 'v4', auth });
}

// ──────────────────────────────────────────────
// 설문앱 문항 번호 → 16personalities 공식 문항 번호 (1-based)
//  - 시트 Q1~Q60은 설문앱(survey-app) 순서로 저장됨
//  - 공식 사이트는 문항 순서가 다르므로, 입력 전에 공식 순서로 재배열해야 함
//  - 인덱스 0 = 설문앱 1번, 값 = 해당 문항의 공식 번호
//  - 문구는 의도적으로 일부 다르게 쓰지만, 의미가 같은 문항끼리 짝지음
// ──────────────────────────────────────────────
export const SURVEY_TO_OFFICIAL: readonly number[] = [
   1, 42, 28,  9, 40, 41, 30, 18, 59, 55,
  16, 17, 13, 14, 15, 11, 12,  8, 19, 20,
  21, 22, 23, 24, 25, 26, 27,  3, 29,  7,
  31, 32, 33, 34, 35, 36, 37, 38, 39,  5,
   6,  2, 43, 44, 45, 46, 47, 48, 49, 50,
  51, 52, 53, 54, 10, 56, 57, 58,  4, 60,
];

/**
 * 설문 문항 순서를 공식 순서와 같게 바꾼 시각 (한국 시간, 시트 A열과 같은 "yyyy-MM-dd HH:mm:ss" 형식).
 * 이 시각 이전에 제출된 행은 예전 순서라서 toOfficialOrder 로 변환해야 한다.
 * .env 의 SURVEY_ORDER_SWITCH_AT 로 덮어쓸 수 있음.
 */
export const SURVEY_ORDER_SWITCH_AT =
  process.env['SURVEY_ORDER_SWITCH_AT']?.trim() || '2026-12-01 22:05:40'; // 새 설문(공식 순서) 배포 완료 시각 (KST)

export function isLegacySurveyOrder(submittedAt: string): boolean {
  // 시각을 읽지 못하면 안전하게(예전 순서로) 처리하지 않고 번호 그대로 두면 틀릴 수 있어,
  // 읽지 못한 경우에만 예전 순서로 간주한다.
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(submittedAt)) return true;
  return submittedAt < SURVEY_ORDER_SWITCH_AT;
}

/** 설문앱 순서 답변(60개) → 공식 사이트 순서 답변(60개) */
export function toOfficialOrder(surveyAnswers: number[]): number[] {
  if (surveyAnswers.length !== TOTAL_QUESTIONS) {
    throw new Error(`답변 수 오류: 기대 ${TOTAL_QUESTIONS}개, 실제 ${surveyAnswers.length}개`);
  }
  const official: number[] = new Array(TOTAL_QUESTIONS);
  surveyAnswers.forEach((val, i) => {
    official[SURVEY_TO_OFFICIAL[i] - 1] = val;
  });
  return official;
}

// 모듈 로드 시 변환표가 1~60을 중복 없이 모두 포함하는지 검사
(() => {
  const seen = new Set(SURVEY_TO_OFFICIAL);
  const ok =
    SURVEY_TO_OFFICIAL.length === TOTAL_QUESTIONS &&
    seen.size === TOTAL_QUESTIONS &&
    SURVEY_TO_OFFICIAL.every((n) => Number.isInteger(n) && n >= 1 && n <= TOTAL_QUESTIONS);
  if (!ok) throw new Error('SURVEY_TO_OFFICIAL 변환표가 올바르지 않습니다 (1~60 중복/누락)');
})();

// ──────────────────────────────────────────────
// 특정 행 데이터 읽기
// ──────────────────────────────────────────────
export async function getRowData(
  client:        sheets_v4.Sheets,
  spreadsheetId: string,
  rowNumber:     number,
  sheetName?:    string,
): Promise<SurveyRow> {
  const endCol      = colLetter(SHEET_COLS.PROCESSED_AT);          // BP
  const rangePrefix = sheetName ? `'${sheetName}'!` : '';
  const range       = `${rangePrefix}A${rowNumber}:${endCol}${rowNumber}`;

  const res = await client.spreadsheets.values.get({ spreadsheetId, range });
  const row: string[] = (res.data.values?.[0] as string[] | undefined) ?? [];

  // process_status 파싱
  const rawStatus = (row[SHEET_COLS.STATUS] ?? '').trim().toUpperCase();
  const status: ProcessStatus =
    rawStatus === 'RUNNING' ? 'RUNNING' :
    rawStatus === 'DONE'    ? 'DONE'    :
    rawStatus === 'FAILED'  ? 'FAILED'  : 'PENDING';

  // 60개 답변 파싱 (없거나 파싱 불가 시 중립값 4)
  const answers: number[] = [];
  for (let q = SHEET_COLS.ANSWERS_START; q <= SHEET_COLS.ANSWERS_END; q++) {
    const raw = row[q];
    const val = raw !== undefined && raw !== '' ? parseInt(raw, 10) : 4;
    answers.push(isNaN(val) ? 4 : Math.min(7, Math.max(1, val)));
  }

  return {
    rowIndex:    rowNumber,
    timestamp:   (row[SHEET_COLS.TIMESTAMP] ?? '').trim(),
    name:        (row[SHEET_COLS.NAME] ?? '').trim(),
    jobPosition: '',
    // 설문 문항 순서가 공식 순서로 바뀐 시각(SURVEY_ORDER_SWITCH_AT) 이전에 제출된 행은
    // 예전 순서(21개 문항 번호가 다름)라서 변환하고, 이후 행은 번호 그대로 사용한다.
    answers: isLegacySurveyOrder((row[SHEET_COLS.TIMESTAMP] ?? '').trim())
      ? toOfficialOrder(answers)
      : answers,
    status,
  };
}

// ──────────────────────────────────────────────
// process_status 단일 컬럼 업데이트 (BL)
// ──────────────────────────────────────────────
export async function updateRowStatus(
  client:        sheets_v4.Sheets,
  spreadsheetId: string,
  rowNumber:     number,
  status:        ProcessStatus,
  sheetName?:    string,
): Promise<void> {
  const col         = colLetter(SHEET_COLS.STATUS);  // BL
  const rangePrefix = sheetName ? `'${sheetName}'!` : '';

  await client.spreadsheets.values.update({
    spreadsheetId,
    range:            `${rangePrefix}${col}${rowNumber}`,
    valueInputOption: 'RAW',
    requestBody:      { values: [[status]] },
  });
}

// ──────────────────────────────────────────────
// 성공 결과 기록 (BL~BP)
//  BL: DONE
//  BM: "성격유형: ENFJ-T(선도자)"
//  BN: "외향형 – 58%, 직관형 – 56%, ..."
//  BO: 결과 URL
//  BP: 처리 완료 시각 (KST)
// ──────────────────────────────────────────────
export async function updateRowSuccess(
  client:        sheets_v4.Sheets,
  spreadsheetId: string,
  rowNumber:     number,
  resultType:    string,
  resultTraits:  string,
  resultUrl:     string,
  sheetName?:    string,
): Promise<void> {
  const startCol    = colLetter(SHEET_COLS.STATUS);        // BL
  const endCol      = colLetter(SHEET_COLS.PROCESSED_AT);  // BP
  const rangePrefix = sheetName ? `'${sheetName}'!` : '';
  const now         = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

  await client.spreadsheets.values.update({
    spreadsheetId,
    range:            `${rangePrefix}${startCol}${rowNumber}:${endCol}${rowNumber}`,
    valueInputOption: 'RAW',
    requestBody:      { values: [['DONE', resultType, resultTraits, resultUrl, now]] },
  });
}

// ──────────────────────────────────────────────
// 슬랙 발송 완료 표시 (중복 발송 방지)
// ──────────────────────────────────────────────
export async function isSlackSent(
  client:        sheets_v4.Sheets,
  spreadsheetId: string,
  rowNumber:     number,
  sheetName?:    string,
): Promise<boolean> {
  const col         = colLetter(SHEET_COLS.SLACK_SENT);
  const rangePrefix = sheetName ? `'${sheetName}'!` : '';
  const res = await client.spreadsheets.values.get({
    spreadsheetId, range: `${rangePrefix}${col}${rowNumber}`,
  });
  return String(res.data.values?.[0]?.[0] ?? '').trim() !== '';
}

export async function markSlackSent(
  client:        sheets_v4.Sheets,
  spreadsheetId: string,
  rowNumber:     number,
  sheetName?:    string,
): Promise<void> {
  const col         = colLetter(SHEET_COLS.SLACK_SENT);
  const rangePrefix = sheetName ? `'${sheetName}'!` : '';
  const now         = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
  await client.spreadsheets.values.update({
    spreadsheetId,
    range:            `${rangePrefix}${col}${rowNumber}`,
    valueInputOption: 'RAW',
    requestBody:      { values: [[`SENT ${now}`]] },
  });
}

// ──────────────────────────────────────────────
// 실패 기록 (BL=FAILED, BM~BN 공란, BP=시각)
// ──────────────────────────────────────────────
export async function updateRowFailed(
  client:        sheets_v4.Sheets,
  spreadsheetId: string,
  rowNumber:     number,
  sheetName?:    string,
): Promise<void> {
  const startCol    = colLetter(SHEET_COLS.STATUS);        // BL
  const endCol      = colLetter(SHEET_COLS.PROCESSED_AT);  // BP
  const rangePrefix = sheetName ? `'${sheetName}'!` : '';
  const now         = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

  await client.spreadsheets.values.update({
    spreadsheetId,
    range:            `${rangePrefix}${startCol}${rowNumber}:${endCol}${rowNumber}`,
    valueInputOption: 'RAW',
    requestBody:      { values: [['FAILED', '', '', '', now]] },
  });
}
