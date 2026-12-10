import test from 'node:test';
import assert from 'node:assert/strict';
import { createArticleDraft } from '../publishing-studio.js';

const article = {
  title: 'Rivière et mémoire',
  body: '## Winter\n\n**A line** & a <small>note</small>.',
  date: '2026-12-08',
  language: 'fr',
  branch: 'poems',
  confirmPublicDraft: true
};
const root = 'https://github.com/Idreamofthought/Idreamofthought-writing';
const allowedBranches = ['poems'];
const catalogue = 'export const TREE_LEAVES = [\n];\n';

function fakeGithub({ existing = catalogue, failAt, draft = true } = {}) {
  const calls = [];
  const replies = new Map([
    ['GET /git/ref/heads/main', { object: { sha: 'parent' } }],
    ['GET /git/commits/parent', { tree: { sha: 'parent-tree' } }],
    ['GET /contents/tree-leaf-catalog.js?ref=parent', { content: Buffer.from(existing).toString('base64') }],
    ['POST /git/trees', { sha: 'article-tree' }],
    ['POST /git/commits', { sha: 'article-commit' }],
    ['POST /git/refs', {}],
    ['POST /pulls', { number: 42, draft }]
  ]);
  const fetchImpl = async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    assert.equal(options.redirect, 'error');
    const key = options.method + ' ' + url.pathname.replace('/repos/Idreamofthought/Idreamofthought-writing', '') + url.search;
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ key, body });
    assert.ok(replies.has(key), 'unexpected GitHub operation: ' + key);
    if (key === failAt) return Response.json({}, { status: 422 });
    return Response.json(replies.get(key));
  };
  return { calls, options: { token: 'synthetic-token', fetchImpl } };
}

test('creates an atomic article and catalogue commit on a new branch, then opens a draft PR', async () => {
  const { calls, options } = fakeGithub();
  const result = await createArticleDraft(article, allowedBranches, options);
  assert.equal(result.pullRequestUrl, root + '/pull/42');
  assert.equal(result.articlePath, '/tree/leaves/poems/riviere-et-memoire.html');
  assert.deepEqual(calls.map(call => call.key), [
    'GET /git/ref/heads/main', 'GET /git/commits/parent',
    'GET /contents/tree-leaf-catalog.js?ref=parent',
    'POST /git/trees', 'POST /git/commits', 'POST /git/refs', 'POST /pulls'
  ]);
  assert.equal(calls[3].body.base_tree, 'parent-tree');
  const [page, index] = calls[3].body.tree;
  assert.equal(page.path, 'public/writing/opinions/riviere-et-memoire.html');
  assert.match(page.content, /<h2>Winter<\/h2>/);
  assert.match(page.content, /<strong>A line<\/strong> &amp; a &lt;small&gt;note&lt;\/small&gt;/);
  assert.equal(index.path, 'tree-leaf-catalog.js');
  assert.match(index.content, /"slug":"riviere-et-memoire"/);
  assert.deepEqual(calls[4].body.parents, ['parent']);
  assert.deepEqual(calls[5].body, { ref: 'refs/heads/studio/draft-riviere-et-memoire', sha: 'article-commit' });
  assert.equal(calls[6].body.base, 'main');
  assert.equal(calls[6].body.head, 'studio/draft-riviere-et-memoire');
  assert.equal(calls[6].body.draft, true);
});

test('requires public disclosure confirmation and valid fields before contacting GitHub', async () => {
  const { calls, options } = fakeGithub();
  await assert.rejects(createArticleDraft({ ...article, confirmPublicDraft: undefined }, allowedBranches, options), /public GitHub/);
  await assert.rejects(createArticleDraft({ ...article, date: '2026-02-31' }, allowedBranches, options), /valid publication date/);
  await assert.rejects(createArticleDraft({ ...article, branch: 'unknown' }, allowedBranches, options), /Invalid article fields/);
  await assert.rejects(createArticleDraft(article, allowedBranches, { ...options, token: '' }), /token is not configured/);
  assert.equal(calls.length, 0);
});

test('an existing article is rejected without writing anything', async () => {
  const { calls, options } = fakeGithub({ existing: 'export const TREE_LEAVES = [{"slug":"riviere-et-memoire"}];' });
  await assert.rejects(createArticleDraft(article, allowedBranches, options), /already exists/);
  assert.ok(calls.every(call => call.key.startsWith('GET ')));
});

test('a failed branch creation does not try to open or overwrite anything further', async () => {
  const { calls, options } = fakeGithub({ failAt: 'POST /git/refs' });
  await assert.rejects(createArticleDraft(article, allowedBranches, options), {
    message: /branch could not be confirmed/,
    draftBranchUrl: root + '/tree/studio/draft-riviere-et-memoire'
  });
  assert.equal(calls.at(-1).key, 'POST /git/refs');
});

test('a failed or unconfirmed PR reports the branch without erasing it or claiming success', async () => {
  for (const settings of [{ failAt: 'POST /pulls' }, { draft: false }]) {
    const { calls, options } = fakeGithub(settings);
    await assert.rejects(createArticleDraft(article, allowedBranches, options), {
      message: /branch was saved/,
      draftBranchUrl: root + '/tree/studio/draft-riviere-et-memoire'
    });
    assert.equal(calls.at(-1).key, 'POST /pulls');
  }
});
