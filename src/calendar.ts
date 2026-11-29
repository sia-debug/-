// ══════════════════════════════════════════════════════════════
// 채용 캘린더에서 면접 일정 찾기 (진행일시 · 직무 · 나인하이어 링크 · 면접관)
//  - 설정: .env 의 CALENDAR_ID (채용 캘린더 ID)
//  - 채용 캘린더를 서비스 계정 이메일에 "보기 권한"으로 공유해야 읽을 수 있음
//  - 설정이 없거나 못 찾으면 null → 메시지는 기본값으로 만들어짐
//  (Apps Script 의 findCalendarEventByName 과 같은 규칙)
// ══════════════════════════════════════════════════════════════
import { google } from 'googleapis';
import * as path from 'path';
import * as fs from 'fs';
import { logger } from './logger';

export interface InterviewInfo {
  startTime:    Date;
  role:         string;   // "[컬처(1차)] FE 홍길동님" → "FE"
  ninehireUrl:  string;
  guestEmails:  string[];
}

export async function findInterview(name: string): Promise<InterviewInfo | null> {
  const calendarId = process.env['CALENDAR_ID']?.trim();
  if (!calendarId || !name) return null;

  const keyFile = process.env['GOOGLE_KEY_FILE'];
  const resolved = keyFile ? path.resolve(keyFile) : null;
  const auth = new google.auth.GoogleAuth({
    ...(resolved && fs.existsSync(resolved) ? { keyFile: resolved } : {}),
    scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
  });
  const calendar = google.calendar({ version: 'v3', auth });

  // 오늘(한국 시간) 하루 범위에서 이름으로 검색
  const kstNow   = new Date(Date.now() + 9 * 3600 * 1000);
  const startKst = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate()) - 9 * 3600 * 1000;
  const res = await calendar.events.list({
    calendarId,
    timeMin:      new Date(startKst).toISOString(),
    timeMax:      new Date(startKst + 24 * 3600 * 1000).toISOString(),
    q:            name,
    singleEvents: true,
    orderBy:      'startTime',
  });

  const ev = (res.data.items ?? []).find((e) => (e.summary ?? '').includes(name));
  if (!ev || !ev.start?.dateTime) {
    logger.info(`[Calendar] "${name}" 일정을 찾지 못함 → 기본값 사용`);
    return null;
  }

  const desc = ev.description ?? '';
  const urlMatch = desc.match(/https?:\/\/[^\s<>"']*ninehire[^\s<>"']*/i) || desc.match(/https?:\/\/[^\s<>"']+/);

  const role = (ev.summary ?? '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(`${name}님`, '')
    .replace(name, '')
    .replace('님', '')
    .trim();

  return {
    startTime:   new Date(ev.start.dateTime),
    role,
    ninehireUrl: urlMatch ? urlMatch[0] : '',
    guestEmails: (ev.attendees ?? []).map((a) => (a.email ?? '').toLowerCase()).filter(Boolean),
  };
}
