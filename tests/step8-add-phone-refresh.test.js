const assert = require('assert');
const fs = require('fs');

const source = fs.readFileSync('background.js', 'utf8');

function extractFunction(name) {
  const markers = [`async function ${name}(`, `function ${name}(`];
  const start = markers
    .map(marker => source.indexOf(marker))
    .find(index => index >= 0);
  if (start < 0) {
    throw new Error(`missing function ${name}`);
  }

  let parenDepth = 0;
  let signatureEnded = false;
  let braceStart = -1;
  for (let i = start; i < source.length; i++) {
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
  for (; end < source.length; end++) {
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

const bundle = [
  extractFunction('parseUrlSafely'),
  extractFunction('isSignupPageHost'),
  extractFunction('isStep8AddPhoneUrl'),
  extractFunction('isStep8AddPhonePageState'),
  extractFunction('createStep8AddPhonePageError'),
  extractFunction('isStep8AddPhonePageError'),
].join('\n');

const api = new Function(`${bundle}; return {
  isStep8AddPhoneUrl,
  isStep8AddPhonePageState,
  createStep8AddPhonePageError,
  isStep8AddPhonePageError,
};`)();

assert.strictEqual(
  api.isStep8AddPhoneUrl('https://auth.openai.com/add-phone'),
  true,
  'auth.openai.com/add-phone should trigger Step 8 OAuth refresh'
);

assert.strictEqual(
  api.isStep8AddPhoneUrl('https://auth.openai.com/add-phone?state=abc'),
  true,
  'add-phone with query should trigger Step 8 OAuth refresh'
);

assert.strictEqual(
  api.isStep8AddPhoneUrl('https://chatgpt.com/add-phone'),
  false,
  'non-auth OpenAI frontend paths should not be treated as the Step 8 auth page'
);

assert.strictEqual(
  api.isStep8AddPhonePageState({ url: 'https://accounts.openai.com/add-phone' }),
  true,
  'page state URL fallback should detect add-phone'
);

assert.strictEqual(
  api.isStep8AddPhonePageState({ addPhonePage: true }),
  true,
  'content-script addPhonePage flag should detect add-phone'
);

const error = api.createStep8AddPhonePageError('add phone', { addPhonePage: true });
assert.strictEqual(api.isStep8AddPhonePageError(error), true, 'custom add-phone errors should be recoverable');
assert.strictEqual(api.isStep8AddPhonePageError(new Error('add phone')), false, 'plain errors should not be recoverable');

console.log('step8 add-phone refresh tests passed');
