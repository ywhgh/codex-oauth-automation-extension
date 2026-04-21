const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'content', 'mail-2925.js'), 'utf8');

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
    extractFunction('extractLooseEmails'),
    extractFunction('extractEmails'),
    extractFunction('emailMatchesTarget'),
    extractFunction('escapeRegExp'),
    extractFunction('normalizeTargetEmailText'),
    extractFunction('buildLooseEmailPartPattern'),
    extractFunction('buildLooseTargetEmailPatterns'),
    extractFunction('getTargetEmailMatchState'),
  ].join('\n\n');

  return new Function(`${bundle}; return { extractEmails, getTargetEmailMatchState };`)();
}

test('2925 target email matching recognizes compact and encoded target email forms', () => {
  const { getTargetEmailMatchState } = loadApi();
  const targetEmail = 'orionvale19+dawnpearlclover@gmail.com';

  assert.equal(
    getTargetEmailMatchState('To: orionvale19+dawnpearlclover@gmail.com', targetEmail).matches,
    true
  );
  assert.equal(
    getTargetEmailMatchState('To: orionvale19+dawnpearlclover = gmail.com', targetEmail).matches,
    true
  );
  assert.equal(
    getTargetEmailMatchState('To: orionvale19 + dawnpearlclover @ gmail . com', targetEmail).matches,
    true
  );
});

test('2925 target email matching rejects explicit non-target emails', () => {
  const { getTargetEmailMatchState } = loadApi();
  const targetEmail = 'orionvale19+dawnpearlclover@gmail.com';
  const state = getTargetEmailMatchState('To: anotheruser@gmail.com', targetEmail);

  assert.equal(state.matches, false);
  assert.equal(state.hasExplicitEmail, true);
});

test('2925 target email matching treats spaced or encoded non-target emails as explicit recipients', () => {
  const { getTargetEmailMatchState } = loadApi();
  const targetEmail = 'orionvale19+dawnpearlclover@gmail.com';

  assert.deepEqual(
    getTargetEmailMatchState('To: anotheruser = gmail.com', targetEmail),
    { matches: false, hasExplicitEmail: true }
  );
  assert.deepEqual(
    getTargetEmailMatchState('To: anotheruser @ gmail . com', targetEmail),
    { matches: false, hasExplicitEmail: true }
  );
});

test('2925 email extraction normalizes loose email forms before comparison', () => {
  const { extractEmails } = loadApi();

  assert.deepEqual(
    extractEmails('To: orionvale19 + dawnpearlclover @ gmail . com and anotheruser = outlook.com'),
    [
      'orionvale19+dawnpearlclover@gmail.com',
      'anotheruser@outlook.com',
    ]
  );
});
