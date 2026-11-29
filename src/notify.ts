// ══════════════════════════════════════════════════════════════
// 검사 결과 → 슬랙 자동 알림 (한 곳에서만 호출: 성공 기록 직후)
//  - SLACK_ENABLED=true 일 때만 동작 (기본 꺼짐)
//  - 시트 BP열에 SENT 표시가 있으면 다시 보내지 않음 (중복 방지)
//  - 전송이 실패해도 검사 결과 기록(DONE)에는 영향 없음 (로그만 남기고 다음에 재시도 가능)
// ══════════════════════════════════════════════════════════════
import type { sheets_v4 } from 'googleapis';
import { isSlackSent, markSlackSent } from './sheets';
import { findInterview } from './calendar';
import { buildResultMessage, postResult, slackEnabled, slackIdForEmail } from './slack';
import { logger } from './logger';
import type { TestResult } from './types';

/** 시트 A열 "2026-07-28 15:28:25" 또는 "2026. 7. 28. 오후 3:28:25" → Date */
function parseSheetTimestamp(s?: string): Date | null {
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (iso) return new Date(`${iso[1]}-${iso[2]}-${iso[3]}T${iso[4]}:${iso[5]}:00+09:00`);
  const ko = s.match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(오전|오후)\s*(\d{1,2}):(\d{2})/);
  if (ko) {
    let h = parseInt(ko[5], 10) % 12;
    if (ko[4] === '오후') h += 12;
    const pad = (n: string | number) => String(n).padStart(2, '0');
    return new Date(`${ko[1]}-${pad(ko[2])}-${pad(ko[3])}T${pad(h)}:${ko[6]}:00+09:00`);
  }
  return null;
}

export async function notifyResult(args: {
  client:        sheets_v4.Sheets;
  spreadsheetId: string;
  rowNumber:     number;
  sheetName?:    string;
  name:          string;
  timestamp?:    string;
  result:        TestResult;
}): Promise<void> {
  if (!slackEnabled()) return;

  const { client, spreadsheetId, rowNumber, sheetName, name, result } = args;
  try {
    if (await isSlackSent(client, spreadsheetId, rowNumber, sheetName)) {
      logger.info(`[Slack] Row ${rowNumber} 이미 발송됨 → 건너뜀`);
      return;
    }

    // 캘린더에서 면접 정보 (설정 없거나 못 찾으면 기본값)
    let cal = null;
    try { cal = await findInterview(name); } catch (e) { logger.warn('[Calendar] 조회 실패 → 기본값 사용'); }

    const mentionFromGuests = cal?.guestEmails.map((e) => slackIdForEmail(e)).find(Boolean);
    const text = buildResultMessage({
      mentionId:   mentionFromGuests ?? (process.env['SLACK_MENTION_ID']?.trim() || undefined),
      when:        cal?.startTime ?? parseSheetTimestamp(args.timestamp),
      role:        cal?.role,
      name,
      ninehireUrl: cal?.ninehireUrl,
      resultType:  result.resultType,
      resultTraits: result.resultTraits,
      resultUrl:   result.resultUrl,
    });

    await postResult(text, result.screenshotPath);

    if (process.env['SLACK_DRY_RUN'] !== 'true') {
      await markSlackSent(client, spreadsheetId, rowNumber, sheetName);
    }
    logger.info(`[Slack] Row ${rowNumber} 발송 완료`);
  } catch (err) {
    logger.error(`[Slack] Row ${rowNumber} 발송 실패 (검사 결과 기록은 정상)`, err);
  }
}
