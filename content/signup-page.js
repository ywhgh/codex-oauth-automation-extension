// content/signup-page.js — Content script for OpenAI auth pages (steps 2, 3, 4-receive, 5)
// Injected on: auth0.openai.com, auth.openai.com, accounts.openai.com

console.log('[MultiPage:signup-page] Content script loaded on', location.href);

const runtimeApi = typeof getExtensionRuntime === 'function'
  ? getExtensionRuntime()
  : ((typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime)
    ? globalThis.browser.runtime
    : globalThis.chrome?.runtime);

function escapePatternKeyword(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildKeywordPattern(keywords, flags = 'iu') {
  return new RegExp(
    keywords
      .map((keyword) => escapePatternKeyword(keyword))
      .join('|'),
    flags
  );
}

function mergePatterns(...patterns) {
  const validPatterns = patterns.filter(Boolean);
  const flags = Array.from(new Set(validPatterns.flatMap((pattern) => String(pattern.flags || '').split('')))).join('');
  return new RegExp(validPatterns.map((pattern) => pattern.source).join('|'), flags || 'i');
}

function normalizePatternText(value) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';

  try {
    const folded = raw
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return folded && folded !== raw ? `${raw} ${folded}` : raw;
  } catch {
    return raw;
  }
}

// Listen for commands from Background
runtimeApi?.onMessage?.addListener((message, sender, sendResponse) => {
  if (
    message.type === 'EXECUTE_STEP'
    || message.type === 'FILL_CODE'
    || message.type === 'STEP8_FIND_AND_CLICK'
    || message.type === 'STEP8_GET_STATE'
    || message.type === 'STEP8_TRIGGER_CONTINUE'
    || message.type === 'GET_LOGIN_AUTH_STATE'
    || message.type === 'PREPARE_SIGNUP_VERIFICATION'
    || message.type === 'RESEND_VERIFICATION_CODE'
  ) {
    resetStopState();
    handleCommand(message).then((result) => {
      sendResponse({ ok: true, ...(result || {}) });
    }).catch(err => {
      if (isStopError(err)) {
        log(`步骤 ${message.step || 8}：已被用户停止。`, 'warn');
        sendResponse({ stopped: true, error: err.message });
        return;
      }

      if (message.type === 'STEP8_FIND_AND_CLICK') {
        log(`步骤 8：${err.message}`, 'error');
        sendResponse({ error: err.message });
        return;
      }

      reportError(message.step, err.message);
      sendResponse({ error: err.message });
    });
    return true;
  }
});

async function handleCommand(message) {
  switch (message.type) {
    case 'EXECUTE_STEP':
      switch (message.step) {
        case 2: return await step2_clickRegister();
        case 3: return await step3_fillEmailPassword(message.payload);
        case 5: return await step5_fillNameBirthday(message.payload);
        case 6: return await step6_login(message.payload);
        case 8: return await step8_findAndClick();
        default: throw new Error(`signup-page.js 不处理步骤 ${message.step}`);
      }
    case 'FILL_CODE':
      // Step 4 = signup code, Step 7 = login code (same handler)
      return await fillVerificationCode(message.step, message.payload);
    case 'GET_LOGIN_AUTH_STATE':
      return serializeLoginAuthState(inspectLoginAuthState());
    case 'PREPARE_SIGNUP_VERIFICATION':
      return await prepareSignupVerificationFlow(message.payload);
    case 'RESEND_VERIFICATION_CODE':
      return await resendVerificationCode(message.step);
    case 'STEP8_FIND_AND_CLICK':
      return await step8_findAndClick();
    case 'STEP8_GET_STATE':
      return getStep8State();
    case 'STEP8_TRIGGER_CONTINUE':
      return await step8_triggerContinue(message.payload);
  }
}

const VERIFICATION_CODE_INPUT_SELECTOR = [
  'input[name="code"]',
  'input[name="otp"]',
  'input[autocomplete="one-time-code"]',
  'input[type="text"][maxlength="6"]',
  'input[type="tel"][maxlength="6"]',
  'input[aria-label*="code" i]',
  'input[placeholder*="code" i]',
  'input[inputmode="numeric"]',
].join(', ');

const ONE_TIME_CODE_LOGIN_PATTERN = /使用一次性验证码登录|改用(?:一次性)?验证码(?:登录)?|使用验证码登录|一次性验证码|验证码登录|用(?:邮箱|电子邮件|邮件)(?:验证码|代码)登录|获取(?:邮箱|邮件)?验证码|发送(?:登录)?验证码|one[-\s]*time\s*(?:passcode|password|code)|use\s+(?:a\s+)?one[-\s]*time\s*(?:passcode|password|code)(?:\s+instead)?|use\s+(?:a\s+)?code(?:\s+instead)?|sign\s+in\s+with\s+(?:email|code)|email\s+(?:me\s+)?(?:a\s+)?code/i;

const RESEND_VERIFICATION_CODE_PATTERN = /重新发送(?:验证码|邮件)?|再次发送(?:验证码|邮件)?|重发(?:验证码|未收到的验证码|邮件)|重新获取(?:验证码|代码)|发送新(?:验证码|代码)|未收到(?:验证码|代码|邮件)|resend(?:\s+code)?|send\s+(?:a\s+)?new\s+code|send\s+(?:it\s+)?again|request\s+(?:a\s+)?new\s+code|didn'?t\s+receive/i;

const EXTRA_ONE_TIME_CODE_LOGIN_PATTERN = buildKeywordPattern([
  'iniciar sesion con codigo',
  'usar un codigo',
  'codigo de un solo uso',
  'continuer avec un code',
  'se connecter avec un code',
  'utiliser un code',
  'mit code anmelden',
  'code verwenden',
  'einmalcode',
  'entrar com codigo',
  'usar um codigo',
  'codigo de uso unico',
  'accedi con codice',
  'usa un codice',
  'codice monouso',
  'войти по коду',
  'одноразовый код',
  'код из email',
  'コードでログイン',
  'ワンタイムコード',
  'メールでコード',
  'log masuk dengan kod',
  'guna kod sekali guna',
  'kod sekali guna',
  'e-mel saya kod',
  '코드로 로그인',
  '일회용 코드',
  '이메일 코드',
  'kodla giris',
  'tek kullanimlik kod'
]);

const EXTRA_RESEND_VERIFICATION_CODE_PATTERN = buildKeywordPattern([
  'reenviar codigo',
  'reenviar correo',
  'solicitar un nuevo codigo',
  'renvoyer le code',
  'renvoyer un code',
  'envoyer un nouveau code',
  'code erneut senden',
  'neuen code senden',
  'codigo novamente',
  'invia di nuovo il codice',
  'reinvia codice',
  'отправить код повторно',
  'получить новый код',
  'コードを再送信',
  '新しいコードを送信',
  'hantar semula kod',
  'minta kod baharu',
  'hantar kod baharu',
  '코드 다시 보내기',
  '새 코드 보내기',
  'kodu yeniden gonder',
  'yeni kod gonder'
]);

const EXTRA_SIGNUP_ENTRY_PATTERN = buildKeywordPattern([
  'registrarse',
  'crear cuenta',
  'sinscrire',
  'creer un compte',
  'registrieren',
  'konto erstellen',
  'criar conta',
  'registrati',
  'crea account',
  'зарегистрироваться',
  'создать аккаунт',
  'アカウントを作成',
  '登録',
  'daftar',
  'cipta akaun',
  'buat akaun',
  '계정 만들기',
  '가입',
  'kayit ol',
  'hesap olustur'
]);

const EXTRA_LOGIN_PATTERN = buildKeywordPattern([
  'iniciar sesion',
  'connexion',
  'anmelden',
  'entrar',
  'accedi',
  'войти',
  'ログイン',
  'log masuk',
  '로그인',
  'giris yap'
]);

function isVisibleElement(el) {
  if (!el) return false;
  const style = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  return style.display !== 'none'
    && style.visibility !== 'hidden'
    && rect.width > 0
    && rect.height > 0;
}

function getVerificationCodeTarget() {
  const codeInput = document.querySelector(VERIFICATION_CODE_INPUT_SELECTOR);
  if (codeInput && isVisibleElement(codeInput)) {
    return { type: 'single', element: codeInput };
  }

  const singleInputs = Array.from(document.querySelectorAll('input[maxlength="1"]'))
    .filter(isVisibleElement);
  if (singleInputs.length >= 6) {
    return { type: 'split', elements: singleInputs };
  }

  return null;
}

function getActionText(el) {
  return normalizePatternText([
    el?.textContent,
    el?.value,
    el?.getAttribute?.('aria-label'),
    el?.getAttribute?.('title'),
  ]
    .filter(Boolean)
    .join(' ')
  );
}

function isActionEnabled(el) {
  return Boolean(el)
    && !el.disabled
    && el.getAttribute('aria-disabled') !== 'true';
}

function findOneTimeCodeLoginTrigger() {
  const candidates = document.querySelectorAll(
    'button, a, [role="button"], [role="link"], input[type="button"], input[type="submit"]'
  );

  for (const el of candidates) {
    if (!isVisibleElement(el)) continue;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;

    const text = getActionText(el);

    if (text && (ONE_TIME_CODE_LOGIN_PATTERN.test(text) || EXTRA_ONE_TIME_CODE_LOGIN_PATTERN.test(text))) {
      return el;
    }
  }

  return null;
}

function findResendVerificationCodeTrigger({ allowDisabled = false } = {}) {
  const candidates = document.querySelectorAll(
    'button, a, [role="button"], [role="link"], input[type="button"], input[type="submit"]'
  );

  for (const el of candidates) {
    if (!isVisibleElement(el)) continue;
    if (!allowDisabled && !isActionEnabled(el)) continue;

    const text = getActionText(el);
    if (text && (RESEND_VERIFICATION_CODE_PATTERN.test(text) || EXTRA_RESEND_VERIFICATION_CODE_PATTERN.test(text))) {
      return el;
    }
  }

  return null;
}

function isEmailVerificationPage() {
  return /\/email-verification(?:[/?#]|$)/i.test(location.pathname || '');
}

function isChatGptPage() {
  return /(^|\.)chatgpt\.com$/i.test(location.hostname || '');
}

function getElementHref(el) {
  const rawHref = el?.href || el?.getAttribute?.('href') || '';
  if (!rawHref) return '';

  try {
    return new URL(rawHref, location.href).toString();
  } catch {
    return rawHref;
  }
}

function scoreChatGptSignupCandidate(el) {
  if (!isVisibleElement(el) || !isActionEnabled(el)) return 0;

  const text = getActionText(el);
  const href = getElementHref(el);
  const combined = `${text} ${href}`.replace(/\s+/g, ' ').trim();
  if (!combined) return 0;

  const loginOnly = /(^|\b)(log\s*in|sign\s*in|登录|登入|登陆)(\b|$)/i.test(text)
    && !/sign\s*up|signup|register|注册/i.test(combined);
  if (loginOnly) return 0;

  if (/\/auth\/signup|[?&]signup=(?:true|1)\b|\/signup(?:[/?#]|$)|register/i.test(href)) {
    return 100;
  }
  if (/sign\s*up(?:\s*for\s*free)?|signup|register|create\s*(?:account|free account)|注册|免费注册|创建(?:账号|账户|帐户)/i.test(text)) {
    return 90;
  }
  if (/log\s*in\s*or\s*sign\s*up|sign\s*up\s*or\s*log\s*in|登录或注册|注册或登录/i.test(text)) {
    return 80;
  }
  if (/get\s*started|start\s*now|try\s*(?:chatgpt|it)?\s*first|开始使用|立即开始|先试用/i.test(text)) {
    return 50;
  }

  return 0;
}

function scoreChatGptSignupCandidate(el) {
  if (!isVisibleElement(el) || !isActionEnabled(el)) return 0;

  const text = getActionText(el);
  const href = getElementHref(el);
  const combined = `${text} ${href}`.replace(/\s+/g, ' ').trim();
  if (!combined) return 0;

  const loginOnly = (/(\b|^)(log\s*in|sign\s*in|登录|登入)(\b|$)/i.test(text) || EXTRA_LOGIN_PATTERN.test(text))
    && !(/sign\s*up|signup|register|注册/i.test(combined) || EXTRA_SIGNUP_ENTRY_PATTERN.test(combined));
  if (loginOnly) return 0;

  if (/\/auth\/signup|[?&]signup=(?:true|1)\b|\/signup(?:[/?#]|$)|register/i.test(href)) {
    return 100;
  }
  if (/sign\s*up(?:\s*for\s*free)?|signup|register|create\s*(?:account|free account)|注册|免费注册|创建(?:账号|帐户|账户)/i.test(text)
    || EXTRA_SIGNUP_ENTRY_PATTERN.test(text)) {
    return 90;
  }
  if (/log\s*in\s*or\s*sign\s*up|sign\s*up\s*or\s*log\s*in|登录或注册|注册或登录/i.test(text)
    || (EXTRA_LOGIN_PATTERN.test(text) && EXTRA_SIGNUP_ENTRY_PATTERN.test(text))) {
    return 80;
  }
  if (/get\s*started|start\s*now|try\s*(?:chatgpt|it)?\s*first|开始使用|立即开始|先试用/i.test(text)) {
    return 50;
  }

  return 0;
}

function findChatGptSignupTrigger() {
  const candidates = Array.from(document.querySelectorAll(
    'a, button, [role="button"], [role="link"], input[type="button"], input[type="submit"]'
  ));

  return candidates
    .map((el) => ({ el, score: scoreChatGptSignupCandidate(el) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)[0]?.el || null;
}

async function waitForChatGptSignupTrigger(timeout = 15000) {
  const start = Date.now();
  let loggedWaiting = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();
    const trigger = findChatGptSignupTrigger();
    if (trigger) return trigger;

    if (!loggedWaiting) {
      log('步骤 2：正在等待 ChatGPT 注册入口出现...');
      loggedWaiting = true;
    }
    await sleep(300);
  }

  throw new Error('未找到 ChatGPT 注册入口。URL: ' + location.href);
}

function isElementClickTargetAtPoint(el, topElement) {
  if (!el || !topElement) return false;
  if (topElement === el || el.contains?.(topElement)) return true;

  const tagName = String(topElement.tagName || '').toLowerCase();
  if (tagName === 'label' && topElement.contains?.(el)) return true;

  const id = el.id || '';
  if (id && topElement.getAttribute?.('for') === id) return true;

  const closestAction = topElement.closest?.('button, a, [role="button"], [role="link"], label');
  return closestAction === el
    || Boolean(closestAction?.contains?.(el) && String(closestAction.tagName || '').toLowerCase() === 'label');
}

function describeBlockingElement(el) {
  if (!el) return '';
  const parts = [String(el.tagName || '').toLowerCase()].filter(Boolean);
  if (el.id) parts.push(`#${el.id}`);
  const className = String(el.className || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .join('.');
  if (className) parts.push(`.${className}`);
  const text = (el.getAttribute?.('aria-label') || el.getAttribute?.('title') || el.textContent || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${parts.join('')}${text ? ` "${text}"` : ''}`;
}

function getClickPointCandidates(rect) {
  const left = Math.max(0, Math.min(window.innerWidth - 1, rect.left));
  const right = Math.max(0, Math.min(window.innerWidth - 1, rect.right));
  const top = Math.max(0, Math.min(window.innerHeight - 1, rect.top));
  const bottom = Math.max(0, Math.min(window.innerHeight - 1, rect.bottom));
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);

  return [
    [0.5, 0.5],
    [0.25, 0.5],
    [0.75, 0.5],
    [0.5, 0.25],
    [0.5, 0.75],
    [0.15, 0.5],
    [0.85, 0.5],
    [0.5, 0.15],
    [0.5, 0.85],
  ].map(([xRatio, yRatio]) => ({
    x: Math.max(0, Math.min(window.innerWidth - 1, Math.round(left + width * xRatio))),
    y: Math.max(0, Math.min(window.innerHeight - 1, Math.round(top + height * yRatio))),
  }));
}

function getBestElementClickPoint(el) {
  const rect = el?.getBoundingClientRect?.();
  if (!rect || !rect.width || !rect.height) {
    throw new Error('目标按钮没有可点击尺寸。URL: ' + location.href);
  }

  const candidates = getClickPointCandidates(rect);
  let fallback = null;

  for (const point of candidates) {
    const stack = typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(point.x, point.y)
      : [document.elementFromPoint(point.x, point.y)].filter(Boolean);
    const topElement = stack[0] || null;
    const reachable = stack.some((candidate) => isElementClickTargetAtPoint(el, candidate));

    if (isElementClickTargetAtPoint(el, topElement)) {
      return {
        ...point,
        obstructed: false,
        blockingElement: null,
      };
    }

    if (!fallback || reachable) {
      fallback = {
        ...point,
        obstructed: true,
        blockingElement: topElement,
        reachable,
      };
    }
  }

  return fallback || {
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    obstructed: true,
    blockingElement: document.elementFromPoint?.(rect.left + rect.width / 2, rect.top + rect.height / 2) || null,
    reachable: false,
  };
}

function getElementObstructionInfo(el) {
  try {
    const point = getBestElementClickPoint(el);
    return {
      obstructed: Boolean(point.obstructed),
      blockingElement: point.blockingElement ? describeBlockingElement(point.blockingElement) : '',
      point,
    };
  } catch {
    return {
      obstructed: false,
      blockingElement: '',
      point: null,
    };
  }
}

function dispatchPointerClick(el) {
  const point = getBestElementClickPoint(el);
  const eventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: point.x,
    clientY: point.y,
  };

  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    const event = typeof createPointerLikeEventCompat === 'function'
      ? createPointerLikeEventCompat(type, eventInit)
      : (type.startsWith('pointer') && typeof PointerEvent === 'function'
        ? new PointerEvent(type, eventInit)
        : new MouseEvent(type, eventInit));
    el.dispatchEvent(event);
  }
}

function getElementClickRect(el) {
  const rect = el?.getBoundingClientRect?.();
  if (!rect || !rect.width || !rect.height) {
    throw new Error('目标按钮没有可点击尺寸。URL: ' + location.href);
  }
  const point = getBestElementClickPoint(el);

  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    centerX: point.x,
    centerY: point.y,
    obstructed: Boolean(point.obstructed),
    blockingElement: point.blockingElement ? describeBlockingElement(point.blockingElement) : '',
  };
}

async function requestDebuggerClick(el, label = '调试器兜底点击') {
  const obstruction = getElementObstructionInfo(el);
  if (obstruction.obstructed) {
    log(`${label}：按钮坐标被 ${obstruction.blockingElement || '未知弹窗/浮层'} 遮挡，已改用可识别坐标兜底。`, 'warn');
  }

  const response = await (typeof sendRuntimeMessage === 'function'
    ? sendRuntimeMessage({
      type: 'DEBUGGER_CLICK',
      source: SCRIPT_SOURCE,
      payload: {
        label,
        rect: getElementClickRect(el),
      },
    })
    : chrome.runtime.sendMessage({
    type: 'DEBUGGER_CLICK',
    source: SCRIPT_SOURCE,
    payload: {
      label,
      rect: getElementClickRect(el),
    },
    }));

  if (response?.error) {
    throw new Error(response.error);
  }
}

const CHATGPT_SIGNUP_EMAIL_INPUT_SELECTOR = [
  'input[type="email"]',
  'input[inputmode="email" i]',
  'input[name="email"]',
  'input[name="username"]',
  'input[name*="email" i]',
  'input[id*="email" i]',
  'input[autocomplete="email"]',
  'input[placeholder*="email" i]',
  'input[placeholder*="e-mail" i]',
  'input[placeholder*="邮箱"]',
  'input[placeholder*="电子邮件"]',
  'input[aria-label*="email" i]',
  'input[aria-label*="邮箱"]',
  'input[aria-label*="电子邮件"]',
  'input[type="text"]',
  'input:not([type])',
].join(', ');

function normalizeEmailCandidateText(value) {
  return normalizePatternText(value);
}

function getInputLabelText(input) {
  const parts = [];
  const id = input?.id || '';
  if (id) {
    document.querySelectorAll('label').forEach((label) => {
      if (label.htmlFor === id) parts.push(label.textContent);
    });
  }
  const wrappingLabel = input?.closest?.('label');
  if (wrappingLabel) parts.push(wrappingLabel.textContent);
  return normalizeEmailCandidateText(parts.join(' '));
}

function getInputNearbyText(input) {
  const form = input?.closest?.('form');
  const dialog = input?.closest?.('[role="dialog"], dialog, [aria-modal="true"]');
  const container = form || dialog || input?.parentElement?.parentElement || input?.parentElement;
  return normalizeEmailCandidateText(container?.textContent || '');
}

function scoreSignupEmailInput(input) {
  if (!input || !isVisibleElement(input) || input.disabled || input.readOnly) return -1;

  const type = String(input.getAttribute('type') || input.type || 'text').toLowerCase();
  if (/^(password|tel|phone|checkbox|radio|hidden|button|submit|reset|file|date|number)$/i.test(type)) return -1;

  const name = String(input.getAttribute('name') || '').toLowerCase();
  const id = String(input.getAttribute('id') || '').toLowerCase();
  const autocomplete = String(input.getAttribute('autocomplete') || '').toLowerCase();
  const inputMode = String(input.getAttribute('inputmode') || '').toLowerCase();
  const placeholder = normalizeEmailCandidateText(input.getAttribute('placeholder') || '');
  const ariaLabel = normalizeEmailCandidateText(input.getAttribute('aria-label') || '');
  const labelText = getInputLabelText(input);
  const nearbyText = getInputNearbyText(input);
  const identityText = normalizeEmailCandidateText([
    type,
    name,
    id,
    autocomplete,
    inputMode,
    placeholder,
    ariaLabel,
    labelText,
  ].join(' '));
  const contextText = normalizeEmailCandidateText(`${identityText} ${nearbyText}`);

  if (/\b(code|otp|passcode|verification)\b|验证码|代码/.test(identityText)) return -1;
  if (/(phone|tel|mobile|手机号|手机|电话|name|first|last|birthday|age|搜索|search)/i.test(identityText)
    && !/(e-?mail|邮箱|电子邮件|username)/i.test(identityText)) {
    return -1;
  }

  let score = 0;
  if (type === 'email') score += 60;
  if (inputMode === 'email') score += 35;
  if (autocomplete === 'email') score += 40;
  if (/^(email|username)$/.test(name)) score += 38;
  if (/(email|username)/.test(name)) score += 28;
  if (/email/.test(id)) score += 25;
  if (/(e-?mail|email address|邮箱|电子邮件)/i.test(placeholder)) score += 45;
  if (/(e-?mail|email address|邮箱|电子邮件)/i.test(ariaLabel)) score += 35;
  if (/(e-?mail|email address|邮箱|电子邮件)/i.test(labelText)) score += 35;
  if (/log\s*in\s*or\s*sign\s*up|sign\s*up|create\s*account|注册|登录或注册|注册或登录/i.test(nearbyText)) score += 18;
  if (/continue|继续|下一步/.test(nearbyText)) score += 8;

  return score;
}

function findBestSignupEmailInput(selector = CHATGPT_SIGNUP_EMAIL_INPUT_SELECTOR, root = document) {
  const candidates = Array.from(root.querySelectorAll(selector))
    .map((input, index) => ({ input, score: scoreSignupEmailInput(input), index }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);

  return candidates[0]?.input || null;
}

function findChatGptSignupEmailInput() {
  return findBestSignupEmailInput(CHATGPT_SIGNUP_EMAIL_INPUT_SELECTOR);
}

async function waitForChatGptSignupDialog(timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    throwIfStopped();

    const emailInput = findChatGptSignupEmailInput();
    if (emailInput) {
      return emailInput;
    }

    await sleep(250);
  }

  throw new Error('已点击 ChatGPT 注册入口，但未看到邮箱输入框。URL: ' + location.href);
}

async function triggerChatGptSignup(registerBtn) {
  registerBtn.scrollIntoView?.({ block: 'center', inline: 'center' });
  registerBtn.focus?.();
  await humanPause(100, 250);

  try {
    dispatchPointerClick(registerBtn);
  } catch (err) {
    log(`步骤 2：指针事件点击失败：${err.message}`, 'warn');
  }

  try {
    simulateClick(registerBtn);
  } catch (err) {
    log(`步骤 2：常规点击失败：${err.message}`, 'warn');
  }

  try {
    await waitForChatGptSignupDialog(6000);
  } catch (firstErr) {
    log(`步骤 2：普通点击后未看到邮箱框，尝试调试器真实点击：${firstErr.message}`, 'warn');

    const latestRegisterBtn = document.contains(registerBtn)
      ? registerBtn
      : await waitForChatGptSignupTrigger(5000);

    await requestDebuggerClick(latestRegisterBtn, '步骤 2 ChatGPT 注册按钮真实点击');
    await waitForChatGptSignupDialog(15000);
  }

  log('步骤 2：已点击 ChatGPT 注册入口，并看到邮箱输入框');
  await reportComplete(2);
}

async function resendVerificationCode(step, timeout = 45000) {
  if (step === 7) {
    await waitForLoginVerificationPageReady();
  }

  const start = Date.now();
  let action = null;
  let loggedWaiting = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();
    action = findResendVerificationCodeTrigger({ allowDisabled: true });

    if (action && isActionEnabled(action)) {
      log(`步骤 ${step}：重新发送验证码按钮已可用。`);
      await humanPause(350, 900);
      simulateClick(action);
      await sleep(1200);
      return {
        resent: true,
        buttonText: getActionText(action),
      };
    }

    if (action && !loggedWaiting) {
      loggedWaiting = true;
      log(`步骤 ${step}：正在等待重新发送验证码按钮变为可点击...`);
    }

    await sleep(250);
  }

  throw new Error('无法点击重新发送验证码按钮。URL: ' + location.href);
}

// ============================================================
// Step 2: Click Register
// ============================================================

async function step2_clickRegister() {
  log(isChatGptPage() ? '步骤 2：正在查找 ChatGPT 注册入口...' : '步骤 2：正在查找注册按钮...');

  let registerBtn = null;
  if (isChatGptPage()) {
    const existingEmailInput = findChatGptSignupEmailInput();
    if (existingEmailInput) {
      log('步骤 2：ChatGPT 注册弹窗已打开，并已看到邮箱输入框。');
      await reportComplete(2, { signupDialogReady: true, url: location.href });
      return { signupDialogReady: true, url: location.href };
    }

    registerBtn = await waitForChatGptSignupTrigger();
  } else {
    try {
      registerBtn = await waitForElementByText(
        'a, button, [role="button"], [role="link"]',
        /sign\s*up|register|create\s*account|注册|crear\s+cuenta|sinscrire|creer\s+un\s+compte|registrieren|konto\s+erstellen|criar\s+conta|crea\s+account|зарегистрироваться|создать\s+аккаунт|アカウントを作成|계정\s*만들기|가입|daftar|cipta\s+akaun|buat\s+akaun/i,
        10000
      );
    } catch {
      // Some pages may have a direct link
      try {
        registerBtn = await waitForElement('a[href*="signup"], a[href*="register"]', 5000);
      } catch {
        throw new Error(
          '未找到注册按钮。' +
          '请在 DevTools 中检查认证页面 DOM。URL: ' + location.href
        );
      }
    }
  }

  await humanPause(450, 1200);
  if (isChatGptPage()) {
    await triggerChatGptSignup(registerBtn);
  } else {
    await reportComplete(2);
    simulateClick(registerBtn);
    log('步骤 2：已点击注册按钮');
  }
}

// ============================================================
// Step 2: Submit signup email
// ============================================================

const SIGNUP_EMAIL_INPUT_SELECTOR = [
  'input[type="email"]',
  'input[name="email"]',
  'input[name="username"]',
  'input[id*="email" i]',
  'input[autocomplete="email"]',
  'input[placeholder*="email" i]',
  'input[placeholder*="邮箱"]',
].join(', ');

const SIGNUP_ACTION_SELECTOR = [
  'button',
  'a',
  '[role="button"]',
  '[role="link"]',
  '[data-dd-action-name]',
  'input[type="button"]',
  'input[type="submit"]',
].join(', ');

const SIGNUP_CONTINUE_PATTERN = /continue|next|submit|sign\s*up|create(?:\s*(?:account|free\s*account))?|register|finish|done|agree|confirm|verify|authorize|继续|下一步|提交|注册|创建|完成|同意|确认|确定|验证|授权/i;
const SOCIAL_AUTH_ACTION_PATTERN = /google|apple|phone|microsoft|github|sso|手机号|手机|电话/i;
const EXTRA_SIGNUP_CONTINUE_PATTERN = buildKeywordPattern([
  'continuar',
  'siguiente',
  'registrarse',
  'crear cuenta',
  'crear',
  'finalizar',
  'aceptar',
  'confirmar',
  'verificar',
  'autorizar',
  'continuer',
  'suivant',
  'sinscrire',
  'creer',
  'terminer',
  'accepter',
  'confirmer',
  'verifier',
  'autoriser',
  'weiter',
  'fortfahren',
  'registrieren',
  'erstellen',
  'fertig',
  'zustimmen',
  'bestatigen',
  'verifizieren',
  'autorisieren',
  'prosseguir',
  'seguinte',
  'criar conta',
  'criar',
  'finalizar',
  'aceitar',
  'confirmar',
  'verificar',
  'autorizar',
  'avanti',
  'continua',
  'registrati',
  'crea',
  'fine',
  'accetta',
  'conferma',
  'verifica',
  'autorizza',
  'продолжить',
  'далее',
  'отправить',
  'зарегистрироваться',
  'создать',
  'завершить',
  'согласен',
  'подтвердить',
  'проверить',
  'разрешить',
  'авторизовать',
  '次へ',
  '続行',
  '送信',
  '登録',
  '作成',
  '完了',
  '同意',
  '確認',
  '検証',
  '許可',
  '承認',
  'teruskan',
  'seterusnya',
  'hantar',
  'daftar',
  'cipta akaun',
  'buat akaun',
  'selesai',
  'setuju',
  'sahkan',
  'benarkan',
  '계속',
  '다음',
  '제출',
  '가입',
  '등록',
  '생성',
  '완료',
  '동의',
  '확인',
  '인증',
  '허용',
  'devam',
  'ileri',
  'gonder',
  'kayit ol',
  'olustur',
  'bitir',
  'kabul et',
  'onayla',
  'dogrula'
]);

function getVisibleElements(selector, root = document) {
  return Array.from(root.querySelectorAll(selector)).filter(isVisibleElement);
}

function getFirstVisibleElement(selector, root = document) {
  return getVisibleElements(selector, root)[0] || null;
}

async function waitForVisibleElement(selector, timeout = 10000, label = selector) {
  const start = Date.now();
  let logged = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();
    const element = getFirstVisibleElement(selector);
    if (element) return element;

    if (!logged) {
      log(`正在等待可见元素：${label}...`);
      logged = true;
    }
    await sleep(200);
  }

  throw new Error(`未找到可见元素：${label}。URL: ${location.href}`);
}

function getVisibleSignupEmailInput() {
  return findBestSignupEmailInput(SIGNUP_EMAIL_INPUT_SELECTOR);
}

async function waitForSignupEmailInput(timeout = 12000) {
  const start = Date.now();
  let logged = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();
    const input = getVisibleSignupEmailInput();
    if (input) return input;

    if (!logged) {
      log('正在等待可识别的邮箱输入框...');
      logged = true;
    }
    await sleep(200);
  }

  throw new Error('未找到可识别的邮箱输入框。URL: ' + location.href);
}

function findSignupSubmitAction(pattern = SIGNUP_CONTINUE_PATTERN, options = {}) {
  const { allowDisabled = false, root = document } = options;
  const candidates = Array.from(root.querySelectorAll(SIGNUP_ACTION_SELECTOR))
    .filter((el) => isVisibleElement(el))
    .filter((el) => allowDisabled || isActionEnabled(el))
    .filter((el) => !SOCIAL_AUTH_ACTION_PATTERN.test(getActionText(el)));

  const scored = candidates.map((el, index) => {
    const text = getActionText(el);
    const tagName = String(el.tagName || '').toLowerCase();
    const role = String(el.getAttribute?.('role') || '').toLowerCase();
    const type = String(el.getAttribute?.('type') || el.type || '').toLowerCase();
    const ddActionName = el.getAttribute?.('data-dd-action-name') || '';
    const likelyAction = ['button', 'a', 'input'].includes(tagName)
      || role === 'button'
      || role === 'link'
      || el.tabIndex >= 0
      || typeof el.onclick === 'function';
    let score = 0;

    if (!likelyAction) return { el, score, index };
    if (matchesSignupContinuePattern(text, pattern)) score += 40;
    if (ddActionName && matchesSignupContinuePattern(ddActionName, pattern)) score += 30;
    if (type === 'submit') score += 20;
    if (el.tagName === 'BUTTON') score += 5;

    return { el, score, index };
  }).filter((item) => item.score > 0);

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored[0]?.el || null;
}

async function waitForSignupActionEnabled(action, timeout = 15000, label = '按钮') {
  const start = Date.now();
  let logged = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();
    if (!action || !document.contains(action)) {
      throw new Error(`${label} 已从页面移除。URL: ${location.href}`);
    }
    if (isActionEnabled(action)) return action;

    if (!logged) {
      log(`正在等待${label}变为可点击...`);
      logged = true;
    }
    await sleep(200);
  }

  throw new Error(`${label}长时间不可点击。URL: ${location.href}`);
}

async function clickSignupAction(action, label = '按钮') {
  if (!action) throw new Error(`无法点击空的${label}。`);

  action.scrollIntoView?.({ block: 'center', inline: 'center' });
  action.focus?.();
  await humanPause(250, 700);

  const obstruction = getElementObstructionInfo(action);
  if (obstruction.obstructed) {
    log(`${label}当前被 ${obstruction.blockingElement || '弹窗/浮层'} 遮挡，将使用 DOM 事件兜底触发。`, 'warn');
  }

  try {
    dispatchPointerClick(action);
  } catch (err) {
    log(`${label}指针点击失败，改用普通点击：${err.message}`, 'warn');
    simulateClick(action);
  }
}

async function waitForSignupPasswordInput(timeout = 25000) {
  const start = Date.now();
  let logged = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();

    const passwordInput = getSignupPasswordInput();
    if (passwordInput) return passwordInput;

    if (isVerificationPageStillVisible() || isStep5Ready()) {
      throw new Error('页面已越过密码输入阶段，未发现可填写的密码框。URL: ' + location.href);
    }

    if (!logged) {
      log('步骤 3：正在等待密码输入框出现...');
      logged = true;
    }
    await sleep(250);
  }

  throw new Error('长时间未找到密码输入框。URL: ' + location.href);
}

async function waitForPasswordOrEnabledAction(action, timeout = 25000, label = '按钮') {
  const start = Date.now();
  let logged = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();

    const passwordInput = getSignupPasswordInput();
    if (passwordInput) return { passwordInput };

    if (action && document.contains(action) && isActionEnabled(action)) {
      return { action };
    }

    if (!logged) {
      log(`步骤 2：正在等待${label}可点击或验证码页出现...`);
      logged = true;
    }
    await sleep(200);
  }

  throw new Error(`${label}长时间不可点击，且未进入验证码页。URL: ${location.href}`);
}

async function waitForSignupPasswordSubmitOutcome(timeout = 8000) {
  const start = Date.now();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    const snapshot = inspectSignupVerificationState();
    if (snapshot.state === 'verification' || snapshot.state === 'step5' || snapshot.state === 'error' || snapshot.state === 'email_exists') {
      return snapshot;
    }
    await sleep(250);
  }

  return inspectSignupVerificationState();
}

async function fillSignupPasswordInputRobustly(passwordInput, password) {
  const expectedPassword = String(password || '');
  if (!passwordInput) {
    return false;
  }

  passwordInput.scrollIntoView?.({ block: 'center', inline: 'center' });
  passwordInput.focus?.();
  await humanPause(250, 650);
  fillInput(passwordInput, expectedPassword);
  await sleep(250);

  if ((passwordInput.value || '') === expectedPassword) {
    passwordInput.dispatchEvent(new Event('blur', { bubbles: true }));
    await sleep(120);
    return true;
  }

  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  if (typeof nativeInputValueSetter !== 'function') {
    return (passwordInput.value || '') === expectedPassword;
  }

  nativeInputValueSetter.call(passwordInput, '');
  passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(60);

  for (const char of expectedPassword) {
    try {
      passwordInput.dispatchEvent(
        typeof createKeyboardEventCompat === 'function'
          ? createKeyboardEventCompat('keydown', { bubbles: true, key: char })
          : new KeyboardEvent('keydown', { bubbles: true, key: char })
      );
    } catch {}
    try {
      passwordInput.dispatchEvent(
        typeof createInputEventCompat === 'function'
          ? createInputEventCompat('beforeinput', {
            bubbles: true,
            cancelable: true,
            data: char,
            inputType: 'insertText',
          })
          : new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            data: char,
            inputType: 'insertText',
          })
      );
    } catch {}

    nativeInputValueSetter.call(passwordInput, `${passwordInput.value || ''}${char}`);

    try {
      passwordInput.dispatchEvent(
        typeof createInputEventCompat === 'function'
          ? createInputEventCompat('input', {
            bubbles: true,
            data: char,
            inputType: 'insertText',
          })
          : new InputEvent('input', {
            bubbles: true,
            data: char,
            inputType: 'insertText',
          })
      );
    } catch {
      passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    try {
      passwordInput.dispatchEvent(
        typeof createKeyboardEventCompat === 'function'
          ? createKeyboardEventCompat('keyup', { bubbles: true, key: char })
          : new KeyboardEvent('keyup', { bubbles: true, key: char })
      );
    } catch {}
    await sleep(35);
  }

  passwordInput.dispatchEvent(new Event('change', { bubbles: true }));
  passwordInput.dispatchEvent(new Event('blur', { bubbles: true }));
  await sleep(180);
  return (passwordInput.value || '') === expectedPassword;
}

async function tryAutoHandleSignupPasswordAfterEmailSubmit(password, options = {}) {
  const {
    initialSnapshot = null,
    detectionTimeout = 12000,
    strict = false,
  } = options;

  let snapshot = initialSnapshot;
  if (!snapshot) {
    snapshot = await waitForSignupVerificationTransition(detectionTimeout);
  }

  if (snapshot.state === 'step5') {
    return { alreadyVerified: true };
  }

  if (snapshot.state === 'verification') {
    return {};
  }

  if (snapshot.state === 'unknown') {
    if (strict) {
      log('步骤 2：提交邮箱后页面仍在切换，暂不立即判失败，后续步骤会继续自动恢复。', 'warn');
      return { transitionPending: true };
    }
    if (strict) {
      throw new Error(`步骤 2：提交邮箱后长时间未进入密码页或验证码页。URL: ${location.href}`);
    }
    return { transitionPending: true };
  }

  if (snapshot.state === 'email_exists') {
    throw new Error('当前邮箱已存在，需要重新开始新一轮。');
  }

  if (snapshot.state !== 'password') {
    return {};
  }

  let passwordInput = snapshot.passwordInput || getSignupPasswordInput();
  if (!passwordInput && hasSignupPasswordPageSignals()) {
    passwordInput = await waitForSignupPasswordInput(5000).catch(() => null);
  }
  const result = { reachedPasswordPage: true };
  if (!passwordInput) {
    if (strict) {
      log('步骤 2：已识别为密码页，但密码框还不稳定，后续步骤会继续自动恢复。', 'warn');
      return {
        ...result,
        passwordInputMissing: true,
      };
    }
    if (strict) {
      throw new Error(`步骤 2：已识别为密码页，但未找到可填写的密码输入框。URL: ${location.href}`);
    }
    return {
      ...result,
      passwordInputMissing: true,
    };
  }

  if (!password) {
    if (strict) {
      throw new Error(`步骤 2：当前已进入密码页，但没有可用密码。URL: ${location.href}`);
    }
    log('步骤 2：邮箱提交后进入密码页，但当前没有可用密码，后续步骤会继续尝试恢复。', 'warn');
    return result;
  }

  if ((passwordInput.value || '') !== password) {
    log('步骤 2：邮箱提交后进入密码页，正在自动填写密码...', 'info');
    const filled = await fillSignupPasswordInputRobustly(passwordInput, password);
    if (!filled && strict) {
      log('步骤 2：密码输入后校验未通过，先交给后续恢复流程继续处理。', 'warn');
      return {
        ...result,
        passwordFillNeedsRecovery: true,
      };
    }
    if (!filled && strict) {
      throw new Error(`步骤 2：密码框填写后值校验失败。URL: ${location.href}`);
    }
    if (!filled) {
      return {
        ...result,
        passwordFillNeedsRecovery: true,
      };
    }
  }

  let submitButton = snapshot.submitButton || getSignupPasswordSubmitButton({ allowDisabled: true });
  if (submitButton && !isActionEnabled(submitButton)) {
    try {
      submitButton = await waitForSignupActionEnabled(submitButton, 5000, '密码 Continue 按钮');
    } catch {
      submitButton = getSignupPasswordSubmitButton({ allowDisabled: false });
    }
  }

  if (!submitButton || !isActionEnabled(submitButton)) {
    if (strict) {
      log('步骤 2：密码页已出现，但继续按钮暂不可用，后续步骤会继续自动恢复。', 'warn');
      return result;
    }
    if (strict) {
      throw new Error(`步骤 2：密码页已出现，但未找到可点击的继续按钮。URL: ${location.href}`);
    }
    log('步骤 2：密码页已出现，但“继续”按钮暂不可用，后续步骤会继续自动恢复。', 'warn');
    return result;
  }

  log('步骤 2：正在自动提交密码并继续进入验证码页...', 'info');
  await humanPause(300, 800);
  const signupVerificationRequestedAt = Date.now();
  await clickSignupAction(submitButton, '密码 Continue 按钮');

  const outcome = await waitForSignupPasswordSubmitOutcome(8000);
  if (outcome.state === 'verification') {
    log('步骤 2：密码已自动提交，已进入注册验证码页。', 'ok');
    return {
      ...result,
      passwordAutoSubmitted: true,
      signupVerificationRequestedAt,
    };
  }

  if (outcome.state === 'step5') {
    log('步骤 2：密码已自动提交，页面已进入下一阶段。', 'ok');
    return {
      ...result,
      passwordAutoSubmitted: true,
      signupVerificationRequestedAt,
      alreadyVerified: true,
    };
  }

  if (outcome.state === 'email_exists') {
    throw new Error('当前邮箱已存在，需要重新开始新一轮。');
  }

  if (outcome.state === 'error') {
    if (strict) {
      log('步骤 2：密码提交后进入异常页，先交给后续恢复流程继续处理。', 'warn');
      return {
        ...result,
        passwordAutoSubmitted: true,
        signupVerificationRequestedAt,
        passwordSubmitNeedsRecovery: true,
      };
    }
    if (strict) {
      throw new Error(`步骤 2：密码提交后进入异常页，未能完成邮箱/密码提交。URL: ${location.href}`);
    }
    log('步骤 2：密码提交后进入异常页，后续步骤会继续自动恢复。', 'warn');
    return {
      ...result,
      passwordAutoSubmitted: true,
      signupVerificationRequestedAt,
      passwordSubmitNeedsRecovery: true,
    };
  }

  if (outcome.state === 'password') {
    if (strict) {
      log('步骤 2：密码提交后仍停留在密码页，后续步骤会继续自动恢复。', 'warn');
      return {
        ...result,
        passwordAutoSubmitted: true,
        signupVerificationRequestedAt,
        passwordSubmitNeedsRecovery: true,
      };
    }
    if (strict) {
      throw new Error(`步骤 2：密码已填写，但提交后页面仍停留在密码页。URL: ${location.href}`);
    }
    return {
      ...result,
      passwordAutoSubmitted: true,
      signupVerificationRequestedAt,
      passwordSubmitNeedsRecovery: true,
    };
  }

  if (outcome.state === 'unknown') {
    if (strict) {
      log('步骤 2：密码提交后页面仍在切换，先不判失败，后续步骤会继续自动恢复。', 'warn');
      return {
        ...result,
        passwordAutoSubmitted: true,
        signupVerificationRequestedAt,
        passwordSubmitNeedsRecovery: true,
      };
    }
    if (strict) {
      throw new Error(`步骤 2：密码提交后长时间未进入验证码页。URL: ${location.href}`);
    }
    return {
      ...result,
      passwordAutoSubmitted: true,
      signupVerificationRequestedAt,
      passwordSubmitNeedsRecovery: true,
    };
  }

  log('步骤 2：密码提交后页面仍在切换中，后续步骤会继续自动恢复。', 'warn');
  return {
    ...result,
    passwordAutoSubmitted: true,
    signupVerificationRequestedAt,
    passwordSubmitNeedsRecovery: true,
  };
}

async function fillAndSubmitSignupEmail(emailInput, email, options = {}) {
  const {
    waitForPassword = true,
    reportBeforeSubmit = null,
    password = '',
    autoHandlePassword = false,
    strictPasswordHandling = false,
  } = options;
  const form = emailInput.closest('form') || document;
  const currentValue = (emailInput.value || '').trim();
  const expectedEmail = String(email || '').trim();
  const sameEmail = (value) => String(value || '').trim().toLowerCase() === expectedEmail.toLowerCase();

  await humanPause(350, 900);
  emailInput.scrollIntoView?.({ block: 'center', inline: 'center' });
  emailInput.focus?.();
  if (!sameEmail(currentValue)) {
    fillInput(emailInput, expectedEmail);
    await sleep(250);
  } else {
    log('步骤 2：邮箱已在输入框中，准备提交...');
  }

  if (!sameEmail(emailInput.value)) {
    fillInput(emailInput, expectedEmail);
    await sleep(250);
  }

  if (!sameEmail(emailInput.value)) {
    throw new Error(`邮箱输入框值校验失败。期望 ${expectedEmail}，实际 ${(emailInput.value || '空')}。URL: ${location.href}`);
  }

  const submitBtn = findSignupSubmitAction(SIGNUP_CONTINUE_PATTERN, {
    allowDisabled: true,
    root: form,
  }) || findSignupSubmitAction(SIGNUP_CONTINUE_PATTERN, { allowDisabled: true });

  if (!submitBtn) {
    throw new Error('未找到邮箱 Continue 按钮。URL: ' + location.href);
  }

  const ready = await waitForPasswordOrEnabledAction(submitBtn, 20000, '邮箱 Continue 按钮');
  if (ready.passwordInput) {
    const result = autoHandlePassword
      ? await tryAutoHandleSignupPasswordAfterEmailSubmit(password, {
        initialSnapshot: {
          state: 'password',
          passwordInput: ready.passwordInput,
          submitButton: getSignupPasswordSubmitButton({ allowDisabled: true }),
        },
        strict: strictPasswordHandling,
      })
      : { reachedPasswordPage: true };
    if (!waitForPassword && reportBeforeSubmit?.step) {
      await reportComplete(reportBeforeSubmit.step, {
        ...(reportBeforeSubmit.payload || {}),
        ...result,
      });
    }
    return waitForPassword ? ready.passwordInput : result;
  }

  if (!sameEmail(emailInput.value)) {
    throw new Error(`点击继续前邮箱值发生变化。期望 ${expectedEmail}，实际 ${(emailInput.value || '空')}。URL: ${location.href}`);
  }

  await clickSignupAction(ready.action || submitBtn, '邮箱 Continue 按钮');
  log('步骤 2：邮箱已提交');

  if (!waitForPassword) {
    const postSubmitResult = autoHandlePassword
      ? await tryAutoHandleSignupPasswordAfterEmailSubmit(password, {
        strict: strictPasswordHandling,
      })
      : {};
    if (reportBeforeSubmit?.step) {
      await reportComplete(reportBeforeSubmit.step, {
        ...(reportBeforeSubmit.payload || {}),
        ...postSubmitResult,
      });
    }
    return postSubmitResult;
  }

  if (reportBeforeSubmit?.step) {
    await reportComplete(reportBeforeSubmit.step, reportBeforeSubmit.payload || {});
  }

  return waitForSignupPasswordInput(30000);
}

async function submitChatGptSignupEmail(payload) {
  const { email, password } = payload;
  if (!email) throw new Error('未提供邮箱地址，请先在侧边栏粘贴邮箱。');

  log(`步骤 2：正在 ChatGPT 弹窗填写邮箱，并准备接续密码：${email}`);
  const emailInput = getVisibleSignupEmailInput() || await waitForSignupEmailInput(15000);
  const initialSignupVerificationRequestedAt = Date.now();
  const submitResult = await fillAndSubmitSignupEmail(emailInput, email, {
    waitForPassword: false,
    password,
    autoHandlePassword: true,
    strictPasswordHandling: true,
    reportBeforeSubmit: {
      step: 3,
      payload: { email, signupVerificationRequestedAt: initialSignupVerificationRequestedAt, emailOnly: true, source: 'chatgpt-page' },
    },
  });
  const signupVerificationRequestedAt = submitResult?.signupVerificationRequestedAt || initialSignupVerificationRequestedAt;

  return {
    ...(submitResult || {}),
    emailSubmitted: true,
    signupVerificationRequestedAt,
    source: 'chatgpt-page',
    url: location.href,
  };
}

async function step3_fillEmailPassword(payload) {
  const { email, password } = payload;
  if (!email) throw new Error('未提供邮箱地址，请先在侧边栏粘贴邮箱。');

  const signupSnapshot = inspectSignupVerificationState();
  if (signupSnapshot.state === 'password') {
    log('步骤 2：当前页面已进入密码页，正在直接接续密码提交流程...', 'info');
    const passwordResult = await tryAutoHandleSignupPasswordAfterEmailSubmit(password, {
      initialSnapshot: signupSnapshot,
      strict: true,
    });
    await reportComplete(3, {
      email,
      emailOnly: true,
      ...(passwordResult || {}),
    });
    return {
      ...(passwordResult || {}),
      emailSubmitted: true,
      emailOnly: true,
    };
  }

  if (isVerificationPageStillVisible()) {
    const signupVerificationRequestedAt = Date.now();
    log('步骤 2：当前已在注册验证码页，直接进入获取验证码。', 'ok');
    await reportComplete(3, {
      email,
      signupVerificationRequestedAt,
      alreadyOnVerificationPage: true,
      emailOnly: true,
    });
    return { alreadyOnVerificationPage: true, signupVerificationRequestedAt };
  }

  if (isStep5Ready()) {
    log('步骤 2：页面已越过邮箱提交阶段，本步骤按已完成处理。', 'ok');
    await reportComplete(3, { email, alreadyVerified: true, emailOnly: true });
    return { alreadyVerified: true };
  }

  if (isChatGptPage() || payload.phase === 'email') {
    return submitChatGptSignupEmail(payload);
  }

  log(`步骤 2：正在填写注册邮箱，并准备接续密码：${email}`);
  const emailInput = getVisibleSignupEmailInput() || await waitForSignupEmailInput(15000).catch(() => null);
  if (!emailInput) {
    if (isVerificationPageStillVisible()) {
      const alreadyRequestedAt = Date.now();
      await reportComplete(3, {
        email,
        signupVerificationRequestedAt: alreadyRequestedAt,
        alreadyOnVerificationPage: true,
        emailOnly: true,
      });
      return { alreadyOnVerificationPage: true, signupVerificationRequestedAt: alreadyRequestedAt };
    }
    throw new Error('未找到可填写的邮箱输入框。URL: ' + location.href);
  }

  const initialSignupVerificationRequestedAt = Date.now();
  const submitResult = await fillAndSubmitSignupEmail(emailInput, email, {
    waitForPassword: false,
    password,
    autoHandlePassword: true,
    strictPasswordHandling: true,
    reportBeforeSubmit: {
      step: 3,
      payload: { email, signupVerificationRequestedAt: initialSignupVerificationRequestedAt, emailOnly: true },
    },
  });
  const signupVerificationRequestedAt = submitResult?.signupVerificationRequestedAt || initialSignupVerificationRequestedAt;

  return { ...(submitResult || {}), emailSubmitted: true, signupVerificationRequestedAt, emailOnly: true };
}

// ============================================================
// Fill Verification Code (used by step 4 and step 7)
// ============================================================

const INVALID_VERIFICATION_CODE_PATTERN = /代码不正确|验证码不正确|验证码错误|code\s+(?:is\s+)?incorrect|invalid\s+code|incorrect\s+code|try\s+again/i;
const VERIFICATION_PAGE_PATTERN = /检查您的收件箱|输入我们刚刚向|重新发送电子邮件|重新发送验证码|代码不正确|email\s+verification|check\s+your\s+inbox|enter\s+the\s+code|we\s+just\s+sent|we\s+emailed|resend/i;
const OAUTH_CONSENT_PAGE_PATTERN = /使用\s*ChatGPT\s*登录到\s*Codex|sign\s+in\s+to\s+codex(?:\s+with\s+chatgpt)?|login\s+to\s+codex|log\s+in\s+to\s+codex|authorize|授权/i;
const OAUTH_CONSENT_FORM_SELECTOR = 'form[action*="/sign-in-with-chatgpt/" i][action*="/consent" i]';
const CONTINUE_ACTION_PATTERN = /继续|下一步|同意|授权|确认|确定|允许|continue|next|agree|allow|authorize|confirm/i;
const ADD_PHONE_PAGE_PATTERN = /add[\s-]*phone|添加手机号|手机号码|手机号|phone\s+number|telephone/i;
const STEP5_SUBMIT_ERROR_PATTERN = /无法根据该信息创建帐户|请重试|unable\s+to\s+create\s+(?:your\s+)?account|couldn'?t\s+create\s+(?:your\s+)?account|something\s+went\s+wrong|invalid\s+(?:birthday|birth|date)|生日|出生日期/i;
const STEP5_CONSENT_PAGE_PATTERN = /i\s+agree\s+to\s+all|all\s+of\s+the\s+following|collection\s+and\s+use\s+of\s+personal\s+information|third[-\s]*party\s+provision\s+of\s+personal\s+information|overseas\s+transfer\s+of\s+personal\s+information|personal\s+information\s*\(\s*mandatory\s*\)|korea\s+addendum|please\s+accept\s+to\s+continue|我同意以下所有|同意以下所有|以下所有各项|收集和使用个人信息|向第三方提供个人信息|向海外传输个人信息|个人信息\s*（?\s*强制\s*）?|请接受以继续|请同意/i;
const STEP5_CONSENT_AGREE_ALL_PATTERN = /i\s+agree\s+to\s+all|all\s+of\s+the\s+following|我同意.*(?:所有|全部)|同意以下所有|以下所有各项|全部同意|全选/i;
const STEP5_CONSENT_REQUIRED_PATTERN = /i\s+agree\s+to\s+all|all\s+of\s+the\s+following|collection\s+and\s+use\s+of\s+personal\s+information|third[-\s]*party\s+provision\s+of\s+personal\s+information|overseas\s+transfer\s+of\s+personal\s+information|personal\s+information\s*\(\s*mandatory\s*\)|mandatory|required|我同意.*(?:所有|全部)|同意以下所有|以下所有各项|收集和使用个人信息|向第三方提供个人信息|向海外传输个人信息|个人信息\s*（?\s*强制\s*）?|强制|必需|必填|必须/i;
const STEP5_CONSENT_OPTIONAL_PATTERN = /optional|marketing|newsletter|promotion|promotional|advertising|可选|营销|推广|促销|广告|订阅/i;
const STEP5_CONSENT_ERROR_PATTERN = /please\s+accept\s+to\s+continue|please\s+accept|must\s+accept|accept\s+.*continue|agree\s+.*continue|required\s+.*accept|required\s+.*agree|请接受以继续|请先接受|请同意|必须(?:接受|同意)|需要(?:接受|同意)|请勾选/i;
const STEP5_ONBOARDING_PAGE_PATTERN = /是什么促使你使用\s*chatgpt|what\s+brings\s+you\s+to\s+chatgpt|how\s+will\s+you\s+use\s+chatgpt|which\s+best\s+describes\s+you|学校|工作|个人任务|乐趣和娱乐|其他|for\s+school|for\s+work|personal\s+tasks?|fun\s*(?:and|&)?\s*entertainment|other/i;
const STEP5_ONBOARDING_SKIP_PATTERN = /跳过|暂时跳过|先跳过|以后再说|skip|skip\s+for\s+now|not\s+now|maybe\s+later/i;
const STEP5_ONBOARDING_OPTION_PATTERN = /学校|工作|个人任务|乐趣和娱乐|其他|school|work|personal\s+tasks?|fun\s*(?:and|&)?\s*entertainment|other/i;
const EXTRA_CONTINUE_ACTION_PATTERN = buildKeywordPattern([
  'continuar',
  'siguiente',
  'aceptar',
  'permitir',
  'autorizar',
  'confirmar',
  'continuer',
  'suivant',
  'accepter',
  'autoriser',
  'confirmer',
  'weiter',
  'fortfahren',
  'zustimmen',
  'erlauben',
  'autorisieren',
  'bestatigen',
  'prosseguir',
  'seguinte',
  'aceitar',
  'permitir',
  'autorizar',
  'confirmar',
  'avanti',
  'continua',
  'accetta',
  'consenti',
  'autorizza',
  'conferma',
  'продолжить',
  'далее',
  'разрешить',
  'авторизовать',
  'подтвердить',
  '次へ',
  '続行',
  '同意',
  '許可',
  '承認',
  '確認',
  'teruskan',
  'seterusnya',
  'setuju',
  'benarkan',
  'izinkan',
  'sahkan',
  '계속',
  '다음',
  '동의',
  '허용',
  '확인',
  'devam',
  'ileri',
  'izin ver',
  'onayla'
]);
const EXTRA_STEP5_CONSENT_PAGE_PATTERN = buildKeywordPattern([
  'accept all',
  'agree to all',
  'personal information mandatory',
  'please accept to continue',
  'aceptar todo',
  'acepta para continuar',
  'informacion personal obligatoria',
  'tout accepter',
  'accepter pour continuer',
  'informations personnelles obligatoires',
  'alle akzeptieren',
  'bitte akzeptieren',
  'personenbezogene daten erforderlich',
  'aceitar tudo',
  'aceite para continuar',
  'informacoes pessoais obrigatorias',
  'accetta tutto',
  'accetta per continuare',
  'informazioni personali obbligatorie',
  'принять все',
  'примите чтобы продолжить',
  'персональные данные обязательно',
  'すべてに同意',
  '同意して続行',
  '個人情報 必須',
  'terima semua',
  'setuju kepada semua',
  'maklumat peribadi wajib',
  'sila terima untuk meneruskan',
  '모두 동의',
  '동의 후 계속',
  '개인정보 필수'
]);
const EXTRA_STEP5_CONSENT_AGREE_ALL_PATTERN = buildKeywordPattern([
  'accept all',
  'agree to all',
  'aceptar todo',
  'tout accepter',
  'alle akzeptieren',
  'aceitar tudo',
  'accetta tutto',
  'принять все',
  'すべてに同意',
  'terima semua',
  'setuju kepada semua',
  '모두 동의'
]);
const EXTRA_STEP5_CONSENT_REQUIRED_PATTERN = buildKeywordPattern([
  'mandatory',
  'required',
  'obligatory',
  'obligatorio',
  'obligatoire',
  'erforderlich',
  'obrigatorio',
  'obbligatorio',
  'обязательно',
  '必須',
  'wajib',
  '필수'
]);
const EXTRA_STEP5_CONSENT_OPTIONAL_PATTERN = buildKeywordPattern([
  'optional',
  'marketing',
  'newsletter',
  'promotion',
  'advertising',
  'opcional',
  'facultatif',
  'optional',
  'opcional',
  'facoltativo',
  'необязательно',
  '任意',
  'pilihan',
  '선택'
]);
const EXTRA_STEP5_CONSENT_ERROR_PATTERN = buildKeywordPattern([
  'please accept to continue',
  'must accept',
  'acepta para continuar',
  'debes aceptar',
  'acceptez pour continuer',
  'vous devez accepter',
  'bitte akzeptieren',
  'mussen akzeptieren',
  'aceite para continuar',
  'deve aceitar',
  'accetta per continuare',
  'devi accettare',
  'примите чтобы продолжить',
  'необходимо принять',
  '同意して続行',
  '同意が必要',
  'sila terima untuk meneruskan',
  'anda mesti terima',
  '동의 후 계속',
  '동의가 필요'
]);
const EXTRA_STEP5_ONBOARDING_PAGE_PATTERN = buildKeywordPattern([
  'what brings you to chatgpt',
  'how will you use chatgpt',
  'which best describes you',
  'para la escuela',
  'para el trabajo',
  'tareas personales',
  'diversion y entretenimiento',
  'pour les etudes',
  'pour le travail',
  'taches personnelles',
  'divertissement',
  'fur die schule',
  'fur die arbeit',
  'personliche aufgaben',
  'unterhaltung',
  'para a escola',
  'para o trabalho',
  'tarefas pessoais',
  'diversao e entretenimento',
  'per la scuola',
  'per il lavoro',
  'attivita personali',
  'divertimento',
  'для учебы',
  'для работы',
  'личные задачи',
  'развлечения',
  '学習',
  '仕事',
  '個人的な作業',
  '娯楽',
  'untuk sekolah',
  'untuk kerja',
  'tugasan peribadi',
  'hiburan',
  '학교',
  '업무',
  '개인 작업',
  '재미와 엔터테인먼트'
]);
const EXTRA_STEP5_ONBOARDING_SKIP_PATTERN = buildKeywordPattern([
  'omitir',
  'saltar',
  'ahora no',
  'ignorer',
  'pas maintenant',
  'uberspringen',
  'jetzt nicht',
  'pular',
  'agora nao',
  'salta',
  'non ora',
  'пропустить',
  'не сейчас',
  'スキップ',
  '今はしない',
  'langkau',
  'langkau buat masa ini',
  'bukan sekarang',
  '건너뛰기',
  '지금은 아니요'
]);
const EXTRA_STEP5_ONBOARDING_OPTION_PATTERN = buildKeywordPattern([
  'escuela',
  'trabajo',
  'tareas personales',
  'entretenimiento',
  'otro',
  'etudes',
  'travail',
  'taches personnelles',
  'divertissement',
  'autre',
  'schule',
  'arbeit',
  'personliche aufgaben',
  'unterhaltung',
  'andere',
  'escola',
  'trabalho',
  'tarefas pessoais',
  'entretenimento',
  'outro',
  'scuola',
  'lavoro',
  'attivita personali',
  'divertimento',
  'altro',
  'учебы',
  'работы',
  'личные задачи',
  'развлечения',
  'другое',
  '学校',
  '仕事',
  '個人的な作業',
  '娯楽',
  'その他',
  'sekolah',
  'kerja',
  'tugasan peribadi',
  'hiburan',
  'lain-lain',
  '학교',
  '업무',
  '개인 작업',
  '엔터테인먼트',
  '기타'
]);

function matchesSignupContinuePattern(text, pattern = SIGNUP_CONTINUE_PATTERN) {
  return pattern.test(text) || EXTRA_SIGNUP_CONTINUE_PATTERN.test(text);
}

function matchesContinueActionPattern(text) {
  return CONTINUE_ACTION_PATTERN.test(text) || EXTRA_CONTINUE_ACTION_PATTERN.test(text);
}

function matchesStep5ConsentPagePattern(text) {
  return STEP5_CONSENT_PAGE_PATTERN.test(text) || EXTRA_STEP5_CONSENT_PAGE_PATTERN.test(text);
}

function matchesStep5ConsentAgreeAllPattern(text) {
  return STEP5_CONSENT_AGREE_ALL_PATTERN.test(text) || EXTRA_STEP5_CONSENT_AGREE_ALL_PATTERN.test(text);
}

function matchesStep5ConsentRequiredPattern(text) {
  return STEP5_CONSENT_REQUIRED_PATTERN.test(text) || EXTRA_STEP5_CONSENT_REQUIRED_PATTERN.test(text);
}

function matchesStep5ConsentOptionalPattern(text) {
  return STEP5_CONSENT_OPTIONAL_PATTERN.test(text) || EXTRA_STEP5_CONSENT_OPTIONAL_PATTERN.test(text);
}

function matchesStep5ConsentErrorPattern(text) {
  return STEP5_CONSENT_ERROR_PATTERN.test(text) || EXTRA_STEP5_CONSENT_ERROR_PATTERN.test(text);
}

function matchesStep5OnboardingPagePattern(text) {
  return STEP5_ONBOARDING_PAGE_PATTERN.test(text) || EXTRA_STEP5_ONBOARDING_PAGE_PATTERN.test(text);
}

function matchesStep5OnboardingSkipPattern(text) {
  return STEP5_ONBOARDING_SKIP_PATTERN.test(text) || EXTRA_STEP5_ONBOARDING_SKIP_PATTERN.test(text);
}

function matchesStep5OnboardingOptionPattern(text) {
  return STEP5_ONBOARDING_OPTION_PATTERN.test(text) || EXTRA_STEP5_ONBOARDING_OPTION_PATTERN.test(text);
}
const AUTH_TIMEOUT_ERROR_TITLE_PATTERN = /糟糕，出错了|something\s+went\s+wrong|oops/i;
const AUTH_TIMEOUT_ERROR_DETAIL_PATTERN = /operation\s+timed\s+out|timed\s+out|请求超时|操作超时|invalid[_\s-]*state|验证过程中出错|verification\s+process|route\s+error|method\s+not\s+allowed/i;
const SIGNUP_EMAIL_EXISTS_PATTERN = /与此电子邮件地址相关联的帐户已存在|account\s+associated\s+with\s+this\s+email\s+address\s+already\s+exists|email\s+address.*already\s+exists/i;

function getVerificationErrorText() {
  const messages = [];
  const selectors = [
    '.react-aria-FieldError',
    '[slot="errorMessage"]',
    '[id$="-error"]',
    '[data-invalid="true"] + *',
    '[aria-invalid="true"] + *',
    '[class*="error"]',
  ];

  for (const selector of selectors) {
    document.querySelectorAll(selector).forEach((el) => {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text) {
        messages.push(text);
      }
    });
  }

  const invalidInput = document.querySelector(`${VERIFICATION_CODE_INPUT_SELECTOR}[aria-invalid="true"], ${VERIFICATION_CODE_INPUT_SELECTOR}[data-invalid="true"]`);
  if (invalidInput) {
    const wrapper = invalidInput.closest('form, [data-rac], ._root_18qcl_51, div');
    if (wrapper) {
      const text = (wrapper.textContent || '').replace(/\s+/g, ' ').trim();
      if (text) {
        messages.push(text);
      }
    }
  }

  return messages.find((text) => INVALID_VERIFICATION_CODE_PATTERN.test(text)) || '';
}

function isStep5Ready() {
  return Boolean(
    document.querySelector([
      'input[name="name"]',
      'input[autocomplete="name"]',
      'input[name*="first" i]',
      'input[id*="first" i]',
      'input[autocomplete="given-name"]',
      'input[name*="last" i]',
      'input[id*="last" i]',
      'input[autocomplete="family-name"]',
      'input[name="birthday"]',
      'input[name*="birth" i]',
      'input[id*="birth" i]',
      'input[name="age"]',
      'input[name*="age" i]',
      '[role="spinbutton"][data-type="year"]',
      '.react-aria-Select',
    ].join(', '))
  );
}

function getPageTextSnapshot() {
  return normalizePatternText(document.body?.innerText || document.body?.textContent || '');
}

function getOAuthConsentForm() {
  return document.querySelector(OAUTH_CONSENT_FORM_SELECTOR);
}

function getPrimaryContinueButton() {
  const consentForm = getOAuthConsentForm();
  if (consentForm) {
    const formButtons = Array.from(
      consentForm.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"], a, [role="link"]')
    );

    const formContinueButton = formButtons.find((el) => {
      if (!isVisibleElement(el)) return false;

      const ddActionName = el.getAttribute?.('data-dd-action-name') || '';
      return /continue|agree|allow|authorize|confirm/i.test(ddActionName) || matchesContinueActionPattern(getActionText(el));
    });
    if (formContinueButton) {
      return formContinueButton;
    }

    const firstVisibleSubmit = formButtons.find(isVisibleElement);
    if (firstVisibleSubmit) {
      return firstVisibleSubmit;
    }
  }

  const continueBtn = document.querySelector(
    `${OAUTH_CONSENT_FORM_SELECTOR} button[type="submit"], ${OAUTH_CONSENT_FORM_SELECTOR} input[type="submit"], button[type="submit"][data-dd-action-name="Continue"], button[type="submit"]._primary_3rdp0_107`
  );
  if (continueBtn && isVisibleElement(continueBtn)) {
    return continueBtn;
  }

  const buttons = document.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"], a, [role="link"]');
  return Array.from(buttons).find((el) => {
    if (!isVisibleElement(el)) return false;

    const ddActionName = el.getAttribute?.('data-dd-action-name') || '';
    return /continue|agree|allow|authorize|confirm/i.test(ddActionName) || matchesContinueActionPattern(getActionText(el));
  }) || null;
}

function isOAuthConsentPage() {
  const pageText = getPageTextSnapshot();
  if (OAUTH_CONSENT_PAGE_PATTERN.test(pageText)) {
    return true;
  }

  if (getOAuthConsentForm()) {
    return true;
  }

  return /\bcodex\b/i.test(pageText) && /\bchatgpt\b/i.test(pageText) && Boolean(getPrimaryContinueButton());
}

function isVerificationPageStillVisible() {
  if (getVerificationCodeTarget()) return true;
  if (findResendVerificationCodeTrigger({ allowDisabled: true })) return true;
  if (document.querySelector('form[action*="email-verification" i]')) return true;

  return VERIFICATION_PAGE_PATTERN.test(getPageTextSnapshot());
}

function isAddPhonePageReady() {
  const path = `${location.pathname || ''} ${location.href || ''}`;
  if (/\/add-phone(?:[/?#]|$)/i.test(path)) return true;

  const phoneInput = document.querySelector(
    'input[type="tel"]:not([maxlength="6"]), input[name*="phone" i], input[id*="phone" i], input[autocomplete="tel"]'
  );
  if (phoneInput && isVisibleElement(phoneInput)) {
    return true;
  }

  return ADD_PHONE_PAGE_PATTERN.test(getPageTextSnapshot());
}

function isStep8Ready() {
  const continueBtn = getPrimaryContinueButton();
  if (!continueBtn) return false;
  if (isVerificationPageStillVisible()) return false;
  if (isAddPhonePageReady()) return false;

  return isOAuthConsentPage();
}

function normalizeInlineText(text) {
  return (text || '').replace(/\s+/g, ' ').trim();
}

function findBirthdayReactAriaSelect(labelText) {
  const normalizedLabel = normalizeInlineText(labelText);
  const roots = document.querySelectorAll('.react-aria-Select');

  for (const root of roots) {
    const labelEl = Array.from(root.querySelectorAll('span')).find((el) => normalizeInlineText(el.textContent) === normalizedLabel);
    if (!labelEl) continue;

    const item = root.closest('[class*="selectItem"], ._selectItem_ppsls_113') || root.parentElement;
    const nativeSelect = item?.querySelector('[data-testid="hidden-select-container"] select') || null;
    const button = root.querySelector('button[aria-haspopup="listbox"]') || null;
    const valueEl = root.querySelector('.react-aria-SelectValue') || null;

    return { root, item, labelEl, nativeSelect, button, valueEl };
  }

  return null;
}

async function setReactAriaBirthdaySelect(control, value) {
  if (!control?.nativeSelect) {
    throw new Error('未找到可写入的生日下拉框。');
  }

  const desiredValue = String(value);
  const option = Array.from(control.nativeSelect.options).find((item) => item.value === desiredValue);
  if (!option) {
    throw new Error(`生日下拉框中不存在值 ${desiredValue}。`);
  }

  control.nativeSelect.value = desiredValue;
  option.selected = true;
  control.nativeSelect.dispatchEvent(new Event('input', { bubbles: true }));
  control.nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(120);
}

function findBirthdayReactAriaSelectByLabels(labels) {
  for (const label of labels) {
    const control = findBirthdayReactAriaSelect(label);
    if (control) return control;
  }
  return null;
}

function findProfileNameFields() {
  const full = getFirstVisibleElement([
    'input[name="name"]',
    'input[autocomplete="name"]',
    'input[placeholder*="Full name" i]',
    'input[placeholder*="全名"]',
    'input[id="name" i]',
  ].join(', '));

  const first = getFirstVisibleElement([
    'input[name*="first" i]',
    'input[id*="first" i]',
    'input[autocomplete="given-name"]',
    'input[placeholder*="First" i]',
    'input[placeholder*="名"]',
  ].join(', '));

  const last = getFirstVisibleElement([
    'input[name*="last" i]',
    'input[id*="last" i]',
    'input[autocomplete="family-name"]',
    'input[placeholder*="Last" i]',
    'input[placeholder*="姓"]',
  ].join(', '));

  return { full, first, last };
}

async function waitForProfileNameFields(timeout = 12000) {
  const start = Date.now();
  let logged = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();
    const fields = findProfileNameFields();
    if (fields.full || fields.first || fields.last) return fields;

    if (!logged) {
      log('步骤 5：正在等待姓名输入框...');
      logged = true;
    }
    await sleep(200);
  }

  throw new Error('未找到姓名输入框。URL: ' + location.href);
}

async function fillProfileNameFields(firstName, lastName) {
  const fields = await waitForProfileNameFields();
  const fullName = `${firstName} ${lastName}`;

  await humanPause(500, 1300);
  if (fields.full) {
    fillInput(fields.full, fullName);
    return { mode: 'full', value: fullName };
  }

  if (fields.first) {
    fillInput(fields.first, firstName);
  }
  if (fields.last) {
    fillInput(fields.last, lastName);
  }

  if (!fields.first && fields.last) {
    fillInput(fields.last, fullName);
    return { mode: 'single-last-fallback', value: fullName };
  }

  if (fields.first && !fields.last) {
    fillInput(fields.first, fullName);
    return { mode: 'single-first-fallback', value: fullName };
  }

  return { mode: 'split', value: fullName };
}

function findVisibleAgeInput() {
  return getFirstVisibleElement([
    'input[name="age"]',
    'input[name*="age" i]',
    'input[id*="age" i]',
    'input[placeholder*="Age" i]',
    'input[placeholder*="年龄"]',
  ].join(', '));
}

function getMonthOptionAliases(month) {
  const value = Number(month);
  const padded = String(value).padStart(2, '0');
  const names = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  const shortNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  return [
    String(value),
    padded,
    names[value - 1],
    shortNames[value - 1],
  ].filter(Boolean);
}

function resolveSelectOptionValue(select, desiredValue, type = '') {
  const aliases = type === 'month'
    ? getMonthOptionAliases(desiredValue)
    : [String(Number(desiredValue)), String(desiredValue).padStart(2, '0'), String(desiredValue)];

  const normalizedAliases = aliases.map((item) => String(item).toLowerCase());
  const option = Array.from(select.options).find((item) => {
    const value = String(item.value || '').trim().toLowerCase();
    const text = normalizeInlineText(item.textContent).toLowerCase();
    return normalizedAliases.includes(value)
      || normalizedAliases.includes(text)
      || normalizedAliases.some((alias) => text.startsWith(alias));
  });

  return option?.value || String(desiredValue);
}

function setNativeDatePartControl(control, value, type = '') {
  if (!control) return;
  const tag = String(control.tagName || '').toLowerCase();

  if (tag === 'select') {
    fillSelect(control, resolveSelectOptionValue(control, value, type));
  } else {
    const shouldPad = type === 'month' || type === 'day';
    fillInput(control, shouldPad ? String(value).padStart(2, '0') : String(value));
  }
}

function findNativeBirthdayControls() {
  const dateInput = getFirstVisibleElement([
    'input[type="date"]',
    'input[autocomplete="bday"]',
    'input[name*="birthday" i]',
    'input[id*="birthday" i]',
    'input[name*="birthdate" i]',
    'input[id*="birthdate" i]',
  ].join(', '));

  const year = getFirstVisibleElement([
    'select[name*="year" i]',
    'select[id*="year" i]',
    'select[aria-label*="year" i]',
    'select[aria-label*="年"]',
    'input[name*="year" i]',
    'input[id*="year" i]',
    'input[placeholder*="YYYY" i]',
    'input[placeholder*="Year" i]',
    'input[aria-label*="year" i]',
    'input[aria-label*="年"]',
  ].join(', '));

  const month = getFirstVisibleElement([
    'select[name*="month" i]',
    'select[id*="month" i]',
    'select[aria-label*="month" i]',
    'select[aria-label*="月"]',
    'input[name*="month" i]',
    'input[id*="month" i]',
    'input[placeholder*="MM" i]',
    'input[placeholder*="Month" i]',
    'input[aria-label*="month" i]',
    'input[aria-label*="月"]',
  ].join(', '));

  const day = getFirstVisibleElement([
    'select[name*="day" i]',
    'select[id*="day" i]',
    'select[aria-label*="day" i]',
    'select[aria-label*="日"]',
    'select[aria-label*="天"]',
    'input[name*="day" i]',
    'input[id*="day" i]',
    'input[placeholder*="DD" i]',
    'input[placeholder*="Day" i]',
    'input[aria-label*="day" i]',
    'input[aria-label*="日"]',
    'input[aria-label*="天"]',
  ].join(', '));

  return { dateInput, year, month, day };
}

function setHiddenBirthdayValue(year, month, day) {
  const hiddenBirthday = document.querySelector('input[name="birthday"]');
  if (!hiddenBirthday) return false;

  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  hiddenBirthday.value = dateStr;
  hiddenBirthday.dispatchEvent(new Event('input', { bubbles: true }));
  hiddenBirthday.dispatchEvent(new Event('change', { bubbles: true }));
  log(`步骤 5：已设置隐藏生日输入框：${dateStr}`);
  return true;
}

function getStep5VisibleFeedbackTexts() {
  const messages = [];
  const selectors = [
    '.react-aria-FieldError',
    '[slot="errorMessage"]',
    '[id$="-error"]',
    '[id$="-errors"]',
    '[role="alert"]',
    '[aria-live="assertive"]',
    '[aria-live="polite"]',
    '[class*="error"]',
  ];

  for (const selector of selectors) {
    document.querySelectorAll(selector).forEach((el) => {
      if (!isVisibleElement(el)) return;
      const text = normalizeInlineText(el.textContent);
      if (text) {
        messages.push(text);
      }
    });
  }

  const invalidField = Array.from(document.querySelectorAll('[aria-invalid="true"], [data-invalid="true"]'))
    .find((el) => isVisibleElement(el));
  if (invalidField) {
    const wrapper = invalidField.closest('form, fieldset, [data-rac], div');
    if (wrapper) {
      const text = normalizeInlineText(wrapper.textContent);
      if (text) {
        messages.push(text);
      }
    }
  }

  return messages;
}

function getInlineTextAfterElement(el) {
  const parts = [];
  let node = el?.nextSibling || null;
  let scanned = 0;

  while (node && scanned < 10) {
    scanned += 1;
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches?.('input[type="checkbox"], [role="checkbox"], button, input[type="submit"]')) break;
      parts.push(node.innerText || node.textContent || '');
    } else if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent || '');
    }
    node = node.nextSibling;
  }

  return normalizeInlineText(parts.join(' '));
}

function getNearestCheckboxBlockText(el) {
  let parent = el?.parentElement || null;

  while (parent && parent !== document.body) {
    const checkboxCount = parent.querySelectorAll?.('input[type="checkbox"], [role="checkbox"]').length || 0;
    const text = normalizeInlineText(parent.innerText || parent.textContent || '');
    if (text && checkboxCount <= 1 && text.length <= 600) {
      return text;
    }
    parent = parent.parentElement;
  }

  return '';
}

function getStep5ConsentCheckboxText(el) {
  const parts = [getActionText(el)];

  const id = el?.id || '';
  if (id) {
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    if (label) {
      parts.push(label.innerText || label.textContent || '');
    }
  }

  const wrappingLabel = el?.closest?.('label');
  if (wrappingLabel) {
    parts.push(wrappingLabel.innerText || wrappingLabel.textContent || '');
  }

  parts.push(getInlineTextAfterElement(el));
  parts.push(getNearestCheckboxBlockText(el));

  return normalizeInlineText(parts.join(' '));
}

function isStep5CheckboxChecked(el) {
  if (!el) return false;
  if ('checked' in el) return Boolean(el.checked);
  return el.getAttribute?.('aria-checked') === 'true'
    || el.getAttribute?.('data-state') === 'checked';
}

function setStep5CheckboxChecked(el) {
  if (!el) return;

  if ('checked' in el) {
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked');
    if (descriptor?.set) {
      descriptor.set.call(el, true);
    } else {
      el.checked = true;
    }
  }

  if (el.getAttribute?.('role') === 'checkbox') {
    el.setAttribute('aria-checked', 'true');
    el.setAttribute('data-state', 'checked');
  }

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function getStep5CheckboxClickTarget(el) {
  const wrappingLabel = el?.closest?.('label');
  if (wrappingLabel && isVisibleElement(wrappingLabel)) return wrappingLabel;

  const id = el?.id || '';
  if (id) {
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
    if (label && isVisibleElement(label)) return label;
  }

  return el;
}

function getStep5ConsentCheckboxItems() {
  return Array.from(document.querySelectorAll('input[type="checkbox"], [role="checkbox"]'))
    .filter((el) => isVisibleElement(el))
    .filter((el) => !el.disabled && el.getAttribute?.('aria-disabled') !== 'true')
    .map((el, index) => ({
      el,
      index,
      text: getStep5ConsentCheckboxText(el),
    }));
}

function findStep5RequiredConsentCheckboxes() {
  const checkboxItems = getStep5ConsentCheckboxItems();

  if (!checkboxItems.length) return [];

  const pageText = getPageTextSnapshot();
  const consentUiVisible = matchesStep5ConsentPagePattern(pageText);
  const fallbackToAllVisible = consentUiVisible && checkboxItems.length <= 6;

  return checkboxItems
    .map((item) => {
      const { el, index, text } = item;
      const required = matchesStep5ConsentRequiredPattern(text);
      const optional = matchesStep5ConsentOptionalPattern(text);
      const agreeAll = matchesStep5ConsentAgreeAllPattern(text);
      let score = 0;
      if (agreeAll) score += 100;
      if (required) score += 50;
      if (matchesStep5ConsentPagePattern(text)) score += 20;
      if (fallbackToAllVisible && !optional) score += 10;

      return {
        el,
        index,
        text,
        score,
        include: (required || matchesStep5ConsentPagePattern(text) || (fallbackToAllVisible && !optional)),
      };
    })
    .filter((item) => item.include)
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

async function clickStep5ConsentCheckbox(item) {
  const { el, text } = item;
  if (isStep5CheckboxChecked(el)) return false;

  const target = getStep5CheckboxClickTarget(el);
  try {
    await clickSignupAction(target, 'Step 5 consent checkbox');
  } catch (err) {
    log(`步骤 5：同意项点击失败，改用输入框点击：${err.message}`, 'warn');
    simulateClick(el);
  }

  await sleep(180);
  if (!isStep5CheckboxChecked(el) && target !== el) {
    try {
      simulateClick(el);
      await sleep(120);
    } catch (err) {
      log(`步骤 5：同意项二次点击失败：${err.message}`, 'warn');
    }
  }

  if (!isStep5CheckboxChecked(el)) {
    setStep5CheckboxChecked(el);
    await sleep(120);
  }

  if (!isStep5CheckboxChecked(el)) {
    throw new Error(`步骤 5：未能勾选必需同意项：${text || 'unknown consent checkbox'}`);
  }

  return true;
}

function shouldUseStep5FirstConsentOnly(items) {
  if (!items || items.length < 2) return false;
  const ageInput = findVisibleAgeInput();
  if (!ageInput) return false;

  const firstText = items[0]?.text || '';
  const pageText = getPageTextSnapshot();
  return matchesStep5ConsentAgreeAllPattern(firstText)
    || (
      /你的年龄是多少|年龄|how\s+old\s+are\s+you|age/i.test(pageText)
      && matchesStep5ConsentAgreeAllPattern(pageText)
      && items.length <= 6
    );
}

async function waitForStep5ConsentCascade(timeout = 3500) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    throwIfStopped();
    const remaining = findStep5RequiredConsentCheckboxes()
      .filter((item) => !isStep5CheckboxChecked(item.el));
    if (!remaining.length) return remaining;
    await sleep(150);
  }

  return findStep5RequiredConsentCheckboxes()
    .filter((item) => !isStep5CheckboxChecked(item.el));
}

async function acceptStep5RequiredConsents() {
  let changed = 0;
  let total = 0;

  const initialItems = getStep5ConsentCheckboxItems();
  if (shouldUseStep5FirstConsentOnly(initialItems)) {
    const requiredItems = findStep5RequiredConsentCheckboxes();
    total = requiredItems.length || initialItems.length;
    const firstItem = initialItems[0];

    if (!isStep5CheckboxChecked(firstItem.el)) {
      const checked = await clickStep5ConsentCheckbox(firstItem);
      if (checked) changed += 1;
    }

    const remaining = await waitForStep5ConsentCascade();
    log(`步骤 5：检测到年龄页全选同意项，仅点击第一个选项；已勾选 ${changed} 个，剩余 ${remaining.length} 个。`);
    return { total, changed, remaining, mode: 'first-option-cascade' };
  }

  for (let pass = 0; pass < 2; pass++) {
    throwIfStopped();
    const items = findStep5RequiredConsentCheckboxes();
    if (pass === 0) {
      total = items.length;
    }

    let passChanged = 0;
    for (const item of items) {
      if (isStep5CheckboxChecked(item.el)) continue;
      const checked = await clickStep5ConsentCheckbox(item);
      if (checked) {
        changed += 1;
        passChanged += 1;
      }
    }

    if (!passChanged) break;
    await sleep(250);
  }

  const remaining = findStep5RequiredConsentCheckboxes()
    .filter((item) => !isStep5CheckboxChecked(item.el));

  if (total > 0) {
    log(`步骤 5：检测到隐私/个人信息同意项 ${total} 个，已勾选 ${changed} 个，剩余 ${remaining.length} 个。`);
  }

  return { total, changed, remaining };
}

function getStep5ConsentErrorText() {
  return getStep5VisibleFeedbackTexts().find((text) => matchesStep5ConsentErrorPattern(text)) || '';
}

function getStep5ErrorText() {
  const messages = getStep5VisibleFeedbackTexts();
  return messages.find((text) => STEP5_SUBMIT_ERROR_PATTERN.test(text)) || '';
}

function findStep5ActionByMatcher(matcher, { allowDisabled = false } = {}) {
  const candidates = Array.from(document.querySelectorAll(SIGNUP_ACTION_SELECTOR))
    .filter((el) => isVisibleElement(el))
    .filter((el) => allowDisabled || isActionEnabled(el))
    .filter((el) => !SOCIAL_AUTH_ACTION_PATTERN.test(getActionText(el)));

  const scored = candidates
    .map((el, index) => {
      const text = getActionText(el);
      if (!text || !matcher(text, el)) return null;

      let score = 0;
      if (String(el.tagName || '').toLowerCase() === 'button') score += 10;
      if (String(el.getAttribute?.('type') || el.type || '').toLowerCase() === 'submit') score += 8;
      if (String(el.getAttribute?.('role') || '').toLowerCase() === 'button') score += 5;

      return { el, text, score, index };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.index - b.index);

  return scored[0]?.el || null;
}

function getStep5OnboardingOptionCandidates() {
  const selectors = [
    'button',
    'label',
    '[role="button"]',
    '[role="radio"]',
    '[role="option"]',
    '[tabindex]',
    'li',
    'div',
    'span',
  ].join(', ');
  const seen = new Set();

  return Array.from(document.querySelectorAll(selectors))
    .map((el, index) => {
      const target = el.closest?.('button, label, [role="button"], [role="radio"], [role="option"], [tabindex], li, div, span') || el;
      if (!target || seen.has(target) || !isVisibleElement(target)) return null;

      const text = getActionText(target);
      if (!text || text.length > 40) return null;
      if (!matchesStep5OnboardingOptionPattern(text)) return null;
      if (matchesStep5OnboardingSkipPattern(text) || matchesContinueActionPattern(text) || SOCIAL_AUTH_ACTION_PATTERN.test(text)) {
        return null;
      }

      seen.add(target);
      let score = 0;
      if (/其他|other|otro|autre|andere|outro|altro|другое|その他|기타/i.test(text)) score += 25;
      if (/个人任务|personal|tareas\s+personales|taches\s+personnelles|personliche\s+aufgaben|tarefas\s+pessoais|attivita\s+personali|личные\s+задачи|個人的|개인\s+작업/i.test(text)) score += 18;
      if (/工作|work|trabajo|travail|arbeit|lavoro|работы|仕事|업무/i.test(text)) score += 12;
      if (/学校|school|escuela|etudes|schule|escola|scuola|учебы/i.test(text)) score += 10;

      return { el: target, text, score, index };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

function isStep5OnboardingPage() {
  const pageText = getPageTextSnapshot();
  if (!matchesStep5OnboardingPagePattern(pageText)) {
    return false;
  }

  const skipAction = findStep5ActionByMatcher((text) => matchesStep5OnboardingSkipPattern(text), { allowDisabled: true });
  const nextAction = findStep5ActionByMatcher((text) => matchesContinueActionPattern(text), { allowDisabled: true });
  const options = getStep5OnboardingOptionCandidates();

  return Boolean(skipAction || nextAction || options.length >= 2);
}

async function handleStep5OnboardingPage() {
  if (!isStep5OnboardingPage()) {
    return { handled: false };
  }

  const skipAction = findStep5ActionByMatcher((text) => matchesStep5OnboardingSkipPattern(text));
  if (skipAction) {
    await clickSignupAction(skipAction, '步骤 5 使用场景“跳过”按钮');
    log(`步骤 5：已识别到 ChatGPT 使用场景页，自动点击“${getActionText(skipAction) || '跳过'}”。`, 'ok');
    await sleep(600);
    return { handled: true, mode: 'skip' };
  }

  const option = getStep5OnboardingOptionCandidates()[0];
  if (option) {
    await clickSignupAction(option.el, `步骤 5 使用场景选项（${option.text || 'option'}）`);
    log(`步骤 5：已在使用场景页自动选择“${option.text || '选项'}”。`, 'info');
    await sleep(350);
  }

  const nextAction = findStep5ActionByMatcher((text) => matchesContinueActionPattern(text));
  if (nextAction) {
    await clickSignupAction(nextAction, '步骤 5 使用场景“下一步”按钮');
    log(`步骤 5：已识别到 ChatGPT 使用场景页，自动点击“${getActionText(nextAction) || '下一步'}”。`, 'ok');
    await sleep(600);
    return { handled: true, mode: option ? 'select-and-next' : 'next' };
  }

  return { handled: false };
}

async function waitForStep5SubmitOutcome(timeout = 15000) {
  const start = Date.now();
  let onboardingHandled = false;

  while (Date.now() - start < timeout) {
    throwIfStopped();

    const consentErrorText = getStep5ConsentErrorText();
    if (consentErrorText) {
      return { consentRequired: true, errorText: consentErrorText };
    }

    const errorText = getStep5ErrorText();
    if (errorText) {
      return { invalidProfile: true, errorText };
    }

    if (isAddPhonePageReady()) {
      return { success: true, addPhonePage: true };
    }

    if (isStep8Ready()) {
      return { success: true };
    }

    if (isStep5OnboardingPage()) {
      const onboardingResult = await handleStep5OnboardingPage();
      if (onboardingResult.handled) {
        onboardingHandled = true;
        return {
          success: true,
          onboardingPage: true,
          onboardingHandled: true,
          onboardingMode: onboardingResult.mode || '',
        };
      }
    }

    await sleep(150);
  }

  const consentErrorText = getStep5ConsentErrorText();
  if (consentErrorText) {
    return { consentRequired: true, errorText: consentErrorText };
  }

  const errorText = getStep5ErrorText();
  if (errorText) {
    return { invalidProfile: true, errorText };
  }

  if (isStep5OnboardingPage()) {
    return {
      onboardingBlocked: true,
      onboardingHandled,
      errorText: '已进入 ChatGPT 使用场景页，但未能自动点击“跳过”或“下一步”。',
    };
  }

  return {
    invalidProfile: true,
    errorText: '提交后未进入下一阶段，请检查生日是否真正被页面接受。',
  };
}

function isSignupPasswordPage() {
  return /\/create-account\/password(?:[/?#]|$)/i.test(location.pathname || '');
}

const SIGNUP_PASSWORD_INPUT_SELECTOR = [
  'input[type="password"]',
  'input[autocomplete="new-password"]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="password"]',
  'input[name="password"]',
  'input[name*="password" i]',
  'input[id*="password" i]',
  'input[placeholder*="password" i]',
  'input[placeholder*="密码"]',
  'input[aria-label*="password" i]',
  'input[aria-label*="密码"]',
].join(', ');

function scoreSignupPasswordInput(input) {
  if (!input || !isVisibleElement(input) || input.disabled || input.readOnly) return -1;

  const type = String(input.getAttribute('type') || input.type || 'text').toLowerCase();
  const name = String(input.getAttribute('name') || '').toLowerCase();
  const id = String(input.getAttribute('id') || '').toLowerCase();
  const autocomplete = String(input.getAttribute('autocomplete') || '').toLowerCase();
  const placeholder = normalizeEmailCandidateText(input.getAttribute('placeholder') || '');
  const ariaLabel = normalizeEmailCandidateText(input.getAttribute('aria-label') || '');
  const labelText = getInputLabelText(input);
  const nearbyText = getInputNearbyText(input);
  const identityText = normalizeEmailCandidateText([
    type,
    name,
    id,
    autocomplete,
    placeholder,
    ariaLabel,
    labelText,
  ].join(' '));
  const contextText = normalizeEmailCandidateText(`${identityText} ${nearbyText}`);

  if (/code|otp|verification|验证码|邮箱|email/i.test(identityText) && !/password|密码/i.test(identityText)) {
    return -1;
  }

  let score = 0;
  if (type === 'password') score += 60;
  if (autocomplete === 'new-password' || autocomplete === 'current-password' || autocomplete === 'password') score += 40;
  if (/password|passwd|passcode/.test(name)) score += 35;
  if (/password|passwd|passcode/.test(id)) score += 28;
  if (/(password|密码)/i.test(placeholder)) score += 45;
  if (/(password|密码)/i.test(ariaLabel)) score += 40;
  if (/(password|密码)/i.test(labelText)) score += 40;
  if (/create\s+password|密码|chatgpt|openai|continue|继续|创建/i.test(nearbyText)) score += 18;
  if (isSignupPasswordPage()) score += 20;
  if (/create\s+password|创建密码|use\s+this\s+password|使用此密码/i.test(contextText)) score += 20;

  return score;
}

function getSignupPasswordInput() {
  const candidates = Array.from(document.querySelectorAll(SIGNUP_PASSWORD_INPUT_SELECTOR))
    .map((input, index) => ({ input, score: scoreSignupPasswordInput(input), index }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);

  return candidates[0]?.input || null;
}

function hasSignupPasswordPageSignals() {
  if (isSignupPasswordPage()) return true;

  const text = getPageTextSnapshot();
  return /创建密码|设置密码|密码|create\s+password|use\s+this\s+password/i.test(text)
    && /继续|continue|next|submit|确认|创建/i.test(text);
}

function getSignupPasswordSubmitButton({ allowDisabled = false } = {}) {
  const direct = document.querySelector('button[type="submit"]');
  if (direct && isVisibleElement(direct) && (allowDisabled || isActionEnabled(direct))) {
    return direct;
  }

  const candidates = document.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"], a, [role="link"]');
  return Array.from(candidates).find((el) => {
    if (!isVisibleElement(el) || (!allowDisabled && !isActionEnabled(el))) return false;
    const text = getActionText(el);
    return /继续|下一步|提交|确认|确定|continue|next|submit|创建|create|confirm/i.test(text);
  }) || null;
}

function getAuthRetryButton({ allowDisabled = false } = {}) {
  const direct = document.querySelector('button[data-dd-action-name="Try again"]');
  if (direct && isVisibleElement(direct) && (allowDisabled || isActionEnabled(direct))) {
    return direct;
  }

  const candidates = document.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"], a, [role="link"]');
  return Array.from(candidates).find((el) => {
    if (!isVisibleElement(el) || (!allowDisabled && !isActionEnabled(el))) return false;
    const text = getActionText(el);
    return /重试|再试一次|重新尝试|try\s+again|retry/i.test(text);
  }) || null;
}

function getAuthTimeoutErrorPageState(options = {}) {
  const { pathPatterns = [] } = options;
  const path = location.pathname || '';
  if (pathPatterns.length && !pathPatterns.some((pattern) => pattern.test(path))) {
    return null;
  }

  const retryButton = getAuthRetryButton({ allowDisabled: true });
  if (!retryButton) {
    return null;
  }

  const text = getPageTextSnapshot();
  const titleMatched = AUTH_TIMEOUT_ERROR_TITLE_PATTERN.test(text)
    || AUTH_TIMEOUT_ERROR_TITLE_PATTERN.test(document.title || '');
  const detailMatched = AUTH_TIMEOUT_ERROR_DETAIL_PATTERN.test(text);

  if (!titleMatched && !detailMatched) {
    return null;
  }

  return {
    path,
    url: location.href,
    retryButton,
    retryEnabled: isActionEnabled(retryButton),
    titleMatched,
    detailMatched,
  };
}

function getSignupPasswordTimeoutErrorPageState() {
  return getAuthTimeoutErrorPageState({
    pathPatterns: [/\/create-account\/password(?:[/?#]|$)/i],
  });
}

function getLoginTimeoutErrorPageState() {
  return getAuthTimeoutErrorPageState({
    pathPatterns: [/\/log-in(?:[/?#]|$)/i],
  });
}

function getLoginEmailInput() {
  const input = document.querySelector(
    'input[type="email"], input[name="email"], input[name="username"], input[id*="email"], input[placeholder*="email" i], input[placeholder*="Email"]'
  );
  return input && isVisibleElement(input) ? input : null;
}

function getLoginPasswordInput() {
  const input = document.querySelector('input[type="password"]');
  return input && isVisibleElement(input) ? input : null;
}

function getLoginSubmitButton({ allowDisabled = false } = {}) {
  const direct = document.querySelector('button[type="submit"], input[type="submit"]');
  if (direct && isVisibleElement(direct) && (allowDisabled || isActionEnabled(direct))) {
    return direct;
  }

  const candidates = document.querySelectorAll(
    'button, a, [role="button"], [role="link"], input[type="button"], input[type="submit"]'
  );
  return Array.from(candidates).find((el) => {
    if (!isVisibleElement(el) || (!allowDisabled && !isActionEnabled(el))) return false;
    const text = getActionText(el);
    if (!text || ONE_TIME_CODE_LOGIN_PATTERN.test(text) || EXTRA_ONE_TIME_CODE_LOGIN_PATTERN.test(text)) return false;
    return /continue|next|submit|sign\s*in|log\s*in|confirm|继续|下一步|提交|确认|确定|登录/i.test(text)
      || EXTRA_CONTINUE_ACTION_PATTERN.test(text);
  }) || null;
}

function inspectLoginAuthState() {
  const retryState = getLoginTimeoutErrorPageState();
  const verificationTarget = getVerificationCodeTarget();
  const passwordInput = getLoginPasswordInput();
  const emailInput = getLoginEmailInput();
  const switchTrigger = findOneTimeCodeLoginTrigger();
  const submitButton = getLoginSubmitButton({ allowDisabled: true });
  const verificationVisible = isVerificationPageStillVisible();
  const addPhonePage = isAddPhonePageReady();
  const consentReady = isStep8Ready();
  const oauthConsentPage = isOAuthConsentPage();
  const baseState = {
    state: 'unknown',
    url: location.href,
    path: location.pathname || '',
    retryButton: retryState?.retryButton || null,
    retryEnabled: Boolean(retryState?.retryEnabled),
    titleMatched: Boolean(retryState?.titleMatched),
    detailMatched: Boolean(retryState?.detailMatched),
    verificationTarget,
    passwordInput,
    emailInput,
    submitButton,
    switchTrigger,
    verificationVisible,
    addPhonePage,
    oauthConsentPage,
    consentReady,
  };

  if (verificationTarget) {
    return {
      ...baseState,
      state: 'verification_page',
    };
  }

  if (retryState) {
    return {
      ...baseState,
      state: 'login_timeout_error_page',
    };
  }

  if (addPhonePage) {
    return {
      ...baseState,
      state: 'add_phone_page',
    };
  }

  if (oauthConsentPage) {
    return {
      ...baseState,
      state: 'oauth_consent_page',
    };
  }

  if (passwordInput || switchTrigger) {
    return {
      ...baseState,
      state: 'password_page',
    };
  }

  if (emailInput) {
    return {
      ...baseState,
      state: 'email_page',
    };
  }

  if (verificationVisible) {
    return {
      ...baseState,
      state: 'verification_page',
    };
  }

  return baseState;
}

function serializeLoginAuthState(snapshot) {
  return {
    state: snapshot?.state || 'unknown',
    url: snapshot?.url || location.href,
    path: snapshot?.path || location.pathname || '',
    retryEnabled: Boolean(snapshot?.retryEnabled),
    titleMatched: Boolean(snapshot?.titleMatched),
    detailMatched: Boolean(snapshot?.detailMatched),
    hasVerificationTarget: Boolean(snapshot?.verificationTarget),
    hasPasswordInput: Boolean(snapshot?.passwordInput),
    hasEmailInput: Boolean(snapshot?.emailInput),
    hasSubmitButton: Boolean(snapshot?.submitButton),
    hasSwitchTrigger: Boolean(snapshot?.switchTrigger),
    verificationVisible: Boolean(snapshot?.verificationVisible),
    addPhonePage: Boolean(snapshot?.addPhonePage),
    oauthConsentPage: Boolean(snapshot?.oauthConsentPage),
    consentReady: Boolean(snapshot?.consentReady),
  };
}

function getLoginAuthStateLabel(snapshot) {
  switch (snapshot?.state) {
    case 'verification_page':
      return '登录验证码页';
    case 'password_page':
      return '密码页';
    case 'email_page':
      return '邮箱输入页';
    case 'login_timeout_error_page':
      return '登录超时报错页';
    case 'oauth_consent_page':
      return 'OAuth 授权页';
    case 'add_phone_page':
      return '手机号页';
    default:
      return '未知页面';
  }
}

async function waitForKnownLoginAuthState(timeout = 15000) {
  const start = Date.now();
  let snapshot = inspectLoginAuthState();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    snapshot = inspectLoginAuthState();
    if (snapshot.state !== 'unknown') {
      return snapshot;
    }
    await sleep(200);
  }

  return snapshot;
}

async function waitForLoginVerificationPageReady(timeout = 10000) {
  const start = Date.now();
  let snapshot = inspectLoginAuthState();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    snapshot = inspectLoginAuthState();
    if (snapshot.state === 'verification_page') {
      return snapshot;
    }
    if (snapshot.state !== 'unknown') {
      break;
    }
    await sleep(200);
  }

  throw new Error(
    `当前未进入登录验证码页面，请先重新完成步骤 6。当前状态：${getLoginAuthStateLabel(snapshot)}。URL: ${snapshot?.url || location.href}`
  );
}

function createStep6SuccessResult(snapshot, options = {}) {
  return {
    step6Outcome: 'success',
    state: snapshot?.state || 'verification_page',
    url: snapshot?.url || location.href,
    via: options.via || '',
    loginVerificationRequestedAt: options.loginVerificationRequestedAt || null,
  };
}

function createStep6RecoverableResult(reason, snapshot, options = {}) {
  return {
    step6Outcome: 'recoverable',
    reason,
    state: snapshot?.state || 'unknown',
    url: snapshot?.url || location.href,
    message: options.message || '',
    loginVerificationRequestedAt: options.loginVerificationRequestedAt || null,
  };
}

function throwForStep6FatalState(snapshot) {
  switch (snapshot?.state) {
    case 'oauth_consent_page':
      throw new Error(`当前页面已进入 OAuth 授权页，未经过登录验证码页，无法完成步骤 6。URL: ${snapshot.url}`);
    case 'add_phone_page':
      throw new Error(`当前页面已进入手机号页面，未经过登录验证码页，无法完成步骤 6。URL: ${snapshot.url}`);
    case 'unknown':
      throw new Error(`无法识别当前登录页面状态。URL: ${snapshot?.url || location.href}`);
    default:
      return;
  }
}

async function triggerLoginSubmitAction(button, fallbackField) {
  const form = button?.form || fallbackField?.form || button?.closest?.('form') || fallbackField?.closest?.('form') || null;

  await humanPause(400, 1100);
  if (button && isActionEnabled(button)) {
    simulateClick(button);
    return;
  }

  if (form && typeof form.requestSubmit === 'function') {
    if (button && button.form === form) {
      form.requestSubmit(button);
    } else {
      form.requestSubmit();
    }
    return;
  }

  if (button && typeof button.click === 'function') {
    button.click();
    return;
  }

  throw new Error('未找到可用的登录提交按钮。URL: ' + location.href);
}

function isSignupPasswordErrorPage() {
  return Boolean(getSignupPasswordTimeoutErrorPageState());
}

function isSignupEmailAlreadyExistsPage() {
  return isSignupPasswordPage() && SIGNUP_EMAIL_EXISTS_PATTERN.test(getPageTextSnapshot());
}

function inspectSignupVerificationState() {
  if (isStep5Ready()) {
    return { state: 'step5' };
  }

  if (isVerificationPageStillVisible()) {
    return { state: 'verification' };
  }

  if (isSignupEmailAlreadyExistsPage()) {
    return { state: 'email_exists' };
  }

  const passwordInput = getSignupPasswordInput();
  if (passwordInput) {
    return {
      state: 'password',
      passwordInput,
      submitButton: getSignupPasswordSubmitButton({ allowDisabled: true }),
    };
  }

  if (isSignupPasswordErrorPage()) {
    const timeoutPage = getSignupPasswordTimeoutErrorPageState();
    return {
      state: 'error',
      retryButton: timeoutPage?.retryButton || null,
    };
  }

  if (hasSignupPasswordPageSignals()) {
    return {
      state: 'password',
      passwordInput: null,
      submitButton: getSignupPasswordSubmitButton({ allowDisabled: true }),
    };
  }

  return { state: 'unknown' };
}

async function waitForSignupVerificationTransition(timeout = 5000) {
  const start = Date.now();

  while (Date.now() - start < timeout) {
    throwIfStopped();

    const snapshot = inspectSignupVerificationState();
    if (snapshot.state === 'step5' || snapshot.state === 'verification' || snapshot.state === 'error' || snapshot.state === 'email_exists' || snapshot.state === 'password') {
      return snapshot;
    }

    await sleep(200);
  }

  return inspectSignupVerificationState();
}

async function prepareSignupVerificationFlow(payload = {}, timeout = 30000) {
  const { password } = payload;
  const start = Date.now();
  let recoveryRound = 0;
  const maxRecoveryRounds = 3;

  while (Date.now() - start < timeout && recoveryRound < maxRecoveryRounds) {
    throwIfStopped();

    const roundNo = recoveryRound + 1;
    log(`步骤 4：正在检测当前页面状态，若出现密码框会先自动补密码（第 ${roundNo}/${maxRecoveryRounds} 轮）...`, 'info');
    const snapshot = await waitForSignupVerificationTransition(5000);

    if (snapshot.state === 'step5') {
      log('步骤 4：页面已进入验证码后的下一阶段，本步骤按已完成处理。', 'ok');
      return { ready: true, alreadyVerified: true, retried: recoveryRound };
    }

    if (snapshot.state === 'verification') {
      log(`步骤 4：验证码页面已就绪${recoveryRound ? `（期间自动恢复 ${recoveryRound} 次）` : ''}。`, 'ok');
      return { ready: true, retried: recoveryRound };
    }

    if (snapshot.state === 'email_exists') {
      throw new Error('当前邮箱已存在，需要重新开始新一轮。');
    }

    recoveryRound += 1;

    if (snapshot.state === 'error') {
      if (snapshot.retryButton && isActionEnabled(snapshot.retryButton)) {
        log(`步骤 4：检测到密码页超时报错，正在点击“重试”（第 ${recoveryRound}/${maxRecoveryRounds} 次）...`, 'warn');
        await humanPause(350, 900);
        simulateClick(snapshot.retryButton);
        await sleep(1200);
        continue;
      }

      log(`步骤 4：检测到异常页，但“重试”按钮暂不可用，准备继续等待（${recoveryRound}/${maxRecoveryRounds}）...`, 'warn');
      continue;
    }

    if (snapshot.state === 'password') {
      if (!password) {
        throw new Error('当前回到了密码页，但没有可用密码，无法自动重新提交。');
      }

      const passwordInput = snapshot.passwordInput || await waitForSignupPasswordInput(5000).catch(() => null);
      if (!passwordInput) {
        throw new Error(`步骤 4：已识别为密码页，但未找到可填写的密码框。URL: ${location.href}`);
      }

      if ((passwordInput.value || '') !== password) {
        log('步骤 4：页面仍停留在密码页，正在重新填写密码...', 'warn');
        const refilled = await fillSignupPasswordInputRobustly(passwordInput, password);
        if (!refilled) {
          throw new Error(`步骤 4：密码页重新填写密码失败。URL: ${location.href}`);
        }
      }

      if (snapshot.submitButton && isActionEnabled(snapshot.submitButton)) {
        log(`步骤 4：页面仍停留在密码页，正在重新点击“继续”（第 ${recoveryRound}/${maxRecoveryRounds} 次）...`, 'warn');
        await humanPause(350, 900);
        simulateClick(snapshot.submitButton);
        await sleep(1200);
        continue;
      }

      log(`步骤 4：页面仍停留在密码页，但“继续”按钮暂不可用，准备继续等待（${recoveryRound}/${maxRecoveryRounds}）...`, 'warn');
      continue;
    }

    log(`步骤 4：页面仍在切换中，准备继续等待（${recoveryRound}/${maxRecoveryRounds}）...`, 'warn');
  }

  throw new Error(`等待注册验证码页面就绪超时或自动恢复失败（已尝试 ${recoveryRound}/${maxRecoveryRounds} 轮）。URL: ${location.href}`);
}


async function waitForVerificationSubmitOutcome(step, timeout) {
  const resolvedTimeout = timeout ?? (step === 7 ? 30000 : 12000);
  const start = Date.now();

  while (Date.now() - start < resolvedTimeout) {
    throwIfStopped();

    const errorText = getVerificationErrorText();
    if (errorText) {
      return { invalidCode: true, errorText };
    }

    if (step === 4 && isStep5Ready()) {
      return { success: true };
    }

    if (step === 7 && isStep8Ready()) {
      return { success: true };
    }

    if (step === 7 && isAddPhonePageReady()) {
      return { success: true, addPhonePage: true };
    }

    await sleep(150);
  }

  if (isVerificationPageStillVisible()) {
    return {
      invalidCode: true,
      errorText: getVerificationErrorText() || '提交后仍停留在验证码页面，准备重新发送验证码。',
    };
  }

  return { success: true, assumed: true };
}

async function fillVerificationCode(step, payload) {
  const { code } = payload;
  if (!code) throw new Error('未提供验证码。');

  log(`步骤 ${step}：正在填写验证码：${code}`);

  if (step === 7) {
    await waitForLoginVerificationPageReady();
  }

  // Find code input — could be a single input or multiple separate inputs
  let codeInput = null;
  try {
    codeInput = await waitForElement(VERIFICATION_CODE_INPUT_SELECTOR, 10000);
  } catch {
    // Check for multiple single-digit inputs (common pattern)
    const singleInputs = document.querySelectorAll('input[maxlength="1"]');
    if (singleInputs.length >= 6) {
      log(`步骤 ${step}：发现分开的单字符验证码输入框，正在逐个填写...`);
      for (let i = 0; i < 6 && i < singleInputs.length; i++) {
        fillInput(singleInputs[i], code[i]);
        await sleep(100);
      }
      const outcome = await waitForVerificationSubmitOutcome(step);
      if (outcome.invalidCode) {
        log(`步骤 ${step}：验证码被拒绝：${outcome.errorText}`, 'warn');
      } else if (outcome.addPhonePage) {
        log(`步骤 ${step}：验证码已通过，并已跳转到手机号页面。`, 'ok');
      } else {
        log(`步骤 ${step}：验证码已通过${outcome.assumed ? '（按成功推定）' : ''}。`, 'ok');
      }
      return outcome;
    }
    throw new Error('未找到验证码输入框。URL: ' + location.href);
  }

  fillInput(codeInput, code);
  log(`步骤 ${step}：验证码已填写`);

  // Report complete BEFORE submit (page may navigate away)

  // Submit
  await sleep(500);
  const submitBtn = document.querySelector('button[type="submit"]')
    || await waitForElementByText('button', /verify|confirm|submit|continue|确认|验证/i, 5000).catch(() => null);

  if (submitBtn) {
    await humanPause(450, 1200);
    simulateClick(submitBtn);
    log(`步骤 ${step}：验证码已提交`);
  }

  const outcome = await waitForVerificationSubmitOutcome(step);
  if (outcome.invalidCode) {
    log(`步骤 ${step}：验证码被拒绝：${outcome.errorText}`, 'warn');
  } else if (outcome.addPhonePage) {
    log(`步骤 ${step}：验证码已通过，并已跳转到手机号页面。`, 'ok');
  } else {
    log(`步骤 ${step}：验证码已通过${outcome.assumed ? '（按成功推定）' : ''}。`, 'ok');
  }

  return outcome;
}

// ============================================================
// Step 6: Login with registered account (on OAuth auth page)
// ============================================================

async function waitForStep6EmailSubmitTransition(emailSubmittedAt, timeout = 12000) {
  const start = Date.now();
  let snapshot = inspectLoginAuthState();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    snapshot = inspectLoginAuthState();

    if (snapshot.state === 'verification_page') {
      return {
        action: 'done',
        result: createStep6SuccessResult(snapshot, {
          via: 'email_submit',
          loginVerificationRequestedAt: emailSubmittedAt,
        }),
      };
    }

    if (snapshot.state === 'password_page') {
      return { action: 'password', snapshot };
    }

    if (snapshot.state === 'login_timeout_error_page') {
      return {
        action: 'recoverable',
        result: createStep6RecoverableResult('login_timeout_error_page', snapshot, {
          message: '提交邮箱后进入登录超时报错页。',
        }),
      };
    }

    if (snapshot.state === 'oauth_consent_page') {
      throw new Error(`提交邮箱后页面直接进入 OAuth 授权页，未经过登录验证码页。URL: ${snapshot.url}`);
    }

    if (snapshot.state === 'add_phone_page') {
      throw new Error(`提交邮箱后页面直接进入手机号页面，未经过登录验证码页。URL: ${snapshot.url}`);
    }

    await sleep(250);
  }

  snapshot = inspectLoginAuthState();
  if (snapshot.state === 'verification_page') {
    return {
      action: 'done',
      result: createStep6SuccessResult(snapshot, {
        via: 'email_submit',
        loginVerificationRequestedAt: emailSubmittedAt,
      }),
    };
  }
  if (snapshot.state === 'password_page') {
    return { action: 'password', snapshot };
  }
  if (snapshot.state === 'login_timeout_error_page') {
    return {
      action: 'recoverable',
      result: createStep6RecoverableResult('login_timeout_error_page', snapshot, {
        message: '提交邮箱后进入登录超时报错页。',
      }),
    };
  }
  if (snapshot.state === 'oauth_consent_page') {
    throw new Error(`提交邮箱后页面直接进入 OAuth 授权页，未经过登录验证码页。URL: ${snapshot.url}`);
  }
  if (snapshot.state === 'add_phone_page') {
    throw new Error(`提交邮箱后页面直接进入手机号页面，未经过登录验证码页。URL: ${snapshot.url}`);
  }

  return {
    action: 'recoverable',
    result: createStep6RecoverableResult('email_submit_stalled', snapshot, {
      message: '提交邮箱后长时间未进入密码页或登录验证码页。',
    }),
  };
}

async function waitForStep6PasswordSubmitTransition(passwordSubmittedAt, timeout = 10000) {
  const start = Date.now();
  let snapshot = inspectLoginAuthState();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    snapshot = inspectLoginAuthState();

    if (snapshot.state === 'verification_page') {
      return {
        action: 'done',
        result: createStep6SuccessResult(snapshot, {
          via: 'password_submit',
          loginVerificationRequestedAt: passwordSubmittedAt,
        }),
      };
    }

    if (snapshot.state === 'login_timeout_error_page') {
      return {
        action: 'recoverable',
        result: createStep6RecoverableResult('login_timeout_error_page', snapshot, {
          message: '提交密码后进入登录超时报错页。',
        }),
      };
    }

    if (snapshot.state === 'oauth_consent_page') {
      throw new Error(`提交密码后页面直接进入 OAuth 授权页，未经过登录验证码页。URL: ${snapshot.url}`);
    }

    if (snapshot.state === 'add_phone_page') {
      throw new Error(`提交密码后页面直接进入手机号页面，未经过登录验证码页。URL: ${snapshot.url}`);
    }

    await sleep(250);
  }

  snapshot = inspectLoginAuthState();
  if (snapshot.state === 'verification_page') {
    return {
      action: 'done',
      result: createStep6SuccessResult(snapshot, {
        via: 'password_submit',
        loginVerificationRequestedAt: passwordSubmittedAt,
      }),
    };
  }
  if (snapshot.state === 'login_timeout_error_page') {
    return {
      action: 'recoverable',
      result: createStep6RecoverableResult('login_timeout_error_page', snapshot, {
        message: '提交密码后进入登录超时报错页。',
      }),
    };
  }
  if (snapshot.state === 'oauth_consent_page') {
    throw new Error(`提交密码后页面直接进入 OAuth 授权页，未经过登录验证码页。URL: ${snapshot.url}`);
  }
  if (snapshot.state === 'add_phone_page') {
    throw new Error(`提交密码后页面直接进入手机号页面，未经过登录验证码页。URL: ${snapshot.url}`);
  }
  if (snapshot.state === 'password_page' && snapshot.switchTrigger) {
    return { action: 'switch', snapshot };
  }

  return {
    action: 'recoverable',
    result: createStep6RecoverableResult('password_submit_stalled', snapshot, {
      message: '提交密码后仍未进入登录验证码页。',
    }),
  };
}

async function waitForStep6SwitchTransition(loginVerificationRequestedAt, timeout = 10000) {
  const start = Date.now();
  let snapshot = inspectLoginAuthState();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    snapshot = inspectLoginAuthState();

    if (snapshot.state === 'verification_page') {
      return createStep6SuccessResult(snapshot, {
        via: 'switch_to_one_time_code_login',
        loginVerificationRequestedAt,
      });
    }

    if (snapshot.state === 'login_timeout_error_page') {
      return createStep6RecoverableResult('login_timeout_error_page', snapshot, {
        message: '切换到一次性验证码登录后进入登录超时报错页。',
      });
    }

    if (snapshot.state === 'oauth_consent_page') {
      throw new Error(`切换到一次性验证码登录后页面直接进入 OAuth 授权页，未经过登录验证码页。URL: ${snapshot.url}`);
    }

    if (snapshot.state === 'add_phone_page') {
      throw new Error(`切换到一次性验证码登录后页面直接进入手机号页面，未经过登录验证码页。URL: ${snapshot.url}`);
    }

    await sleep(250);
  }

  snapshot = inspectLoginAuthState();
  if (snapshot.state === 'verification_page') {
    return createStep6SuccessResult(snapshot, {
      via: 'switch_to_one_time_code_login',
      loginVerificationRequestedAt,
    });
  }
  if (snapshot.state === 'login_timeout_error_page') {
    return createStep6RecoverableResult('login_timeout_error_page', snapshot, {
      message: '切换到一次性验证码登录后进入登录超时报错页。',
    });
  }
  if (snapshot.state === 'oauth_consent_page') {
    throw new Error(`切换到一次性验证码登录后页面直接进入 OAuth 授权页，未经过登录验证码页。URL: ${snapshot.url}`);
  }
  if (snapshot.state === 'add_phone_page') {
    throw new Error(`切换到一次性验证码登录后页面直接进入手机号页面，未经过登录验证码页。URL: ${snapshot.url}`);
  }

  return createStep6RecoverableResult('one_time_code_switch_stalled', snapshot, {
    message: '点击一次性验证码登录后仍未进入登录验证码页。',
  });
}

async function step6SwitchToOneTimeCodeLogin(snapshot) {
  const switchTrigger = snapshot?.switchTrigger || findOneTimeCodeLoginTrigger();
  if (!switchTrigger || !isActionEnabled(switchTrigger)) {
    return createStep6RecoverableResult('missing_one_time_code_trigger', inspectLoginAuthState(), {
      message: '当前登录页没有可用的一次性验证码登录入口。',
    });
  }

  log('步骤 6：已检测到一次性验证码登录入口，准备切换...');
  const loginVerificationRequestedAt = Date.now();
  await humanPause(350, 900);
  simulateClick(switchTrigger);
  log('步骤 6：已点击一次性验证码登录');
  await sleep(1200);
  return waitForStep6SwitchTransition(loginVerificationRequestedAt);
}

async function step6LoginFromPasswordPage(payload, snapshot) {
  const currentSnapshot = snapshot || inspectLoginAuthState();

  if (currentSnapshot.passwordInput) {
    if (!payload.password) {
      throw new Error('登录时缺少密码，步骤 6 无法继续。');
    }

    log('步骤 6：已进入密码页，准备填写密码...');
    await humanPause(550, 1450);
    fillInput(currentSnapshot.passwordInput, payload.password);
    log('步骤 6：已填写密码');

    await sleep(500);
    const passwordSubmittedAt = Date.now();
    await triggerLoginSubmitAction(currentSnapshot.submitButton, currentSnapshot.passwordInput);
    log('步骤 6：已提交密码');

    const transition = await waitForStep6PasswordSubmitTransition(passwordSubmittedAt);
    if (transition.action === 'done') {
      log('步骤 6：已进入登录验证码页面。', 'ok');
      return transition.result;
    }
    if (transition.action === 'recoverable') {
      log(`步骤 6：${transition.result.message || '提交密码后仍未进入登录验证码页面，准备重新执行步骤 6。'}`, 'warn');
      return transition.result;
    }
    if (transition.action === 'switch') {
      return step6SwitchToOneTimeCodeLogin(transition.snapshot);
    }

    return createStep6RecoverableResult('password_submit_unknown', inspectLoginAuthState(), {
      message: '提交密码后未得到可用的下一步状态。',
    });
  }

  if (currentSnapshot.switchTrigger) {
    return step6SwitchToOneTimeCodeLogin(currentSnapshot);
  }

  return createStep6RecoverableResult('password_page_unactionable', currentSnapshot, {
    message: '当前停留在登录页，但没有可提交密码的输入框，也没有一次性验证码登录入口。',
  });
}

async function step6LoginFromEmailPage(payload, snapshot) {
  const currentSnapshot = snapshot || inspectLoginAuthState();
  const emailInput = currentSnapshot.emailInput || getLoginEmailInput();
  if (!emailInput) {
    throw new Error('在登录页未找到邮箱输入框。URL: ' + location.href);
  }

  if ((emailInput.value || '').trim() !== payload.email) {
    await humanPause(500, 1400);
    fillInput(emailInput, payload.email);
    log('步骤 6：已填写邮箱');
  } else {
    log('步骤 6：邮箱已在输入框中，准备提交...');
  }

  await sleep(500);
  const emailSubmittedAt = Date.now();
  await triggerLoginSubmitAction(currentSnapshot.submitButton, emailInput);
  log('步骤 6：已提交邮箱');

  const transition = await waitForStep6EmailSubmitTransition(emailSubmittedAt);
  if (transition.action === 'done') {
    log('步骤 6：已进入登录验证码页面。', 'ok');
    return transition.result;
  }
  if (transition.action === 'recoverable') {
    log(`步骤 6：${transition.result.message || '提交邮箱后仍未进入目标页面，准备重新执行步骤 6。'}`, 'warn');
    return transition.result;
  }
  if (transition.action === 'password') {
    return step6LoginFromPasswordPage(payload, transition.snapshot);
  }

  return createStep6RecoverableResult('email_submit_unknown', inspectLoginAuthState(), {
    message: '提交邮箱后未得到可用的下一步状态。',
  });
}

async function step6_login(payload) {
  const { email } = payload;
  if (!email) throw new Error('登录时缺少邮箱地址。');

  log(`步骤 6：正在使用 ${email} 登录...`);

  const snapshot = await waitForKnownLoginAuthState(15000);

  if (snapshot.state === 'verification_page') {
    log('步骤 6：登录验证码页面已就绪。', 'ok');
    return createStep6SuccessResult(snapshot, { via: 'already_on_verification_page' });
  }

  if (snapshot.state === 'login_timeout_error_page') {
    log('步骤 6：检测到登录超时报错，准备重新执行步骤 6。', 'warn');
    return createStep6RecoverableResult('login_timeout_error_page', snapshot, {
      message: '当前页面处于登录超时报错页。',
    });
  }

  if (snapshot.state === 'email_page') {
    return step6LoginFromEmailPage(payload, snapshot);
  }

  if (snapshot.state === 'password_page') {
    return step6LoginFromPasswordPage(payload, snapshot);
  }

  throwForStep6FatalState(snapshot);
  throw new Error(`无法识别当前登录页面状态。URL: ${snapshot?.url || location.href}`);
}

// ============================================================
// Step 8: Find "继续" on OAuth consent page for debugger click
// ============================================================
// After login + verification, page shows:
// "使用 ChatGPT 登录到 Codex" with a "继续" submit button.
// Background performs the actual click through the debugger Input API.

async function step8_findAndClick() {
  log('步骤 8：正在查找 OAuth 同意页的“继续”按钮...');

  const continueBtn = await prepareStep8ContinueButton();

  const rect = getSerializableRect(continueBtn);
  log('步骤 8：已找到“继续”按钮并准备好调试器点击坐标。');
  return {
    rect,
    buttonText: (continueBtn.textContent || '').trim(),
    url: location.href,
  };
}

function getStep8State() {
  const continueBtn = getPrimaryContinueButton();
  const obstruction = continueBtn ? getElementObstructionInfo(continueBtn) : null;
  const state = {
    url: location.href,
    consentPage: isOAuthConsentPage(),
    consentReady: isStep8Ready(),
    verificationPage: isVerificationPageStillVisible(),
    addPhonePage: isAddPhonePageReady(),
    buttonFound: Boolean(continueBtn),
    buttonEnabled: isButtonEnabled(continueBtn),
    buttonText: continueBtn ? getActionText(continueBtn) : '',
    buttonObstructed: Boolean(obstruction?.obstructed),
    blockingElement: obstruction?.blockingElement || '',
  };

  if (continueBtn) {
    try {
      state.rect = getSerializableRect(continueBtn);
    } catch {
      state.rect = null;
    }
  }

  return state;
}

async function step8_triggerContinue(payload = {}) {
  const strategy = payload?.strategy || 'requestSubmit';
  const continueBtn = await prepareStep8ContinueButton({
    findTimeoutMs: payload?.findTimeoutMs,
    enabledTimeoutMs: payload?.enabledTimeoutMs,
  });
  const form = continueBtn.form || continueBtn.closest('form');

  switch (strategy) {
    case 'requestSubmit':
      if (!form || typeof form.requestSubmit !== 'function') {
        throw new Error('“继续”按钮当前不在可提交的 form 中，无法使用 requestSubmit。URL: ' + location.href);
      }
      form.requestSubmit(continueBtn);
      break;
    case 'nativeClick':
      continueBtn.click();
      break;
    case 'dispatchClick':
      simulateClick(continueBtn);
      break;
    default:
      throw new Error(`未知的 Step 8 触发策略：${strategy}`);
  }

  log(`Step 8: continue button triggered via ${strategy}.`);
  return {
    strategy,
    ...getStep8State(),
  };
}

async function prepareStep8ContinueButton(options = {}) {
  const {
    findTimeoutMs = 10000,
    enabledTimeoutMs = 8000,
  } = options;

  const continueBtn = await findContinueButton(findTimeoutMs);
  await waitForButtonEnabled(continueBtn, enabledTimeoutMs);

  await humanPause(250, 700);
  continueBtn.scrollIntoView({ behavior: 'auto', block: 'center' });
  continueBtn.focus();
  await waitForStableButtonRect(continueBtn);
  const obstruction = getElementObstructionInfo(continueBtn);
  if (obstruction.obstructed) {
    log(`步骤 8：“继续”按钮当前被 ${obstruction.blockingElement || '弹窗/浮层'} 遮挡，仍会通过表单/DOM 策略识别并尝试继续。`, 'warn');
  }
  return continueBtn;
}

async function findContinueButton(timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    throwIfStopped();
    if (isAddPhonePageReady()) {
      throw new Error('当前页面已进入手机号页面，不是 OAuth 授权同意页。URL: ' + location.href);
    }
    const button = getPrimaryContinueButton();
    if (button && isStep8Ready()) {
      return button;
    }
    await sleep(150);
  }

  throw new Error('在 OAuth 同意页未找到“继续”按钮，或页面尚未进入授权同意状态。URL: ' + location.href);
}

async function waitForButtonEnabled(button, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    throwIfStopped();
    if (isButtonEnabled(button)) return;
    await sleep(150);
  }
  throw new Error('“继续”按钮长时间不可点击。URL: ' + location.href);
}

function isButtonEnabled(button) {
  return Boolean(button)
    && !button.disabled
    && button.getAttribute('aria-disabled') !== 'true';
}

async function waitForStableButtonRect(button, timeout = 1500) {
  let previous = null;
  let stableSamples = 0;
  const start = Date.now();

  while (Date.now() - start < timeout) {
    throwIfStopped();
    const rect = button?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      const snapshot = {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };

      if (
        previous
        && Math.abs(snapshot.left - previous.left) < 1
        && Math.abs(snapshot.top - previous.top) < 1
        && Math.abs(snapshot.width - previous.width) < 1
        && Math.abs(snapshot.height - previous.height) < 1
      ) {
        stableSamples += 1;
        if (stableSamples >= 2) {
          return;
        }
      } else {
        stableSamples = 0;
      }

      previous = snapshot;
    }

    await sleep(80);
  }
}

function getSerializableRect(el) {
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    throw new Error('滚动后“继续”按钮没有可点击尺寸。URL: ' + location.href);
  }
  const point = getBestElementClickPoint(el);

  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    centerX: point.x,
    centerY: point.y,
    obstructed: Boolean(point.obstructed),
    blockingElement: point.blockingElement ? describeBlockingElement(point.blockingElement) : '',
  };
}

// ============================================================
// Step 5: Fill Name & Birthday / Age
// ============================================================

async function step5_fillNameBirthday(payload) {
  const { firstName, lastName, age, year, month, day } = payload;
  if (!firstName || !lastName) throw new Error('未提供姓名数据。');

  const resolvedAge = age ?? (year ? new Date().getFullYear() - Number(year) : null);
  const hasBirthdayData = [year, month, day].every(value => value != null && !Number.isNaN(Number(value)));
  if (!hasBirthdayData && (resolvedAge == null || Number.isNaN(Number(resolvedAge)))) {
    throw new Error('未提供生日或年龄数据。');
  }

  const fullName = `${firstName} ${lastName}`;
  log(`步骤 5：正在填写姓名：${fullName}`);

  // Actual DOM structure:
  // - Full name: <input name="name" placeholder="全名" type="text">
  // - Birthday: React Aria DateField or hidden input[name="birthday"]
  // - Age: <input name="age" type="text|number">

  const nameResult = await fillProfileNameFields(firstName, lastName);
  log(`步骤 5：姓名已填写：${nameResult.value}（${nameResult.mode}）`);

  let birthdayMode = false;
  let ageInput = null;
  let yearSpinner = null;
  let monthSpinner = null;
  let daySpinner = null;
  let hiddenBirthday = null;
  let yearReactSelect = null;
  let monthReactSelect = null;
  let dayReactSelect = null;
  let nativeBirthdayControls = null;
  let visibleAgeInput = false;
  let visibleBirthdaySpinners = false;
  let visibleBirthdaySelects = false;
  let visibleNativeBirthday = false;

  for (let i = 0; i < 100; i++) {
    yearSpinner = document.querySelector('[role="spinbutton"][data-type="year"]');
    monthSpinner = document.querySelector('[role="spinbutton"][data-type="month"]');
    daySpinner = document.querySelector('[role="spinbutton"][data-type="day"]');
    hiddenBirthday = document.querySelector('input[name="birthday"]');
    ageInput = findVisibleAgeInput();
    nativeBirthdayControls = findNativeBirthdayControls();
    yearReactSelect = findBirthdayReactAriaSelectByLabels(['年', 'Year', 'year']);
    monthReactSelect = findBirthdayReactAriaSelectByLabels(['月', 'Month', 'month']);
    dayReactSelect = findBirthdayReactAriaSelectByLabels(['天', '日', 'Day', 'day']);

    visibleAgeInput = Boolean(ageInput && isVisibleElement(ageInput));
    visibleNativeBirthday = Boolean(
      nativeBirthdayControls?.dateInput
      || (nativeBirthdayControls?.year && nativeBirthdayControls?.month && nativeBirthdayControls?.day)
    );
    visibleBirthdaySpinners = Boolean(
      yearSpinner
      && monthSpinner
      && daySpinner
      && isVisibleElement(yearSpinner)
      && isVisibleElement(monthSpinner)
      && isVisibleElement(daySpinner)
    );
    visibleBirthdaySelects = Boolean(
      yearReactSelect?.button
      && monthReactSelect?.button
      && dayReactSelect?.button
      && isVisibleElement(yearReactSelect.button)
      && isVisibleElement(monthReactSelect.button)
      && isVisibleElement(dayReactSelect.button)
    );

    if (visibleAgeInput) break;
    if (visibleNativeBirthday || visibleBirthdaySpinners || visibleBirthdaySelects || hiddenBirthday) {
      birthdayMode = true;
      break;
    }
    await sleep(100);
  }

  if (birthdayMode) {
    if (!hasBirthdayData) {
      throw new Error('检测到生日字段，但未提供生日数据。');
    }

    let birthdayFilled = false;
    const desiredDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const nativeBirthdayControls = findNativeBirthdayControls();
    const yearSpinner = document.querySelector('[role="spinbutton"][data-type="year"]');
    const monthSpinner = document.querySelector('[role="spinbutton"][data-type="month"]');
    const daySpinner = document.querySelector('[role="spinbutton"][data-type="day"]');
    const yearReactSelect = findBirthdayReactAriaSelectByLabels(['年', 'Year', 'year']);
    const monthReactSelect = findBirthdayReactAriaSelectByLabels(['月', 'Month', 'month']);
    const dayReactSelect = findBirthdayReactAriaSelectByLabels(['天', '日', 'Day', 'day']);

    if (nativeBirthdayControls.dateInput) {
      log('步骤 5：检测到原生日期输入框，正在填写生日...');
      await humanPause(450, 1100);
      fillInput(nativeBirthdayControls.dateInput, desiredDate);
      birthdayFilled = true;
      log(`步骤 5：生日已填写：${desiredDate}`);
    }

    if (!birthdayFilled && nativeBirthdayControls.year && nativeBirthdayControls.month && nativeBirthdayControls.day) {
      log('步骤 5：检测到原生生日年月日字段，正在填写生日...');
      await humanPause(450, 1100);
      setNativeDatePartControl(nativeBirthdayControls.year, year, 'year');
      await humanPause(200, 550);
      setNativeDatePartControl(nativeBirthdayControls.month, month, 'month');
      await humanPause(200, 550);
      setNativeDatePartControl(nativeBirthdayControls.day, day, 'day');
      birthdayFilled = true;
      log(`步骤 5：生日已填写：${desiredDate}`);
    }

    if (!birthdayFilled && yearReactSelect?.nativeSelect && monthReactSelect?.nativeSelect && dayReactSelect?.nativeSelect) {
      const hiddenBirthday = document.querySelector('input[name="birthday"]');

      log('步骤 5：检测到 React Aria 下拉生日字段，正在填写生日...');
      await humanPause(450, 1100);
      await setReactAriaBirthdaySelect(yearReactSelect, year);
      await humanPause(250, 650);
      await setReactAriaBirthdaySelect(monthReactSelect, month);
      await humanPause(250, 650);
      await setReactAriaBirthdaySelect(dayReactSelect, day);

      if (hiddenBirthday) {
        const start = Date.now();
        while (Date.now() - start < 2000) {
          if ((hiddenBirthday.value || '') === desiredDate) break;
          await sleep(100);
        }

        if ((hiddenBirthday.value || '') !== desiredDate) {
          throw new Error(`生日值未成功写入页面。期望 ${desiredDate}，实际 ${(hiddenBirthday.value || '空')}。`);
        }
      }

      log(`步骤 5：React Aria 生日已填写：${desiredDate}`);
      birthdayFilled = true;
    }

    if (!birthdayFilled && yearSpinner && monthSpinner && daySpinner) {
      log('步骤 5：检测到生日字段，正在填写生日...');

      async function setSpinButton(el, value) {
        el.focus();
        await sleep(100);
        document.execCommand('selectAll', false, null);
        await sleep(50);

        const valueStr = String(value);
        for (const char of valueStr) {
          el.dispatchEvent(
            typeof createKeyboardEventCompat === 'function'
              ? createKeyboardEventCompat('keydown', { key: char, code: `Digit${char}`, bubbles: true })
              : new KeyboardEvent('keydown', { key: char, code: `Digit${char}`, bubbles: true })
          );
          el.dispatchEvent(
            typeof createKeyboardEventCompat === 'function'
              ? createKeyboardEventCompat('keypress', { key: char, code: `Digit${char}`, bubbles: true })
              : new KeyboardEvent('keypress', { key: char, code: `Digit${char}`, bubbles: true })
          );
          el.dispatchEvent(
            typeof createInputEventCompat === 'function'
              ? createInputEventCompat('beforeinput', { inputType: 'insertText', data: char, bubbles: true })
              : new InputEvent('beforeinput', { inputType: 'insertText', data: char, bubbles: true })
          );
          el.dispatchEvent(
            typeof createInputEventCompat === 'function'
              ? createInputEventCompat('input', { inputType: 'insertText', data: char, bubbles: true })
              : new InputEvent('input', { inputType: 'insertText', data: char, bubbles: true })
          );
          await sleep(50);
        }

        el.dispatchEvent(
          typeof createKeyboardEventCompat === 'function'
            ? createKeyboardEventCompat('keyup', { key: 'Tab', code: 'Tab', bubbles: true })
            : new KeyboardEvent('keyup', { key: 'Tab', code: 'Tab', bubbles: true })
        );
        el.blur();
        await sleep(100);
      }

      await humanPause(450, 1100);
      await setSpinButton(yearSpinner, year);
      await humanPause(250, 650);
      await setSpinButton(monthSpinner, String(month).padStart(2, '0'));
      await humanPause(250, 650);
      await setSpinButton(daySpinner, String(day).padStart(2, '0'));
      birthdayFilled = true;
      log(`步骤 5：生日已填写：${desiredDate}`);
    }

    if (setHiddenBirthdayValue(year, month, day)) {
      birthdayFilled = true;
    }

    if (!birthdayFilled) {
      throw new Error('检测到生日区域，但未能识别可填写的生日控件。URL: ' + location.href);
    }
  } else if (ageInput) {
    if (resolvedAge == null || Number.isNaN(Number(resolvedAge))) {
      throw new Error('检测到年龄字段，但未提供年龄数据。');
    }
    await humanPause(500, 1300);
    fillInput(ageInput, String(resolvedAge));
    log(`步骤 5：年龄已填写：${resolvedAge}`);
  } else {
    throw new Error('未找到生日或年龄输入项。URL: ' + location.href);
  }

  await sleep(300);
  const consentResult = await acceptStep5RequiredConsents();
  if (consentResult.remaining.length) {
    throw new Error(`步骤 5：仍有 ${consentResult.remaining.length} 个必需同意项未勾选，无法提交。`);
  }

  // Click "完成帐户创建" button
  await sleep(500);
  let completeBtn = findSignupSubmitAction(/完成|完成(?:帐户|账户|账号)创建|创建(?:帐户|账户|账号)|提交|继续|同意|确认|确定|create(?:\s*account)?|continue|finish|done|agree|submit|confirm/i, { allowDisabled: true })
    || await waitForElementByText('button', /完成|完成(?:帐户|账户|账号)创建|创建(?:帐户|账户|账号)|提交|继续|同意|确认|确定|create(?:\s*account)?|continue|finish|done|agree|submit|confirm/i, 5000).catch(() => null);
  if (!completeBtn) {
    throw new Error('未找到“完成帐户创建”按钮。URL: ' + location.href);
  }

  await waitForSignupActionEnabled(completeBtn, 15000, '完成帐户创建按钮');
  await clickSignupAction(completeBtn, '完成帐户创建按钮');
  log('步骤 5：已点击“完成帐户创建”，正在等待页面结果...');

  let outcome = await waitForStep5SubmitOutcome();
  if (outcome.consentRequired) {
    log(`步骤 5：页面要求先确认隐私/个人信息同意项，正在补勾并重试：${outcome.errorText}`, 'warn');
    const retryConsent = await acceptStep5RequiredConsents();
    if (!retryConsent.total || retryConsent.remaining.length) {
      throw new Error(`步骤 5：${outcome.errorText}`);
    }

    completeBtn = findSignupSubmitAction(/完成|完成(?:帐户|账户|账号)创建|创建(?:帐户|账户|账号)|提交|继续|同意|确认|确定|create(?:\s*account)?|continue|finish|done|agree|submit|confirm/i, { allowDisabled: true })
      || await waitForElementByText('button', /完成|完成(?:帐户|账户|账号)创建|创建(?:帐户|账户|账号)|提交|继续|同意|确认|确定|create(?:\s*account)?|continue|finish|done|agree|submit|confirm/i, 5000).catch(() => null);
    if (!completeBtn) {
      throw new Error('未找到“完成帐户创建”按钮。URL: ' + location.href);
    }

    await waitForSignupActionEnabled(completeBtn, 15000, '完成帐户创建按钮');
    await clickSignupAction(completeBtn, '完成帐户创建按钮');
    log('步骤 5：已补勾同意项并重新点击“完成帐户创建”，正在等待页面结果...');
    outcome = await waitForStep5SubmitOutcome();
  }

  if (outcome.consentRequired) {
    throw new Error(`步骤 5：${outcome.errorText}`);
  }

  if (outcome.invalidProfile) {
    throw new Error(`步骤 5：${outcome.errorText}`);
  }

  if (outcome.onboardingBlocked) {
    throw new Error(`步骤 5：${outcome.errorText}`);
  }

  log(`步骤 5：资料已通过。`, 'ok');
  reportComplete(5, {
    addPhonePage: Boolean(outcome.addPhonePage),
    onboardingPage: Boolean(outcome.onboardingPage),
    onboardingHandled: Boolean(outcome.onboardingHandled),
  });
}
