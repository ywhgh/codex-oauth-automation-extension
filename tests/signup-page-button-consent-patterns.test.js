const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadSignupPagePatterns() {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'content', 'signup-page.js'),
    'utf8'
  );
  const sandbox = {
    console: {
      log() {},
      warn() {},
      error() {},
    },
    location: {
      href: 'https://auth.openai.com/about-you',
      hostname: 'auth.openai.com',
      pathname: '/about-you',
    },
    chrome: {
      runtime: {
        onMessage: {
          addListener() {},
        },
        sendMessage() {
          return Promise.resolve({ ok: true });
        },
      },
    },
    window: {},
    self: {},
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);

  return vm.runInContext(`${source}
({
  ONE_TIME_CODE_LOGIN_PATTERN,
  RESEND_VERIFICATION_CODE_PATTERN,
  EXTRA_ONE_TIME_CODE_LOGIN_PATTERN,
  EXTRA_RESEND_VERIFICATION_CODE_PATTERN,
  SIGNUP_CONTINUE_PATTERN,
  EXTRA_SIGNUP_CONTINUE_PATTERN,
  CONTINUE_ACTION_PATTERN,
  EXTRA_CONTINUE_ACTION_PATTERN,
  STEP5_CONSENT_PAGE_PATTERN,
  EXTRA_STEP5_CONSENT_PAGE_PATTERN,
  STEP5_CONSENT_AGREE_ALL_PATTERN,
  EXTRA_STEP5_CONSENT_AGREE_ALL_PATTERN,
  STEP5_CONSENT_REQUIRED_PATTERN,
  EXTRA_STEP5_CONSENT_REQUIRED_PATTERN,
  STEP5_CONSENT_OPTIONAL_PATTERN,
  EXTRA_STEP5_CONSENT_OPTIONAL_PATTERN,
  STEP5_CONSENT_ERROR_PATTERN,
  EXTRA_STEP5_CONSENT_ERROR_PATTERN,
  STEP5_ONBOARDING_PAGE_PATTERN,
  EXTRA_STEP5_ONBOARDING_PAGE_PATTERN,
  STEP5_ONBOARDING_SKIP_PATTERN,
  EXTRA_STEP5_ONBOARDING_SKIP_PATTERN,
  STEP5_ONBOARDING_OPTION_PATTERN,
  EXTRA_STEP5_ONBOARDING_OPTION_PATTERN,
  AUTH_TIMEOUT_ERROR_DETAIL_PATTERN,
  normalizePatternText,
});`, sandbox);
}

test('signup page button patterns cover Chinese and English labels', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.SIGNUP_CONTINUE_PATTERN.test('完成账户创建'), true);
  assert.equal(patterns.SIGNUP_CONTINUE_PATTERN.test('Confirm'), true);
  assert.equal(patterns.CONTINUE_ACTION_PATTERN.test('授权'), true);
  assert.equal(patterns.CONTINUE_ACTION_PATTERN.test('Allow'), true);
  assert.equal(patterns.ONE_TIME_CODE_LOGIN_PATTERN.test('用邮箱验证码登录'), true);
  assert.equal(patterns.RESEND_VERIFICATION_CODE_PATTERN.test('重新获取验证码'), true);
});

test('signup page patterns cover additional browser locale labels', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.EXTRA_SIGNUP_CONTINUE_PATTERN.test('Continuar'), true);
  assert.equal(patterns.EXTRA_CONTINUE_ACTION_PATTERN.test('Разрешить'), true);
  assert.equal(patterns.EXTRA_ONE_TIME_CODE_LOGIN_PATTERN.test('コードでログイン'), true);
  assert.equal(patterns.EXTRA_RESEND_VERIFICATION_CODE_PATTERN.test('코드 다시 보내기'), true);
  assert.equal(patterns.EXTRA_ONE_TIME_CODE_LOGIN_PATTERN.test('log masuk dengan kod'), true);
  assert.equal(patterns.EXTRA_SIGNUP_CONTINUE_PATTERN.test('teruskan'), true);
  assert.equal(
    patterns.EXTRA_SIGNUP_CONTINUE_PATTERN.test(patterns.normalizePatternText('Créer un compte')),
    true
  );
});

test('step 5 consent patterns cover age-page agree-all cascade', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.STEP5_CONSENT_PAGE_PATTERN.test('我同意以下所有各项'), true);
  assert.equal(patterns.STEP5_CONSENT_AGREE_ALL_PATTERN.test('我同意以下所有各项'), true);
  assert.equal(patterns.STEP5_CONSENT_REQUIRED_PATTERN.test('收集和使用个人信息（强制）'), true);
  assert.equal(patterns.STEP5_CONSENT_REQUIRED_PATTERN.test('向第三方提供个人信息（强制）'), true);
  assert.equal(patterns.STEP5_CONSENT_OPTIONAL_PATTERN.test('营销推广（可选）'), true);
  assert.equal(patterns.STEP5_CONSENT_ERROR_PATTERN.test('请接受以继续'), true);
});

test('step 5 consent patterns cover additional locales', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.EXTRA_STEP5_CONSENT_PAGE_PATTERN.test('Accept all personal information mandatory'), true);
  assert.equal(patterns.EXTRA_STEP5_CONSENT_AGREE_ALL_PATTERN.test('모두 동의'), true);
  assert.equal(patterns.EXTRA_STEP5_CONSENT_REQUIRED_PATTERN.test('обязательно'), true);
  assert.equal(patterns.EXTRA_STEP5_CONSENT_OPTIONAL_PATTERN.test('facoltativo'), true);
  assert.equal(patterns.EXTRA_STEP5_CONSENT_PAGE_PATTERN.test('sila terima untuk meneruskan'), true);
  assert.equal(patterns.EXTRA_STEP5_CONSENT_AGREE_ALL_PATTERN.test('terima semua'), true);
  assert.equal(
    patterns.EXTRA_STEP5_CONSENT_ERROR_PATTERN.test(patterns.normalizePatternText('Acceptez pour continuer')),
    true
  );
});

test('step 5 onboarding patterns cover use-case page labels', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.STEP5_ONBOARDING_PAGE_PATTERN.test('是什么促使你使用 ChatGPT?'), true);
  assert.equal(patterns.STEP5_ONBOARDING_PAGE_PATTERN.test('What brings you to ChatGPT?'), true);
  assert.equal(patterns.STEP5_ONBOARDING_OPTION_PATTERN.test('个人任务'), true);
  assert.equal(patterns.STEP5_ONBOARDING_OPTION_PATTERN.test('Other'), true);
  assert.equal(patterns.STEP5_ONBOARDING_SKIP_PATTERN.test('跳过'), true);
  assert.equal(patterns.STEP5_ONBOARDING_SKIP_PATTERN.test('Skip for now'), true);
});

test('step 5 onboarding patterns cover additional locales', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.EXTRA_STEP5_ONBOARDING_PAGE_PATTERN.test('Pour le travail'), true);
  assert.equal(patterns.EXTRA_STEP5_ONBOARDING_OPTION_PATTERN.test('Diversao e entretenimento'), true);
  assert.equal(patterns.EXTRA_STEP5_ONBOARDING_SKIP_PATTERN.test('Не сейчас'), true);
  assert.equal(patterns.EXTRA_STEP5_ONBOARDING_PAGE_PATTERN.test('untuk kerja'), true);
  assert.equal(patterns.EXTRA_STEP5_ONBOARDING_OPTION_PATTERN.test('tugasan peribadi'), true);
  assert.equal(patterns.EXTRA_STEP5_ONBOARDING_SKIP_PATTERN.test('langkau buat masa ini'), true);
});

test('auth retryable error detail pattern covers timeout and invalid state pages', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.AUTH_TIMEOUT_ERROR_DETAIL_PATTERN.test('Operation timed out'), true);
  assert.equal(patterns.AUTH_TIMEOUT_ERROR_DETAIL_PATTERN.test('验证过程中出错 (invalid_state)。请重试。'), true);
  assert.equal(patterns.AUTH_TIMEOUT_ERROR_DETAIL_PATTERN.test('Route Error (405 Method Not Allowed)'), true);
});
