// content/qq-mail.js — Content script for QQ Mail (steps 4, 7)
// Injected on: mail.qq.com, wx.mail.qq.com
// NOTE: all_frames: true
//
// Strategy for avoiding stale codes:
// 1. On poll start, snapshot all existing mail IDs as "old"
// 2. On each poll cycle, refresh inbox and look for NEW items (not in snapshot)
// 3. Only extract codes from NEW items that match sender/subject filters

const QQ_MAIL_PREFIX = '[MultiPage:qq-mail]';
const isTopFrame = window === window.top;

console.log(QQ_MAIL_PREFIX, 'Content script loaded on', location.href, 'frame:', isTopFrame ? 'top' : 'child');

function clickElement(element) {
  if (!element) return;
  if (typeof simulateClick === 'function') {
    simulateClick(element);
  } else {
    element.click();
  }
}

// ============================================================
// Message Handler
// ============================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'POLL_EMAIL') {
    if (!isTopFrame) {
      sendResponse({ ok: false, reason: 'wrong-frame' });
      return;
    }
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
    return true; // async response
  }
});

// ============================================================
// Get all current mail IDs from the list
// ============================================================

function getCurrentMailIds() {
  const ids = new Set();
  document.querySelectorAll('.mail-list-page-item[data-mailid]').forEach(item => {
    ids.add(item.getAttribute('data-mailid'));
  });
  return ids;
}

function findInboxEntry() {
  const selectors = [
    'a[href*="inbox" i]',
    '[class*="folder-item"][class*="inbox" i]',
    '[title="收件箱"]',
    '[aria-label*="收件箱"]',
    '[title*="Inbox" i]',
    '[aria-label*="Inbox" i]',
  ];

  for (const selector of selectors) {
    const candidate = document.querySelector(selector);
    if (candidate) return candidate;
  }

  return Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"], span, div'))
    .find((element) => /收件箱|inbox/i.test((element.textContent || element.getAttribute('title') || '').trim())) || null;
}

async function waitForMailListReady(timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (document.querySelectorAll('.mail-list-page-item[data-mailid]').length > 0) return true;
    await sleep(250);
  }
  return false;
}

async function returnToInboxAfterReading() {
  const inboxEntry = findInboxEntry();
  if (inboxEntry) {
    clickElement(inboxEntry);
  } else if (window.history.length > 1) {
    window.history.back();
  }

  await waitForMailListReady(5000);
}

async function openMailItemAndGetText(item) {
  clickElement(item);
  await sleep(1200);
  try {
    return document.body?.innerText || document.body?.textContent || '';
  } finally {
    await returnToInboxAfterReading();
  }
}

// ============================================================
// Email Polling
// ============================================================

async function handlePollEmail(step, payload) {
  const { senderFilters, subjectFilters, maxAttempts, intervalMs, excludeCodes = [] } = payload;
  const excludedCodeSet = new Set(excludeCodes.filter(Boolean));

  log(`步骤 ${step}：开始轮询邮箱（最多 ${maxAttempts} 次，每 ${intervalMs / 1000} 秒一次）`);

  // Wait for mail list to load
  try {
    await waitForElement('.mail-list-page-item', 10000);
    log(`步骤 ${step}：邮件列表已加载`);
  } catch {
    throw new Error('邮件列表未加载完成，请确认 QQ 邮箱已打开收件箱。');
  }

  // Step 1: Snapshot existing mail IDs BEFORE we start waiting for new email
  const existingMailIds = getCurrentMailIds();
  log(`步骤 ${step}：已将当前 ${existingMailIds.size} 封邮件标记为旧邮件快照`);

  // Fallback after just 3 attempts (~10s). In practice, the email is usually
  // already in the list but has the same mailid (page was already open).
  const FALLBACK_AFTER = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    log(`步骤 ${step}：正在轮询 QQ 邮箱，第 ${attempt}/${maxAttempts} 次`);

    // Refresh inbox (skip on first attempt, list is fresh)
    if (attempt > 1) {
      await refreshInbox();
      await sleep(800);
    }

    const allItems = document.querySelectorAll('.mail-list-page-item[data-mailid]');
    const useFallback = attempt > FALLBACK_AFTER;

    // Phase 1 (attempt 1~3): only look at NEW emails (not in snapshot)
    // Phase 2 (attempt 4+): fallback to first matching email in list
    for (const item of allItems) {
      const mailId = item.getAttribute('data-mailid');

      if (!useFallback && existingMailIds.has(mailId)) continue;

      const sender = (item.querySelector('.cmp-account-nick')?.textContent || '').toLowerCase();
      const subject = (item.querySelector('.mail-subject')?.textContent || '').toLowerCase();
      const digest = item.querySelector('.mail-digest')?.textContent || '';

      const senderMatch = senderFilters.some(f => sender.includes(f.toLowerCase()));
      const subjectMatch = subjectFilters.some(f => subject.includes(f.toLowerCase()));

      if (senderMatch || subjectMatch) {
        const code = extractVerificationCode(subject + ' ' + digest);
        if (code) {
          if (excludedCodeSet.has(code)) {
            log(`步骤 ${step}：跳过排除的验证码：${code}`, 'info');
            continue;
          }
          const source = useFallback && existingMailIds.has(mailId) ? '回退首封匹配邮件' : '新邮件';
          log(`步骤 ${step}：已找到验证码：${code}（来源：${source}，主题：${subject.slice(0, 40)}）`, 'ok');
          return { ok: true, code, emailTimestamp: Date.now(), mailId };
        }

        const openedText = await openMailItemAndGetText(item);
        const bodyCode = extractVerificationCode(openedText);
        if (bodyCode) {
          if (excludedCodeSet.has(bodyCode)) {
            log(`步骤 ${step}：跳过排除的验证码：${bodyCode}`, 'info');
            continue;
          }
          const source = useFallback && existingMailIds.has(mailId) ? '回退首封匹配邮件正文' : '新邮件正文';
          log(`步骤 ${step}：已在 QQ 邮件正文中找到验证码：${bodyCode}（来源：${source}，主题：${subject.slice(0, 40)}）`, 'ok');
          return { ok: true, code: bodyCode, emailTimestamp: Date.now(), mailId };
        }
      }
    }

    if (attempt === FALLBACK_AFTER + 1) {
      log(`步骤 ${step}：连续 ${FALLBACK_AFTER} 次未发现新邮件，开始回退到首封匹配邮件`, 'warn');
    }

    if (attempt < maxAttempts) {
      await sleep(intervalMs);
    }
  }

  throw new Error(
    `${(maxAttempts * intervalMs / 1000).toFixed(0)} 秒后仍未找到新的匹配邮件。` +
    '请手动检查 QQ 邮箱，邮件可能延迟到达或进入垃圾箱。'
  );
}

// ============================================================
// Inbox Refresh
// ============================================================

async function refreshInbox() {
  // Try multiple strategies to refresh the mail list

  // Strategy 1: Click any visible refresh button
  const refreshBtn = document.querySelector('[class*="refresh"], [title*="刷新"]');
  if (refreshBtn) {
    simulateClick(refreshBtn);
    console.log(QQ_MAIL_PREFIX, 'Clicked refresh button');
    await sleep(500);
    return;
  }

  // Strategy 2: Click inbox in sidebar to reload list
  const sidebarInbox = document.querySelector('a[href*="inbox"], [class*="folder-item"][class*="inbox"], [title="收件箱"]');
  if (sidebarInbox) {
    clickElement(sidebarInbox);
    console.log(QQ_MAIL_PREFIX, 'Clicked sidebar inbox');
    await sleep(500);
    return;
  }

  // Strategy 3: Click the folder name in toolbar
  const folderName = document.querySelector('.toolbar-folder-name');
  if (folderName) {
    simulateClick(folderName);
    console.log(QQ_MAIL_PREFIX, 'Clicked toolbar folder name');
    await sleep(500);
  }
}

// ============================================================
// Verification Code Extraction
// ============================================================

function extractVerificationCode(text) {
  const source = String(text || '');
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

  // Pattern 3: standalone 6-digit number (first occurrence)
  const match6 = source.match(/\b(\d{6})\b/);
  if (match6) return match6[1];

  return null;
}
