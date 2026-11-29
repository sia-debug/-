// ══════════════════════════════════════════════════════════════
// 슬랙 인적성 결과 메시지 만들기 + 전송
//
//  메시지 형식 (채용 채널에서 쓰던 형식 그대로):
//    `인적성 검사 결과`
//    <@멘션>
//    • *진행일시*: 7/28(화) 15시 30분
//    • *대상자명*: FE 홍길동 (<나인하이어 링크|링크>)
//    • *성격유형*:<결과링크|ENTJ-T(통솔자)>
//    • *성격특성*: 외향형 – 77%, 직관형 – 60%, ...
//
//  전송: 슬랙 앱(봇 토큰)으로 결과 화면 캡처를 같은 메시지에 첨부
//  환경변수 (.env):
//    SLACK_ENABLED=true        켜기 스위치 (기본 꺼짐 → 아무것도 전송 안 함)
//    SLACK_DRY_RUN=true        전송 대신 로그로만 확인
//    SLACK_BOT_TOKEN=xoxb-...  봇 토큰 (chat:write, files:write)
//    SLACK_CHANNEL_ID=C0...    올릴 채널 ID (봇을 채널에 초대해야 함)
//    SLACK_MENTION_ID=U0...    기본 멘션 (캘린더에서 못 찾았을 때)
// ══════════════════════════════════════════════════════════════
import * as fs from 'fs';
import * as path from 'path';
import { logger } from './logger';

export function slackEnabled(): boolean {
  return process.env['SLACK_ENABLED'] === 'true';
}

/**
 * 면접관 이메일 → 슬랙 사용자 ID (캘린더 참석자로 멘션 대상을 정함)
 * 공개 저장소에 사내 이메일·ID가 올라가지 않도록 코드에 적지 않고 .env 로 받는다.
 *   SLACK_MENTION_MAP={"이메일@회사.com":"U0XXXXXXX","다른이메일":"U0YYYYYYY"}
 */
function loadMentionMap(): Record<string, string> {
  try { return JSON.parse(process.env['SLACK_MENTION_MAP'] || '{}'); } catch { return {}; }
}
export function slackIdForEmail(email: string): string | undefined {
  return loadMentionMap()[email.toLowerCase()];
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** 7/28(화) 15시 30분  (정각이면 "15시") — 한국 시간 기준 */
export function formatWhen(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hour12: false, weekday: 'short',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const hour   = parseInt(get('hour'), 10) % 24;
  const minute = parseInt(get('minute'), 10);
  return `${get('month')}/${get('day')}(${WEEKDAYS[wd]}) ${hour}시` + (minute ? ` ${minute}분` : '');
}

export interface ResultMessageInput {
  mentionId?:   string;   // 슬랙 사용자 ID (U0...)
  when:         Date | null;
  role?:        string;   // 직무 (FE, BE, PM ...)
  name:         string;
  ninehireUrl?: string;
  resultType:   string;   // "성격유형: ENTJ-T(통솔자)"
  resultTraits: string;   // "외향형 – 77%, ..."
  resultUrl:    string;
}

export function buildResultMessage(p: ResultMessageInput): string {
  const typeLabel = p.resultType.replace(/^성격유형\s*[:：]\s*/, '').trim();
  const who  = [p.role, p.name].filter(Boolean).join(' ');
  const link = p.ninehireUrl ? ` (<${p.ninehireUrl}|링크>)` : '';
  const lines = [
    '`인적성 검사 결과`',
    ...(p.mentionId ? [`<@${p.mentionId}>`] : []),
    `• *진행일시*: ${p.when ? formatWhen(p.when) : '-'}`,
    `• *대상자명*: ${who}${link}`,
    `• *성격유형*:<${p.resultUrl}|${typeLabel}>`,
    `• *성격특성*: ${p.resultTraits}`,
  ];
  return lines.join('\n');
}

// ──────────────────────────────────────────────
// 슬랙 Web API 호출 (결과 화면 캡처를 메시지에 첨부해서 올리기)
//  1) files.getUploadURLExternal → 업로드 주소 받기
//  2) 업로드 주소로 이미지 올리기
//  3) files.completeUploadExternal → 채널에 메시지(initial_comment)와 함께 공유
// ──────────────────────────────────────────────
async function slackApi(method: string, token: string, body: unknown, asForm = false): Promise<any> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': asForm ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8',
    },
    body: asForm ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
  });
  const json: any = await res.json();
  if (!json.ok) throw new Error(`Slack ${method} 실패: ${json.error ?? res.status}`);
  return json;
}

export async function postResult(text: string, imagePath?: string): Promise<void> {
  if (process.env['SLACK_DRY_RUN'] === 'true') {
    logger.info(`[Slack DRY-RUN] 전송 생략\n${text}\n(첨부: ${imagePath ?? '없음'})`);
    return;
  }

  const token   = process.env['SLACK_BOT_TOKEN']?.trim();
  const channel = process.env['SLACK_CHANNEL_ID']?.trim();
  if (!token || !channel) {
    throw new Error('SLACK_BOT_TOKEN / SLACK_CHANNEL_ID 가 설정되지 않았습니다');
  }

  // 캡처가 없으면 글자만 전송
  if (!imagePath || !fs.existsSync(imagePath)) {
    await slackApi('chat.postMessage', token, { channel, text, mrkdwn: true, unfurl_links: false });
    return;
  }

  const bytes = fs.readFileSync(imagePath);
  const up = await slackApi('files.getUploadURLExternal', token, {
    filename: path.basename(imagePath),
    length:   String(bytes.length),
  }, true);

  const put = await fetch(up.upload_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  if (!put.ok) throw new Error(`Slack 이미지 업로드 실패: HTTP ${put.status}`);

  await slackApi('files.completeUploadExternal', token, {
    files:           [{ id: up.file_id, title: '인적성 검사 결과 화면' }],
    channel_id:      channel,
    initial_comment: text,
  });
}
