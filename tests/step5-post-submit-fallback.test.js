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

function loadApi() {
  const bundle = [
    extractFunction('getErrorMessage'),
    extractFunction('isStep5PostSubmitIndeterminateError'),
  ].join('\n\n');

  return new Function(`${bundle}; return { isStep5PostSubmitIndeterminateError };`)();
}

test('step 5 post-submit fallback treats onboarding false negatives as recoverable', () => {
  const { isStep5PostSubmitIndeterminateError } = loadApi();

  assert.equal(
    isStep5PostSubmitIndeterminateError('步骤 5：提交后未进入下一阶段，请检查生日是否真正被页面接受。'),
    true
  );
  assert.equal(
    isStep5PostSubmitIndeterminateError('步骤 5：已进入 ChatGPT 使用场景页，但未能自动点击“跳过”或“下一步”。'),
    true
  );
  assert.equal(
    isStep5PostSubmitIndeterminateError('步骤 5：未找到生日或年龄输入项。'),
    false
  );
});
