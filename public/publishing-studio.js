const $ = id => document.getElementById(id);
const fields = ['title', 'date', 'language', 'branch', 'body'];
const read = () => Object.fromEntries(fields.map(key => [key, $(key).value]));
const draftKey = 'idot-studio-draft';
let articles = [];

function status(message, link, label) {
  $('status').textContent = message;
  const root = 'https://github.com/Idreamofthought/Idreamofthought-writing/';
  const permitted = typeof link === 'string' && link.startsWith(root) &&
    /^(pull\/\d+|tree\/studio\/draft-[a-z0-9-]+)$/.test(link.slice(root.length));
  if (permitted) {
    const anchor = document.createElement('a');
    anchor.href = link;
    anchor.textContent = label;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    $('status').append(' ', anchor);
  }
}

async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Accept: 'application/json', ...options.headers } });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(Error(result?.error || 'Request failed (' + response.status + ').'), {
      draftBranchUrl: result?.draftBranchUrl
    });
  }
  return result;
}

$('date').value = new Date().toISOString().slice(0, 10);
$('save').onclick = () => {
  try {
    localStorage.setItem(draftKey, JSON.stringify(read()));
    status('Draft saved on this device.');
  } catch {
    status('Could not save on this device. Use Export draft to keep a copy.');
  }
};
$('show').onclick = () => {
  const draft = read();
  $('preview').textContent = draft.title + '\n\n' + draft.body;
};
$('export').onclick = () => {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(new Blob([JSON.stringify(read(), null, 2)], { type: 'application/json' }));
  anchor.download = 'article-draft.json';
  anchor.click();
  URL.revokeObjectURL(anchor.href);
};
$('publish').onclick = async () => {
  if (!window.confirm('Send this article to public GitHub as a draft pull request? Anyone can read it there. It will not go live on the website until merged and deployed.')) return;
  $('publish').disabled = true;
  status('Creating a GitHub draft for review…');
  try {
    const csrf = document.cookie.split('; ').find(value => value.startsWith('csrf='))?.slice(5);
    const result = await api('/api/publishing-studio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf || '' },
      body: JSON.stringify({ ...read(), confirmPublicDraft: true })
    });
    status('Draft created on GitHub. The website is unchanged.', result.pullRequestUrl, 'Open the draft pull request');
  } catch (error) {
    status(error.message, error.draftBranchUrl, 'Check the draft branch on GitHub');
  } finally {
    $('publish').disabled = false;
  }
};
$('existing').onchange = () => {
  const article = articles.find(item => item.slug === $('existing').value);
  if (article) {
    window.open(article.url, '_blank', 'noopener');
    $('existing').value = '';
  }
};
api('/api/publishing-studio').then(result => {
  articles = result.articles;
  for (const branch of result.branches) $('branch').add(new Option(branch, branch));
  for (const article of articles) $('existing').add(new Option(article.title, article.slug));
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey) || '{}');
    for (const key of fields) if (draft?.[key] != null) $(key).value = draft[key];
  } catch { /* a bad local draft must not disable the studio */ }
  $('publish').disabled = false;
  status('Ready.');
}).catch(error => status(error.message));
