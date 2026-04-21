// content/mail-2925.js — Content script for 2925 Mail (steps 4, 7)
// Injected dynamically on: 2925.com

const MAIL2925_PREFIX = '[MultiPage:mail-2925]';
const isTopFrame = window === window.top;

console.log(MAIL2925_PREFIX, 'Content script loaded on', location.href, 'frame:', isTopFrame ? 'top' : 'child');

if (!isTopFrame) {
  console.log(MAIL2925_PREFIX, 'Skipping child frame');
} else {

let seenCodes = new Set();

async function loadSeenCodes() {
  try {
    const data = await chrome.storage.session.get('seen2925Codes');
    if (data.seen2925Codes && Array.isArray(data.seen2925Codes)) {
      seenCodes = new Set(data.seen2925Codes);
      console.log(MAIL2925_PREFIX, `Loaded ${seenCodes.size} previously seen codes`);
    }
  } catch (err) {
    console.warn(MAIL2925_PREFIX, 'Session storage unavailable, using in-memory seen codes:', err?.message || err);
  }
}

loadSeenCodes();

async function persistSeenCodes() {
  try {
    await chrome.storage.session.set({ seen2925Codes: [...seenCodes] });
  } catch (err) {
    console.warn(MAIL2925_PREFIX, 'Could not persist seen codes, continuing in-memory only:', err?.message || err);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'POLL_EMAIL') {
    resetStopState();
    handlePollEmail(message.step, message.payload).then(result => {
      sendResponse(result);
    }).catch(err => {
      if (isStopError(err)) {
        log(`步骤 ${message.step}：已被用户停止。`, 'warn');
        sendResponse({ stopped: true, error: err.message });
        return;
      }
      log(`步骤 ${message.step}：邮箱轮询失败：${err.message}`, 'warn');
      sendResponse({ error: err.message });
    });
    return true;
  }
});

const MAIL_ITEM_SELECTORS = [
  '.mail-item',
  '.letter-item',
  '[class*="mailItem"]',
  '[class*="mail-item"]',
  '[class*="MailItem"]',
  '.el-table__row',
  'tr[class*="mail"]',
  '[class*="listItem"]',
  '[class*="list-item"]',
  'li[class*="mail"]',
];

function findMailItems() {
  for (const selector of MAIL_ITEM_SELECTORS) {
    const items = document.querySelectorAll(selector);
    if (items.length > 0) {
      return Array.from(items);
    }
  }
  return [];
}

function getMailItemText(item) {
  if (!item) return '';
  const contentCell = item.querySelector('td.content, .content, .mail-content');
  const titleEl = item.querySelector('.mail-content-title');
  const textEl = item.querySelector('.mail-content-text');
  return [
    titleEl?.getAttribute('title') || '',
    titleEl?.textContent || '',
    textEl?.textContent || '',
    contentCell?.textContent || '',
    item.textContent || '',
  ].join(' ');
}

function getMailItemTimeText(item) {
  const timeEl = item?.querySelector('.date-time-text, [class*="date-time"], [class*="time"], td.time');
  return (timeEl?.textContent || '').replace(/\s+/g, ' ').trim();
}

function normalizeMailIdentityPart(value) {
  return (value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function getMailItemId(item, index = 0) {
  const candidates = [
    item?.getAttribute?.('data-id'),
    item?.dataset?.id,
    item?.getAttribute?.('data-mail-id'),
    item?.dataset?.mailId,
    item?.getAttribute?.('data-key'),
    item?.getAttribute?.('key'),
  ].filter(Boolean);

  if (candidates.length > 0) {
    return String(candidates[0]);
  }

  return [
    index,
    normalizeMailIdentityPart(getMailItemTimeText(item)),
    normalizeMailIdentityPart(getMailItemText(item)).slice(0, 240),
  ].join('|');
}

function getCurrentMailIds(items = []) {
  const ids = new Set();
  items.forEach((item, index) => {
    ids.add(getMailItemId(item, index));
  });
  return ids;
}

function normalizeMinuteTimestamp(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 0;
  const date = new Date(timestamp);
  date.setSeconds(0, 0);
  return date.getTime();
}

function matchesMailFilters(text, senderFilters, subjectFilters) {
  const lower = (text || '').toLowerCase();
  const senderMatch = senderFilters.some(filter => lower.includes(filter.toLowerCase()));
  const subjectMatch = subjectFilters.some(filter => lower.includes(filter.toLowerCase()));
  return senderMatch || subjectMatch;
}

function extractVerificationCode(text, strictChatGPTCodeOnly = false) {
  const source = String(text || '');
  if (strictChatGPTCodeOnly) {
    const strictPatterns = [
      /your\s+(?:temporary\s+)?chatgpt\s+(?:login\s+|verification\s+)?code(?:\s+is|[\s:：])?[^0-9]{0,24}(\d{6})/i,
      /(?:openai|chatgpt)[^0-9]{0,80}\b(\d{6})\b/i,
    ];
    for (const pattern of strictPatterns) {
      const strictMatch = source.match(pattern);
      if (strictMatch) return strictMatch[1];
    }
    return null;
  }

  const contextualPatterns = [
    /(?:验证码|校验码|代码|登录码|安全码)[^0-9]{0,32}(\d{6})/i,
    /(?:認証コード|確認コード|ログインコード|セキュリティコード|ワンタイムコード|kod\s+(?:pengesahan|keselamatan|log\s*masuk|sekali\s+guna))[^0-9]{0,32}(\d{6})/i,
    /(?:your\s+)?(?:temporary\s+)?(?:chatgpt\s+|openai\s+)?(?:login\s+|verification\s+|security\s+|one[-\s]*time\s+)?(?:code|passcode)(?:\s+is|[\s:：])?[^0-9]{0,32}(\d{6})/i,
    /\b(\d{6})\b[^A-Za-z0-9]{0,32}(?:is\s+)?(?:your\s+)?(?:temporary\s+)?(?:chatgpt\s+|openai\s+)?(?:login\s+|verification\s+|security\s+|one[-\s]*time\s+)?(?:code|passcode)/i,
  ];
  for (const pattern of contextualPatterns) {
    const match = source.match(pattern);
    if (match) return match[1];
  }

  const match6 = source.match(/\b(\d{6})\b/);
  if (match6) return match6[1];

  return null;
}

function extractLooseEmails(text) {
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/[\u200b-\u200d\uFEFF]/g, '')
    .replace(/\s*([@=.+\-_])\s*/g, '$1')
    .replace(/=/g, '@');
  const matches = normalized.match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/ig) || [];
  return [...new Set(matches.map((item) => item.toLowerCase()))];
}

function extractEmails(text) {
  const exactMatches = String(text || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig) || [];
  return [...new Set([
    ...exactMatches.map((item) => item.toLowerCase()),
    ...extractLooseEmails(text),
  ])];
}

function emailMatchesTarget(candidate, targetEmail) {
  const normalizedCandidate = String(candidate || '').trim().toLowerCase();
  const normalizedTarget = String(targetEmail || '').trim().toLowerCase();
  return Boolean(normalizedCandidate && normalizedTarget && normalizedCandidate === normalizedTarget);
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTargetEmailText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\u200b-\u200d\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

function buildLooseEmailPartPattern(value) {
  return escapeRegExp(value)
    .replace(/\\\./g, '\\s*\\.\\s*')
    .replace(/\\\+/g, '\\s*\\+\\s*')
    .replace(/\\\-/g, '\\s*-\\s*')
    .replace(/_/g, '\\s*_\\s*');
}

function buildLooseTargetEmailPatterns(targetEmail) {
  const normalizedTarget = String(targetEmail || '').trim().toLowerCase();
  const atIndex = normalizedTarget.indexOf('@');
  if (atIndex <= 0 || atIndex >= normalizedTarget.length - 1) {
    return [];
  }

  const localPart = normalizedTarget.slice(0, atIndex);
  const domainPart = normalizedTarget.slice(atIndex + 1);
  const localPattern = buildLooseEmailPartPattern(localPart);
  const domainPattern = buildLooseEmailPartPattern(domainPart);

  return [
    new RegExp(`${localPattern}\\s*@\\s*${domainPattern}`, 'i'),
    new RegExp(`${localPattern}\\s*=\\s*${domainPattern}`, 'i'),
  ];
}

function getTargetEmailMatchState(text, targetEmail) {
  const normalizedTarget = String(targetEmail || '').trim().toLowerCase();
  if (!normalizedTarget) {
    return { matches: true, hasExplicitEmail: false };
  }

  const normalizedText = String(text || '').toLowerCase();
  const compactText = normalizeTargetEmailText(text);
  const compactTarget = normalizeTargetEmailText(normalizedTarget);
  if (normalizedText.includes(normalizedTarget) || (compactTarget && compactText.includes(compactTarget))) {
    return { matches: true, hasExplicitEmail: true };
  }

  const atIndex = normalizedTarget.indexOf('@');
  if (atIndex > 0) {
    const encodedTarget = `${normalizedTarget.slice(0, atIndex)}=${normalizedTarget.slice(atIndex + 1)}`;
    const compactEncodedTarget = normalizeTargetEmailText(encodedTarget);
    if (normalizedText.includes(encodedTarget) || (compactEncodedTarget && compactText.includes(compactEncodedTarget))) {
      return { matches: true, hasExplicitEmail: true };
    }
  }

  const loosePatterns = buildLooseTargetEmailPatterns(normalizedTarget);
  if (loosePatterns.some((pattern) => pattern.test(text || ''))) {
    return { matches: true, hasExplicitEmail: true };
  }

  const emails = extractEmails(text);
  if (!emails.length) {
    return { matches: false, hasExplicitEmail: false };
  }

  return {
    matches: emails.some(email => emailMatchesTarget(email, normalizedTarget)),
    hasExplicitEmail: true,
  };
}

function getTargetEmailPriority(state = {}) {
  if (state.matches && state.hasExplicitEmail) return 3;
  if (state.matches) return 2;
  if (state.hasExplicitEmail) return 0;
  return 1;
}

function compareMailCandidates(left, right) {
  if ((right.targetPriority || 0) !== (left.targetPriority || 0)) {
    return (right.targetPriority || 0) - (left.targetPriority || 0);
  }
  if (Boolean(right.previewCode) !== Boolean(left.previewCode)) {
    return Number(Boolean(right.previewCode)) - Number(Boolean(left.previewCode));
  }
  if (Boolean(right.isFresh) !== Boolean(left.isFresh)) {
    return Number(Boolean(right.isFresh)) - Number(Boolean(left.isFresh));
  }
  if ((right.itemTimestamp || 0) !== (left.itemTimestamp || 0)) {
    return (right.itemTimestamp || 0) - (left.itemTimestamp || 0);
  }
  return Number(left.index || 0) - Number(right.index || 0);
}

function parseMailItemTimestamp(item) {
  const timeText = getMailItemTimeText(item);
  if (!timeText) return null;

  const now = new Date();
  const date = new Date(now);
  let match = null;

  if (/刚刚/.test(timeText)) {
    return now.getTime();
  }

  match = timeText.match(/(\d+)\s*分(?:钟)?前/);
  if (match) {
    return now.getTime() - Number(match[1]) * 60 * 1000;
  }

  match = timeText.match(/(\d+)\s*秒前/);
  if (match) {
    return now.getTime() - Number(match[1]) * 1000;
  }

  match = timeText.match(/^(\d{1,2}):(\d{2})$/);
  if (match) {
    date.setHours(Number(match[1]), Number(match[2]), 0, 0);
    return date.getTime();
  }

  match = timeText.match(/今天\s*(\d{1,2}):(\d{2})/);
  if (match) {
    date.setHours(Number(match[1]), Number(match[2]), 0, 0);
    return date.getTime();
  }

  match = timeText.match(/昨天\s*(\d{1,2}):(\d{2})/);
  if (match) {
    date.setDate(date.getDate() - 1);
    date.setHours(Number(match[1]), Number(match[2]), 0, 0);
    return date.getTime();
  }

  match = timeText.match(/(\d{1,2})-(\d{1,2})\s*(\d{1,2}):(\d{2})/);
  if (match) {
    date.setMonth(Number(match[1]) - 1, Number(match[2]));
    date.setHours(Number(match[3]), Number(match[4]), 0, 0);
    return date.getTime();
  }

  match = timeText.match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*(\d{1,2}):(\d{2})/);
  if (match) {
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      0,
      0
    ).getTime();
  }

  return null;
}

async function sleepRandom(minMs, maxMs = minMs) {
  const duration = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  await sleep(duration);
}

function isVisibleElement(element) {
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}

function getClickableElement(element) {
  return element?.closest?.('button, a, [role="button"], [role="link"], [onclick], .el-button, .ant-btn')
    || element;
}

function clickElement(element) {
  const target = getClickableElement(element);
  if (!target) return false;

  try {
    if (typeof simulateClick === 'function') {
      simulateClick(target);
    } else {
      target.click();
    }
  } catch {
    target.click?.();
  }

  return true;
}

async function refreshInbox() {
  const refreshBtn = document.querySelector(
    '[class*="refresh"], [title*="刷新"], [aria-label*="刷新"], [class*="Refresh"]'
  );
  if (refreshBtn) {
    clickElement(refreshBtn);
    await sleepRandom(700, 1200);
    return;
  }

  const inboxLink = findInboxLink();
  if (inboxLink) {
    clickElement(inboxLink);
    await sleepRandom(700, 1200);
  }
}

function findInboxLink() {
  const selectors = [
    'a[href*="mailList"]',
    'a[href*="inbox" i]',
    '[class*="inbox" i]',
    '[title*="收件箱"]',
    '[aria-label*="收件箱"]',
    '[title*="Inbox" i]',
    '[aria-label*="Inbox" i]',
  ];

  for (const selector of selectors) {
    try {
      const candidate = document.querySelector(selector);
      if (candidate && isVisibleElement(candidate)) return candidate;
      if (candidate) return candidate;
    } catch {
      // Keep compatibility with Chromium forks that may reject newer selector flags.
    }
  }

  return Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"], li, span, div'))
    .find((element) => /收件箱|inbox/i.test((element.textContent || element.getAttribute('title') || '').trim()) && isVisibleElement(element)) || null;
}

function findDetailBackButton() {
  const selectors = [
    '[title*="返回"]',
    '[aria-label*="返回"]',
    '[title*="Back" i]',
    '[aria-label*="Back" i]',
    '[class*="back" i]',
    '[class*="return" i]',
    '[class*="arrow-left" i]',
    '[class*="left-arrow" i]',
    '[class*="icon-left" i]',
    '[class*="icon-back" i]',
    '.el-icon-back',
    '.anticon-arrow-left',
  ];

  for (const selector of selectors) {
    try {
      const candidate = Array.from(document.querySelectorAll(selector)).find(isVisibleElement);
      if (candidate) return candidate;
    } catch {
      // Ignore unsupported selector flags and use the geometry fallback below.
    }
  }

  const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], [role="link"], [onclick], i, svg, span, div'))
    .filter(isVisibleElement)
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => (
      rect.left >= 0
      && rect.left <= 90
      && rect.top >= 60
      && rect.top <= 150
      && rect.width >= 10
      && rect.height >= 10
    ));

  const explicit = candidates.find(({ element }) => {
    const text = [
      element.getAttribute('title'),
      element.getAttribute('aria-label'),
      element.className,
      element.textContent,
    ].filter(Boolean).join(' ');
    return /返回|back|return|arrow|left/i.test(text);
  });
  if (explicit) return explicit.element;

  return candidates
    .sort((left, right) => left.rect.left - right.rect.left || left.rect.top - right.rect.top)[0]?.element || null;
}

function findVisibleMailItems() {
  return findMailItems().filter(isVisibleElement);
}

async function waitForMailListReady(timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (findVisibleMailItems().length > 0) return true;
    await sleep(250);
  }
  return false;
}

async function returnToInboxAfterReading() {
  if (findVisibleMailItems().length > 0) return true;

  const backButton = findDetailBackButton();
  if (clickElement(backButton)) {
    if (await waitForMailListReady(6000)) return true;
  }

  const inboxLink = findInboxLink();
  if (inboxLink) {
    clickElement(inboxLink);
    if (await waitForMailListReady(6000)) return true;
  }

  if (window.history.length > 1) {
    window.history.back();
    if (await waitForMailListReady(6000)) return true;
  }

  return false;
}

async function handlePollEmail(step, payload) {
  const {
    senderFilters,
    subjectFilters,
    maxAttempts,
    intervalMs,
    filterAfterTimestamp = 0,
    excludeCodes = [],
    strictChatGPTCodeOnly = false,
    targetEmail = '',
  } = payload;
  const excludedCodeSet = new Set(excludeCodes.filter(Boolean));
  const filterAfterMinute = normalizeMinuteTimestamp(Number(filterAfterTimestamp) || 0);
  const fallbackAfter = targetEmail
    ? (Math.max(1, Number(maxAttempts) || 1) + 1)
    : 3;

  log(`步骤 ${step}：开始轮询 2925 邮箱（最多 ${maxAttempts} 次）`);
  if (filterAfterMinute) {
    log(`步骤 ${step}：仅尝试 ${new Date(filterAfterMinute).toLocaleString('zh-CN', { hour12: false })} 及之后时间的邮件。`);
  }

  let initialItems = [];
  for (let i = 0; i < 20; i++) {
    initialItems = findMailItems();
    if (initialItems.length > 0) break;
    await sleep(500);
  }

  if (initialItems.length === 0) {
    await refreshInbox();
    await sleep(2000);
    initialItems = findMailItems();
  }

  if (initialItems.length === 0) {
    throw new Error('2925 邮箱列表未加载完成，请确认当前已打开收件箱。');
  }

  const existingMailIds = getCurrentMailIds(initialItems);
  log(`步骤 ${step}：邮件列表已加载，共 ${initialItems.length} 封邮件`);
  log(`步骤 ${step}：已记录当前 ${existingMailIds.size} 封旧邮件快照`);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    log(`步骤 ${step}：正在轮询 2925 邮箱，第 ${attempt}/${maxAttempts} 次`);

    if (attempt > 1) {
      await refreshInbox();
      await sleepRandom(900, 1500);
    }

    const items = findMailItems();
    if (items.length > 0) {
      const useFallback = attempt > fallbackAfter;
      const candidates = items
        .map((item, index) => {
          const itemId = getMailItemId(item, index);
          const itemTimestamp = parseMailItemTimestamp(item);
          const itemMinute = normalizeMinuteTimestamp(itemTimestamp || 0);
          const passesTimeFilter = !filterAfterMinute || (itemMinute && itemMinute >= filterAfterMinute);
          const shouldBypassOldSnapshot = Boolean(filterAfterMinute && passesTimeFilter && itemMinute > 0);
          const isFresh = !existingMailIds.has(itemId) || shouldBypassOldSnapshot;

          if (!passesTimeFilter) {
            return null;
          }

          if (!useFallback && !shouldBypassOldSnapshot && existingMailIds.has(itemId)) {
            return null;
          }

          const text = getMailItemText(item);
          if (!matchesMailFilters(text, senderFilters, subjectFilters)) {
            return null;
          }

          const previewTargetState = getTargetEmailMatchState(text, targetEmail);
          if (targetEmail && previewTargetState.hasExplicitEmail && !previewTargetState.matches) {
            return null;
          }

          return {
            item,
            index,
            itemId,
            itemTimestamp,
            text,
            isFresh,
            previewCode: extractVerificationCode(text, strictChatGPTCodeOnly),
            previewTargetState,
            targetPriority: getTargetEmailPriority(previewTargetState),
          };
        })
        .filter(Boolean)
        .sort(compareMailCandidates);

      for (const candidate of candidates) {
        const {
          item,
          itemId,
          itemTimestamp,
          previewCode: code,
          previewTargetState,
        } = candidate;
        const previewMatchesTarget = previewTargetState.matches;
        if (code && previewMatchesTarget) {
          if (excludedCodeSet.has(code)) {
            log(`步骤 ${step}：跳过排除的验证码：${code}`, 'info');
            continue;
          }
          if (seenCodes.has(code)) {
            log(`步骤 ${step}：跳过已处理过的验证码：${code}`, 'info');
            continue;
          }
          seenCodes.add(code);
          persistSeenCodes();
          const source = useFallback && existingMailIds.has(itemId) ? '回退匹配邮件' : '新邮件';
          const timeLabel = itemTimestamp ? `，时间：${new Date(itemTimestamp).toLocaleString('zh-CN', { hour12: false })}` : '';
          log(`步骤 ${step}：已找到验证码：${code}（来源：${source}${timeLabel}）`, 'ok');
          await sleep(1000);
          return { ok: true, code, emailTimestamp: Date.now() };
        }

        clickElement(item);
        await sleepRandom(1200, 2200);
        try {
          const openedText = document.body?.textContent || '';
          const bodyCode = extractVerificationCode(openedText, strictChatGPTCodeOnly);
          const openedTargetState = getTargetEmailMatchState(openedText, targetEmail);
          if (targetEmail && openedTargetState.hasExplicitEmail && !openedTargetState.matches) {
            continue;
          }
          if (bodyCode) {
            if (excludedCodeSet.has(bodyCode)) {
              log(`步骤 ${step}：跳过排除的验证码：${bodyCode}`, 'info');
              continue;
            }
            if (seenCodes.has(bodyCode)) {
              log(`步骤 ${step}：跳过已处理过的验证码：${bodyCode}`, 'info');
              continue;
            }
            seenCodes.add(bodyCode);
            persistSeenCodes();
            const source = useFallback && existingMailIds.has(itemId) ? '回退匹配邮件正文' : '新邮件正文';
            const timeLabel = itemTimestamp ? `，时间：${new Date(itemTimestamp).toLocaleString('zh-CN', { hour12: false })}` : '';
            log(`步骤 ${step}：已在邮件正文中找到验证码：${bodyCode}（来源：${source}${timeLabel}）`, 'ok');
            await sleep(1000);
            return { ok: true, code: bodyCode, emailTimestamp: Date.now() };
          }
        } finally {
          await returnToInboxAfterReading();
        }
      }
    }

    if (!targetEmail && attempt === fallbackAfter + 1) {
      log(`步骤 ${step}：连续 ${fallbackAfter} 次未发现新邮件，开始回退到首封匹配邮件`, 'warn');
    }

    if (attempt < maxAttempts) {
      await sleepRandom(intervalMs, intervalMs + 1200);
    }
  }

  throw new Error(
    `${(maxAttempts * intervalMs / 1000).toFixed(0)} 秒后仍未在 2925 邮箱中找到新的匹配邮件。请手动检查收件箱。`
  );
}

}
