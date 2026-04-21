const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

function extractFunction(name) {
  const markers = [`async function ${name}(`, `function ${name}(`];
  const start = markers
    .map((marker) => source.indexOf(marker))
    .find((index) => index >= 0);
  if (start < 0) {
    throw new Error(`missing function ${name}`);
  }

  let parenDepth = 0;
  let signatureEnded = false;
  let braceStart = -1;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        signatureEnded = true;
      }
    } else if (ch === '{' && signatureEnded) {
      braceStart = i;
      break;
    }
  }

  if (braceStart < 0) {
    throw new Error(`missing body for function ${name}`);
  }

  let depth = 0;
  let end = braceStart;
  for (; end < source.length; end += 1) {
    const ch = source[end];
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end += 1;
        break;
      }
    }
  }

  return source.slice(start, end);
}

function extractConstDeclaration(name) {
  const marker = `const ${name} =`;
  const start = source.indexOf(marker);
  if (start < 0) {
    throw new Error(`missing const ${name}`);
  }

  const end = source.indexOf(';\n', start);
  if (end < 0) {
    throw new Error(`missing terminator for const ${name}`);
  }

  return source.slice(start, end + 1);
}

function getVerificationPollPayloadBundle() {
  return [
    extractConstDeclaration('OPENAI_VERIFICATION_SENDER_FILTERS'),
    extractConstDeclaration('OPENAI_VERIFICATION_SUBJECT_FILTERS'),
    extractConstDeclaration('OPENAI_LOGIN_SUBJECT_FILTERS'),
    extractFunction('getVerificationPollPayload'),
  ].join('\n\n');
}

function buildApi(randomValue) {
  const bundle = getVerificationPollPayloadBundle();
  return new Function(`
const Math = Object.create(globalThis.Math);
Math.random = () => ${JSON.stringify(randomValue)};

function getHotmailVerificationRequestTimestamp() {
  return 123;
}

${bundle}

return { getVerificationPollPayload };
`)();
}

function buildHotmailPollApi(randomValue) {
  const bundle = [
    getVerificationPollPayloadBundle(),
    extractFunction('pollFreshVerificationCode'),
  ].join('\n\n');

  return new Function(`
const Math = Object.create(globalThis.Math);
Math.random = () => ${JSON.stringify(randomValue)};
const HOTMAIL_PROVIDER = 'hotmail-api';
const LUCKMAIL_PROVIDER = 'luckmail-api';
const CLOUDFLARE_TEMP_EMAIL_PROVIDER = 'cloudflare-temp-email';
let capturedPayload = null;

function getHotmailVerificationRequestTimestamp() {
  return 123;
}

function getHotmailVerificationPollConfig() {
  return {
    initialDelayMs: 5000,
    maxAttempts: 12,
    intervalMs: 5000,
    requestFreshCodeFirst: false,
    ignorePersistedLastCode: true,
  };
}

async function pollHotmailVerificationCode(step, state, payload) {
  capturedPayload = payload;
  return { ok: true, step, state, payload };
}

async function pollLuckmailVerificationCode() {
  throw new Error('luckmail path should not run in this test');
}

async function pollCloudflareTempEmailVerificationCode() {
  throw new Error('cloudflare path should not run in this test');
}

async function pollFreshVerificationCodeWithResendInterval() {
  throw new Error('resend path should not run in this test');
}

${bundle}

return {
  pollFreshVerificationCode,
  getCapturedPayload() {
    return capturedPayload;
  },
};
`)();
}

function buildStep7OptionsApi() {
  const bundle = extractFunction('getStep7VerificationOptions');
  return new Function(`
const HOTMAIL_PROVIDER = 'hotmail-api';
const LOGIN_VERIFICATION_EARLY_RESEND_INTERVAL_MS = 25000;

${bundle}

return { getStep7VerificationOptions };
`)();
}

test('all providers use randomized verification poll attempts between 5 and 9', () => {
  const low = buildApi(0).getVerificationPollPayload(4, { mailProvider: '2925', email: 'demo@2925.com' });
  const high = buildApi(0.999999).getVerificationPollPayload(7, { mailProvider: 'gmail', email: 'demo@gmail.com' });

  assert.equal(low.maxAttempts, 5);
  assert.equal(high.maxAttempts, 9);
});

test('explicit verification poll overrides still take priority', () => {
  const api = buildApi(0.4);
  const signupPayload = api.getVerificationPollPayload(4, { mailProvider: 'gmail', email: 'demo@gmail.com' }, { maxAttempts: 15 });
  const loginPayload = api.getVerificationPollPayload(7, { mailProvider: 'hotmail-api', email: 'demo@hotmail.com' }, { maxAttempts: 16 });

  assert.equal(signupPayload.maxAttempts, 15);
  assert.equal(loginPayload.maxAttempts, 16);
});

test('verification polling recognizes current temporary ChatGPT email templates', () => {
  const api = buildApi(0.4);
  const signupPayload = api.getVerificationPollPayload(4, { mailProvider: 'gmail', email: 'demo@gmail.com' });
  const loginPayload = api.getVerificationPollPayload(7, { mailProvider: 'gmail', email: 'demo@gmail.com' });

  assert.equal(signupPayload.senderFilters.includes('chatgpt'), true);
  assert.equal(signupPayload.senderFilters.includes('bounces'), true);
  assert.equal(signupPayload.subjectFilters.includes('temporary'), true);
  assert.equal(signupPayload.subjectFilters.includes('验证码'), true);
  assert.equal(signupPayload.subjectFilters.includes('認証コード'), true);
  assert.equal(signupPayload.subjectFilters.includes('kod pengesahan'), true);
  assert.equal(signupPayload.subjectFilters.includes('楠岃瘉'), false);
  assert.equal(loginPayload.subjectFilters.includes('login'), true);
  assert.equal(loginPayload.subjectFilters.includes('sign in'), true);
  assert.equal(loginPayload.subjectFilters.includes('登录'), true);
  assert.equal(loginPayload.subjectFilters.includes('log masuk'), true);
});

test('auto email fetch retries now wait up to eight attempts before pausing', () => {
  const config = new Function(`
${extractConstDeclaration('EMAIL_FETCH_MAX_ATTEMPTS')}
return { EMAIL_FETCH_MAX_ATTEMPTS };
`)();

  assert.equal(config.EMAIL_FETCH_MAX_ATTEMPTS, 8);
});

test('hotmail polling keeps its own interval but uses randomized attempt count from the shared config', async () => {
  const api = buildHotmailPollApi(0);
  await api.pollFreshVerificationCode(4, { mailProvider: 'hotmail-api', email: 'demo@hotmail.com' }, { provider: 'hotmail-api' }, {});
  const payload = api.getCapturedPayload();

  assert.equal(payload.maxAttempts, 5);
  assert.equal(payload.intervalMs, 5000);
});

test('step 7 proactively requests a fresh code and uses an earlier resend interval for non-hotmail providers', () => {
  const api = buildStep7OptionsApi();
  const options = api.getStep7VerificationOptions(
    { loginVerificationRequestedAt: 200000 },
    { provider: 'gmail' },
    260000
  );

  assert.equal(options.requestFreshCodeFirst, true);
  assert.equal(options.filterAfterTimestamp, 80000);
  assert.equal(options.resendIntervalMs, 25000);
  assert.equal(options.maxRounds, 2);
});

test('step 7 keeps hotmail on the provider-specific resend behavior', () => {
  const api = buildStep7OptionsApi();
  const options = api.getStep7VerificationOptions({}, { provider: 'hotmail-api' }, 260000);

  assert.equal(options.requestFreshCodeFirst, true);
  assert.equal(options.filterAfterTimestamp, undefined);
  assert.equal(options.resendIntervalMs, 0);
  assert.equal(options.maxRounds, undefined);
});
