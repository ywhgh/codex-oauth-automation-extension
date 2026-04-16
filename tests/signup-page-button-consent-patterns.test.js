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
  SIGNUP_CONTINUE_PATTERN,
  CONTINUE_ACTION_PATTERN,
  STEP5_CONSENT_PAGE_PATTERN,
  STEP5_CONSENT_AGREE_ALL_PATTERN,
  STEP5_CONSENT_REQUIRED_PATTERN,
  STEP5_CONSENT_OPTIONAL_PATTERN,
  STEP5_CONSENT_ERROR_PATTERN,
});`, sandbox);
}

test('signup page button patterns cover Chinese and English labels', () => {
  const patterns = loadSignupPagePatterns();

  assert.equal(patterns.SIGNUP_CONTINUE_PATTERN.test('完成帐户创建'), true);
  assert.equal(patterns.SIGNUP_CONTINUE_PATTERN.test('Confirm'), true);
  assert.equal(patterns.CONTINUE_ACTION_PATTERN.test('授权'), true);
  assert.equal(patterns.CONTINUE_ACTION_PATTERN.test('Allow'), true);
  assert.equal(patterns.ONE_TIME_CODE_LOGIN_PATTERN.test('用邮箱验证码登录'), true);
  assert.equal(patterns.RESEND_VERIFICATION_CODE_PATTERN.test('重新获取验证码'), true);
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
