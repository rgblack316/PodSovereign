// PodSovereign dashboard. Plain ES modules, no build step.
// All data is inserted as text (never innerHTML), so feed content can't inject markup.

const $app = document.getElementById('app');
const $toast = document.getElementById('toast');

const state = { setup: null, me: null, podcasts: [], services: null };
let cleanup = []; // timers etc. cleared on every navigation

// ───────────── helpers ─────────────

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, allowed by the CSP (inline style attributes are not)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(method, path, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body ?? {});
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // A web page instead of data: usually a proxy in front of the server (such as Cloudflare) answering for it.
    throw new ApiError(res.status, res.ok
      ? 'The server sent back a web page instead of data. Reload the page and try again.'
      : `The server couldn’t be reached properly (error ${res.status}${res.status >= 520 && res.status <= 530 ? ' from Cloudflare' : ''}). Check that PodSovereign is running, then try again.`);
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $toast.classList.remove('show'), 2400);
}

async function copy(text, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(what);
  } catch {
    window.prompt('Copy this:', text);
  }
}

const go = (hash) => {
  if (location.hash === hash) render();
  else location.hash = hash;
};

const fmtDate = (v, withTime = false) => {
  if (!v) return '—';
  const d = new Date(v);
  return d.toLocaleString(undefined, withTime
    ? { dateStyle: 'medium', timeStyle: 'short' }
    : { dateStyle: 'medium' });
};

const fmtBytes = (n) => {
  if (!n) return '0 MB';
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i > 1 ? 1 : 0)} ${units[i]}`;
};

const fmtDuration = (s) => {
  if (!s && s !== 0) return '—';
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
};

/** ISO string with the browser's own UTC offset, e.g. 2026-11-03T20:00:00-05:00 */
function localIso(value) {
  if (!value) return null;
  const d = new Date(value);
  const off = -d.getTimezoneOffset();
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00` +
    `${off >= 0 ? '+' : '-'}${pad(off / 60)}:${pad(off % 60)}`;
}

/** ISO → value for <input type=datetime-local> */
function toInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function artImg(url, title, size = '') {
  const initials = (title || '?').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const placeholder = () => h('div', { class: `art placeholder ${size}`, 'aria-hidden': 'true' }, initials);
  if (!url) return placeholder();
  // Fall back to initials if the image can't load (e.g. art still on an old http:// host).
  const img = h('img', { class: `art ${size}`, src: url, alt: '', loading: 'lazy', onerror: () => img.replaceWith(placeholder()) });
  return img;
}

function formError() {
  return h('p', { class: 'error', role: 'alert', hidden: true });
}
function showError(el, err) {
  el.textContent = err instanceof Error ? err.message : String(err);
  el.hidden = false;
}

/** Disable a form's buttons while a request runs. */
async function busy(form, fn) {
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach((b) => (b.disabled = true));
  try {
    return await fn();
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

function field(labelText, input, hint) {
  const id = input.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, labelText), input, hint ? h('p', { class: 'hint' }, hint) : null);
}

// ───────────── branding ─────────────

const PRODUCT = 'PodSovereign';
const TAGLINE = 'Your podcast. Your platform. Your rules.';
const siteName = () => state.setup?.siteName || PRODUCT;
/** "PodSovereign · Your podcast. Your platform. Your rules." (says "Powered by" when the site has its own name). */
const SOURCE_URL = 'https://github.com/rgblack316/podsovereign';
const productLine = (cls = 'product') => h('p', { class: cls },
  h('b', null, siteName() === PRODUCT ? PRODUCT : `Powered by ${PRODUCT}`), h('span', null, TAGLINE),
  h('a', { class: 'source-link', href: SOURCE_URL, target: '_blank', rel: 'noopener' }, 'Source code (AGPL)'));
const brandMark = () => h('img', { class: 'logo', src: `/site/logo?v=${state.setup?.siteVersion ?? 0}`, alt: '' });

function applyBranding() {
  let link = document.querySelector('link[rel=icon]');
  if (!link) document.head.append((link = h('link', { rel: 'icon' })));
  link.href = `/site/favicon?v=${state.setup?.siteVersion ?? 0}`;
}

// ───────────── signal lights ─────────────

/** The lights shown on a show's channel strip, from the podcast detail. */
function showLights(p) {
  const lights = [];
  lights.push(p.status === 'active'
    ? { cls: 'on', text: 'Feed live' }
    : { cls: 'warn', text: 'Importing' });

  const m = p.media ?? { done: 0, failed: 0, pending: 0 };
  if (p.status === 'importing') lights.push({ cls: 'warn', text: `Copying media (${m.done} done)` });
  else if (m.failed) lights.push({ cls: 'warn', text: `${m.failed} file${m.failed === 1 ? '' : 's'} not copied` });
  else if (m.done) lights.push({ cls: 'on', text: `Storage Used (${fmtBytes(m.bytes)})` });
  else lights.push({ cls: '', text: 'No media' });

  const redirectLight = redirectWarning(p);
  if (redirectLight) lights.push(redirectLight);
  else if (p.sourceFeedUrl && !(p.redirect?.status === 'ok' && p.setup?.overviewHidden)) {
    // During the move. Once it's confirmed and Overview has hidden, the light goes; it comes back only if the redirect breaks.
    const r = p.redirect?.status;
    lights.push(
      r === 'ok' ? { cls: 'on', text: 'Old feed redirects here' }
        : r === 'temporary' ? { cls: 'warn', text: 'Redirect is temporary' }
          : r === 'elsewhere' || r === 'unreachable' ? { cls: 'bad', text: r === 'elsewhere' ? 'Redirect goes elsewhere' : 'Old feed unreachable' }
            : r === 'none' ? { cls: '', text: 'No redirect yet' }
              : { cls: '', text: 'Redirect not checked' },
    );
  }

  lights.push(p.podping.enabled ? { cls: 'on', text: 'Podping on' } : { cls: '', text: 'Podping off' });

  if (p.live.now) lights.push({ cls: 'live', text: 'On air' });
  else if (p.live.upcoming) lights.push({ cls: 'warn', text: `${p.live.upcoming} live show${p.live.upcoming === 1 ? '' : 's'} scheduled` });
  return lights;
}

/** A redirect that was confirmed and has since stopped working (found by the weekly check). */
function redirectWarning(p) {
  const r = p.redirect?.status;
  if (!p.sourceFeedUrl || !p.redirect?.confirmedAt || !r || r === 'ok') return null;
  return r === 'temporary' ? { cls: 'warn', text: 'Old feed redirect is now temporary' }
    : r === 'elsewhere' ? { cls: 'bad', text: 'Old feed now redirects elsewhere' }
      : r === 'unreachable' ? { cls: 'warn', text: 'Old feed can’t be reached' }
        : { cls: 'bad', text: 'Old feed no longer redirects here' };
}

/** Tiny dots for the sidebar, from the list endpoint. */
function miniLights(p) {
  const dots = [
    p.status === 'active' ? 'on' : 'warn',
    p.mediaFailed ? 'warn' : 'on',
  ];
  // A working redirect needs no dot; one that's missing or broken does.
  if (p.imported && p.redirectStatus !== 'ok') dots.push(p.redirectStatus === 'temporary' ? 'warn' : ['elsewhere', 'unreachable'].includes(p.redirectStatus) || (p.redirectConfirmed && p.redirectStatus === 'none') ? 'bad' : '');
  dots.push(p.podpingEnabled ? 'on' : '');
  if (p.liveNow) dots.push('live');
  const summary = [
    p.status === 'active' ? 'feed live' : 'importing',
    p.mediaFailed ? `${p.mediaFailed} files not copied` : null,
    p.imported && p.redirectStatus !== 'ok' ? (p.redirectConfirmed ? 'old feed redirect stopped working' : 'no redirect confirmed') : null,
    p.podpingEnabled ? 'Podping on' : 'Podping off',
    p.liveNow ? 'on air' : null,
  ].filter(Boolean).join(', ');
  return [h('span', { class: 'mini', 'aria-hidden': 'true', title: summary }, dots.map((c) => h('span', { class: c }))), h('span', { class: 'sr-only' }, summary)];
}

// ───────────── boot & routing ─────────────

async function refreshPodcasts() {
  state.podcasts = (await api('GET', '/api/podcasts')).podcasts;
}

async function boot() {
  state.setup = await api('GET', '/api/setup');
  applyBranding();
  try {
    state.me = (await api('GET', '/api/me')).user;
    await refreshPodcasts();
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) throw e;
    state.me = null;
  }
  window.addEventListener('hashchange', render);
  render();
}

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return parts;
}

let lastHash = null;
async function render() {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  const navigated = location.hash !== lastHash;
  lastHash = location.hash;
  if (!state.me) return renderAuth();

  const [section, a, b, c] = route();
  let view;
  try {
    if (section === 'import' && a) view = await viewImportJob(a);
    else if (section === 'import') view = await viewImport();
    else if (section === 'new') view = await viewNewShow();
    else if (section === 'show' && a) view = await viewShow(a, b, c);
    else if (section === 'account') view = await viewAccount();
    else if (section === 'people' && state.me.isAdmin) view = await viewPeople();
    else if (section === 'site' && state.me.isAdmin) view = await viewSite();
    else view = await viewHome();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      state.me = null;
      return renderAuth();
    }
    view = h('div', { class: 'page' },
      h('div', { class: 'empty' }, h('h2', null, e instanceof ApiError && e.status === 404 ? 'Not found' : 'Something went wrong'),
        h('p', { class: 'muted' }, e.message), h('a', { href: '#/' }, 'Back to your shows')));
  }
  $app.replaceChildren(frame(view));
  if (navigated) window.scrollTo(0, 0);
  const h1 = $app.querySelector('main h1');
  document.title = h1 ? `${h1.textContent} · ${siteName()}` : siteName();
}

// ───────────── sign in ─────────────

function renderAuth(mode) {
  document.title = `Sign in · ${siteName()}`;
  const first = state.setup.needsFirstAccount;
  mode = first ? 'first' : mode ?? 'signin';
  const err = formError();
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true });
  const password = h('input', { type: 'password', name: 'password', autocomplete: mode === 'signin' ? 'current-password' : 'new-password', required: true, minlength: mode === 'signin' ? null : 10 });
  const name = h('input', { type: 'text', name: 'name', autocomplete: 'name' });

  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      busy(form, async () => {
        try {
          const path = mode === 'signin' ? '/api/auth/login' : '/api/auth/register';
          const body = { email: email.value, password: password.value, displayName: name.value || undefined };
          state.me = (await api('POST', path, body)).user;
          state.setup.needsFirstAccount = false;
          await refreshPodcasts();
          go('#/');
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  mode !== 'signin' ? field('Your name', name) : null,
  field('Email', email),
  field('Password', password, mode === 'signin' ? null : 'At least 10 characters.'),
  err,
  h('button', { class: 'primary', type: 'submit' }, mode === 'signin' ? 'Sign in' : 'Create account'));

  const heading = mode === 'first' ? 'Set up PodSovereign' : mode === 'register' ? 'Create an account' : 'Sign in';
  const lead = mode === 'first'
    ? 'Create the first account. It becomes the administrator: you can then name the site, add your logo and set its web address under Site settings.'
    : mode === 'register' ? 'Host your podcast feed and media on this server.' : 'Manage your shows, stats prefixes and live broadcasts.';

  $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-box' },
    h('div', { class: 'brand' }, brandMark(), siteName()),
    siteName() === PRODUCT ? h('p', { class: 'tagline' }, TAGLINE) : null,
    h('h1', null, heading),
    h('p', { class: 'muted' }, lead),
    form,
    !first && state.setup.registrationOpen ? h('p', { class: 'hint', style: 'margin-top:16px' },
      mode === 'signin' ? 'New here? ' : 'Have an account? ',
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); renderAuth(mode === 'signin' ? 'register' : 'signin'); } },
        mode === 'signin' ? 'Create an account' : 'Sign in')) : null,
    siteName() !== PRODUCT ? productLine('product auth-product') : null,
  )));
  (mode === 'signin' ? email : name).focus();
}

// ───────────── frame ─────────────

function frame(view) {
  const [section, a] = route();
  const current = section === 'show' ? a : null;
  const rail = h('aside', { class: 'rail' },
    h('a', { class: 'brand', href: '#/' }, brandMark(), siteName()),
    h('nav', { 'aria-label': 'Shows' },
      h('h2', null, 'Shows'),
      state.podcasts.length
        ? h('ul', { class: 'channels' }, state.podcasts.map((p) => h('li', null,
          h('a', { href: `#/show/${p.id}`, 'aria-current': p.id === current ? 'page' : null },
            artImg(p.imageUrl, p.title),
            h('span', { class: 'name' }, p.title),
            miniLights(p)))))
        : h('p', { class: 'hint', style: 'margin:0 8px' }, 'No shows yet.')),
    h('div', { class: 'rail-actions' },
      h('a', { class: 'btn primary import', href: '#/import', 'aria-current': section === 'import' ? 'page' : null }, 'Import a show'),
      h('a', { class: 'btn import', href: '#/new', 'aria-current': section === 'new' ? 'page' : null }, 'Start a new show')),
    h('div', { class: 'rail-foot' },
      h('div', { class: 'who' }, state.me.displayName || state.me.email),
      h('a', { href: '#/account' }, 'Account'),
      state.me.isAdmin ? h('a', { href: '#/people' }, 'People') : null,
      state.me.isAdmin ? h('a', { href: '#/site' }, 'Site settings') : null,
      h('button', {
        type: 'button',
        onclick: async () => {
          await api('POST', '/api/auth/logout');
          state.me = null;
          state.podcasts = [];
          location.hash = '';
          renderAuth();
        },
      }, 'Sign out'),
      productLine()));
  return h('div', { class: 'frame' }, rail, h('main', { id: 'main' }, view));
}

// ───────────── home ─────────────

async function viewHome() {
  if (!state.podcasts.length) {
    return h('div', { class: 'page' }, h('div', { class: 'empty' },
      h('h1', { style: 'font-size:var(--t-xl);margin-bottom:12px' }, 'Add your first show'),
      h('p', { class: 'muted' }, 'Moving from another host? Paste your current feed address and every episode, image, transcript and chapter file is copied here. Starting fresh? Create the show and publish your first episode.'),
      h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: '#/import' }, 'Import a show'),
        h('a', { class: 'btn', href: '#/new' }, 'Start a new show'))));
  }
  if (state.podcasts.length === 1) {
    location.replace(`#/show/${state.podcasts[0].id}`);
    return h('div');
  }
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', null, 'Your shows')),
    h('div', { class: 'panel', style: 'padding:0' }, h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Show'), h('th', { class: 'num' }, 'Episodes'), h('th', null, 'Feed address'))),
      h('tbody', null, state.podcasts.map((p) => h('tr', null,
        h('td', null, h('a', { href: `#/show/${p.id}`, class: 'ep-title' }, p.title), p.role !== 'owner' ? h('span', { class: 'hint' }, ` (${p.role})`) : null),
        h('td', { class: 'num' }, p.episodeCount),
        h('td', null, h('span', { class: 'hint' }, p.feedUrl)))))))));
}

// ───────────── import ─────────────

async function viewImport() {
  const err = formError();
  const url = h('input', { type: 'url', name: 'url', required: true, placeholder: 'https://feeds.example.com/my-show.xml' });
  const slug = h('input', { type: 'text', name: 'slug', pattern: '[a-z0-9](?:[a-z0-9\\-]{0,58}[a-z0-9])?', placeholder: 'my-show' });
  const previewText = h('span');
  const updatePreview = () => {
    previewText.textContent = `${state.setup.publicBaseUrl}/${slug.value || '<from the show title>'}/feed.xml`;
  };
  slug.addEventListener('input', () => {
    slug.value = slug.value.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    updatePreview();
  });
  updatePreview();

  const form = h('form', {
    class: 'panel',
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      busy(form, async () => {
        try {
          const { job } = await api('POST', '/api/imports', { url: url.value, slug: slug.value || undefined });
          go(`#/import/${job.id}`);
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('h2', null, 'Import a show'),
  h('p', { class: 'muted' }, 'Paste the feed address from your current host. Nothing changes there: your old feed keeps working until you set up a redirect.'),
  field('Current feed address', url),
  field('New feed address (optional)', slug, 'Lowercase letters, numbers and dashes. Leave blank to use the show’s title.'),
  h('p', { class: 'preview' }, h('b', null, 'Your new feed'), previewText),
  err,
  h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Start import')));

  const { jobs } = await api('GET', '/api/imports');
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', null, 'Import a show')),
    form,
    jobs.length ? h('div', { class: 'panel' }, h('h2', null, 'Recent imports'),
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Feed'), h('th', null, 'Status'), h('th', null, 'Started'))),
        h('tbody', null, jobs.map((j) => h('tr', null,
          h('td', null, h('a', { href: `#/import/${j.id}` }, j.sourceUrl)),
          h('td', null, h('span', { class: `pill ${j.status === 'failed' ? 'ended' : j.status === 'done' ? '' : 'pending'}` }, jobStatusText(j.status))),
          h('td', { class: 'nowrap' }, fmtDate(j.createdAt, true)))))))) : null);
}

const jobStatusText = (s) => ({ queued: 'Waiting', running: 'Importing', verifying: 'Needs verification', done: 'Finished', failed: 'Failed' })[s] ?? s;

async function viewImportJob(jobId) {
  const page = h('div', { class: 'page' });
  const draw = async () => {
    const { job } = await api('GET', `/api/imports/${jobId}`);
    if (job.status === 'verifying') {
      page.replaceChildren(verificationView(job));
      return job;
    }
    const p = job.progress ?? {};
    const stages = [
      ['fetching', 'Read the feed'],
      ['saving', `Save ${p.episodes ?? ''} episodes`.replace('  ', ' ')],
      ['media', p.mediaTotal ? `Copy files (${p.mediaDone ?? 0} of ${p.mediaTotal}${p.mediaBytes ? `, ${fmtBytes(p.mediaBytes)}` : ''})` : 'Copy files'],
      ['finishing', 'Point the feed at the copies'],
    ];
    const order = ['fetching', 'saving', 'media', 'finishing', 'done'];
    const at = job.status === 'done' ? 4 : order.indexOf(p.stage ?? 'fetching');
    const pct = job.status === 'done' ? 100 : p.mediaTotal ? Math.round(30 + 65 * ((p.mediaDone ?? 0) / p.mediaTotal)) : [5, 15, 30, 95][Math.max(0, at)] ?? 5;

    const failedHere = job.status === 'failed';
    page.replaceChildren(
      h('div', { class: 'page-head' }, h('h1', null, job.status === 'done' ? 'Import finished' : failedHere ? 'Import stopped' : 'Importing…'),
        h('p', { class: 'muted', style: 'overflow-wrap:anywhere' }, job.sourceUrl)),
      h('div', { class: 'panel' },
        failedHere
          ? h('div', null, h('p', { class: 'error', role: 'alert' }, job.error), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/import' }, 'Try another feed')))
          : h('div', null,
            h('div', { class: 'meter', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': 'Import progress' }, h('span', { style: `width:${pct}%` })),
            h('ul', { class: 'stages' }, stages.map(([key, text], i) =>
              h('li', null, h('span', { class: `light ${i < at ? 'on' : i === at && job.status !== 'done' ? 'warn' : ''}` }, text)))),
            job.status === 'done' && job.podcastId
              ? h('div', { class: 'actions' }, h('a', { class: 'btn primary', href: `#/show/${job.podcastId}` }, 'Open the show'))
              : h('p', { class: 'hint', style: 'margin-top:16px' }, 'You can leave this page; the import keeps going.')),
        job.warnings?.length
          ? h('details', { style: 'margin-top:20px', open: job.status === 'done' && job.warnings.length < 6 },
            h('summary', null, `${job.warnings.length} note${job.warnings.length === 1 ? '' : 's'} from the import`),
            h('ul', { class: 'warnings' }, job.warnings.map((w) => h('li', null, w))))
          : null));
    return job;
  };

  const job = await draw();
  if (job.status === 'queued' || job.status === 'running') {
    const t = setInterval(async () => {
      try {
        const j = await draw();
        if (j.status === 'done' || j.status === 'failed' || j.status === 'verifying') {
          clearInterval(t);
          await refreshPodcasts();
          if (j.status !== 'failed') render();
        }
      } catch { /* keep polling */ }
    }, 1500);
    cleanup.push(() => clearInterval(t));
  }
  return page;
}

/** Step 2 of an import: prove you own the show (feed tag or emailed code). */
function verificationView(job) {
  const v = job.verification;
  const pv = job.preview ?? {};
  const reload = () => render();

  // Option A: tag in the feed
  const feedMsg = h('p', { class: 'hint', role: 'status' });
  const checkBtn = h('button', {
    type: 'button',
    class: 'primary',
    onclick: async () => {
      checkBtn.disabled = true;
      checkBtn.textContent = 'Checking…';
      feedMsg.className = 'hint';
      feedMsg.textContent = '';
      try {
        const r = await api('POST', `/api/imports/${job.id}/check-feed`);
        if (r.verified) {
          toast('Ownership confirmed. Importing now.');
          return reload();
        }
        feedMsg.className = 'error';
        feedMsg.textContent = r.message;
      } catch (e) {
        feedMsg.className = 'error';
        feedMsg.textContent = e.message;
      }
      checkBtn.disabled = false;
      checkBtn.textContent = 'Check my feed now';
    },
  }, 'Check my feed now');

  const feedOption = h('section', { class: 'panel verify-option' },
    h('h2', null, 'Add a tag to your feed'),
    h('p', { class: 'muted' }, 'At your current host, add this to the show’s feed. Look for “custom RSS tags” or “channel tags” in the show settings.'),
    h('div', { class: 'codebox' }, h('code', null, v.tag),
      h('button', { type: 'button', onclick: () => copy(v.tag, 'Tag copied') }, 'Copy tag')),
    h('p', { class: 'hint' }, 'Host doesn’t allow custom tags? Paste just the code into the show’s description instead: ',
      h('code', { class: 'inline' }, v.token), ' ',
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); copy(v.token, 'Code copied'); } }, 'Copy code')),
    h('div', { class: 'actions' }, checkBtn),
    feedMsg,
    h('p', { class: 'hint' }, 'You can remove the tag or code once the import has finished.'));

  // Option B: emailed code
  const mailMsg = h('p', { class: 'hint', role: 'status' });
  const codeInput = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 9, placeholder: '123456', 'aria-label': 'Code from the email' });
  const codeForm = h('form', {
    class: 'row',
    hidden: !v.codeSent,
    onsubmit: (ev) => {
      ev.preventDefault();
      busy(codeForm, async () => {
        try {
          await api('POST', `/api/imports/${job.id}/verify-code`, { code: codeInput.value });
          toast('Ownership confirmed. Importing now.');
          reload();
        } catch (e) {
          mailMsg.className = 'error';
          mailMsg.textContent = e.message;
        }
      });
    },
  }, h('div', { style: 'flex:0 1 180px' }, codeInput), h('button', { class: 'primary', type: 'submit' }, 'Confirm code'));
  const sendBtn = h('button', {
    type: 'button',
    onclick: async () => {
      sendBtn.disabled = true;
      mailMsg.className = 'hint';
      mailMsg.textContent = 'Sending…';
      try {
        const r = await api('POST', `/api/imports/${job.id}/send-code`);
        mailMsg.textContent = `Code sent to ${r.sentTo}. It works for 30 minutes.`;
        codeForm.hidden = false;
        sendBtn.textContent = 'Send a new code';
        codeInput.focus();
      } catch (e) {
        mailMsg.className = 'error';
        mailMsg.textContent = e.message;
      }
      sendBtn.disabled = false;
    },
  }, v.codeSent ? 'Send a new code' : 'Email me a code');

  const emailOption = h('section', { class: 'panel verify-option' },
    h('h2', null, 'Get a code by email'),
    v.canEmail
      ? [
          h('p', { class: 'muted' }, `We’ll email a code to the owner address listed in the feed: ${pv.ownerEmail}.`),
          h('div', { class: 'actions' }, sendBtn),
          mailMsg,
          codeForm,
        ]
      : h('p', { class: 'muted' }, v.emailReason === 'no_owner_email'
        ? 'The feed doesn’t list an owner email (<itunes:owner>), so use the feed tag instead.'
        : 'Email isn’t set up on this site yet, so use the feed tag instead.'));

  return h('div', null,
    h('div', { class: 'page-head' }, h('h1', null, 'Confirm you own this show'),
      h('p', { class: 'muted' }, 'Nothing has been copied yet. Prove the show is yours in one of these two ways, and the import continues by itself.')),
    h('div', { class: 'verify-preview' },
      artImg(pv.imageUrl, pv.title),
      h('div', null,
        h('h2', null, pv.title),
        h('p', { class: 'muted' }, [pv.author, `${pv.episodes} episode${pv.episodes === 1 ? '' : 's'}`].filter(Boolean).join(', ')),
        h('p', { class: 'hint', style: 'overflow-wrap:anywhere' }, job.sourceUrl))),
    h('div', { class: 'verify-options' }, feedOption, emailOption),
    h('div', { class: 'actions' },
      state.me.isAdmin ? h('button', {
        type: 'button',
        onclick: async () => {
          if (!confirm(`Skip verification for “${pv.title}”?\n\nOnly do this for shows you manage or have permission to move.`)) return;
          await api('POST', `/api/imports/${job.id}/skip-verification`);
          toast('Verification skipped. Importing now.');
          reload();
        },
      }, 'Skip: I manage this show') : null,
      h('button', {
        type: 'button',
        class: 'quiet',
        onclick: async () => {
          if (!confirm('Cancel this import?')) return;
          await api('POST', `/api/imports/${job.id}/cancel`);
          toast('Import cancelled');
          go('#/import');
        },
      }, 'Cancel import')),
    h('p', { class: 'hint' }, `This request stays open for ${v.expiresInDays} days. You can leave and come back from Import a show.`));
}

// ───────────── show page ─────────────

const TABS = [
  ['overview', 'Overview'],
  ['details', 'Show details'],
  ['episodes', 'Episodes'],
  ['settings', 'Settings'],
  ['op3', 'OP3 Stats'],
];
/** Old tab addresses → where that content lives now. */
const MOVED_TABS = { podping: ['settings', 'podping'], prefixes: ['settings', 'prefixes'], team: ['settings', 'team'], live: ['episodes', 'live'] };

async function viewShow(id, tab, sub) {
  const { podcast: p } = await api('GET', `/api/podcasts/${id}`);
  const canEdit = p.role !== 'viewer';
  const body = h('div');
  const reload = () => render();
  const showOverview = !p.setup?.overviewHidden;
  let jumpTo = null;
  if (MOVED_TABS[tab]) [tab, jumpTo] = MOVED_TABS[tab];
  if (!tab) tab = showOverview ? 'overview' : 'episodes';

  if (tab === 'op3' && !p.op3) tab = 'settings';
  const views = { overview: tabOverview, episodes: tabEpisodes, details: tabDetails, settings: tabSettings, op3: tabOp3 };
  if (tab === 'episodes' && sub) body.append(await viewEpisode(p, canEdit, sub));
  else body.append(await (Object.hasOwn(views, tab) ? views[tab] : tabOverview)(p, canEdit, reload));
  if (jumpTo) {
    requestAnimationFrame(() => {
      const el = document.getElementById(`section-${jumpTo}`);
      const panel = el?.closest('.tabpanel');
      if (panel?.hidden) document.getElementById(panel.getAttribute('aria-labelledby'))?.click();
      el?.scrollIntoView({ block: 'start' });
    });
  }

  return h('div', { class: 'page' },
    h('header', { class: 'strip' },
      artImg(p.imageUrl, p.title),
      h('div', null,
        h('h1', null, p.title),
        p.author ? h('p', { class: 'by' }, p.author) : h('div', { style: 'height:12px' }),
        h('div', { class: 'feedline' },
          h('code', null, p.feedUrl),
          h('button', { type: 'button', onclick: () => copy(p.feedUrl, 'Feed address copied') }, 'Copy feed address')))),
    h('div', { class: 'lights', role: 'list', 'aria-label': 'Show status' },
      showLights(p).map((l) => h('span', { class: `light ${l.cls}`, role: 'listitem' }, l.text))),
    h('nav', { class: 'tabs', 'aria-label': 'Show sections' },
      TABS.filter(([k]) => (k !== 'overview' || showOverview || tab === 'overview') && (k !== 'op3' || p.op3)).map(([k, label]) =>
        h('a', { href: `#/show/${id}/${k}`, 'aria-current': k === tab ? 'page' : null }, label))),
    body);
}

// ───────────── OP3 stats ─────────────

const fmtNum = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString());

/** OP3 counts per episode GUID, or null when OP3 isn't available for this show (never throws). */
async function op3EpisodeCounts(p) {
  if (!p.op3) return null;
  try {
    const s = await api('GET', `/api/podcasts/${p.id}/op3`);
    return new Map(s.episodes.map((e) => [e.itemGuid, e]));
  } catch {
    return null;
  }
}

const countryName = (() => {
  let names = null;
  try { names = new Intl.DisplayNames(undefined, { type: 'region' }); } catch { /* older browser */ }
  return (code) => {
    if (!code) return 'Unknown';
    try { return names?.of(code) ?? code; } catch { return code; }
  };
})();

/** Line chart of daily downloads with a hover readout (one series, so no legend). */
function dailyChart(days) {
  const W = 760, H = 220, padL = 44, padR = 12, padT = 12, padB = 28;
  const max = Math.max(4, ...days.map((d) => d.downloads));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const x = (i) => padL + (days.length === 1 ? 0 : (i * (W - padL - padR)) / (days.length - 1));
  const y = (v) => padT + (H - padT - padB) * (1 - v / top);
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, ...kids) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    for (const k of kids) n.append(k);
    return n;
  };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'daily-chart', role: 'img', 'aria-label': `Downloads per day from ${days[0].day} to ${days.at(-1).day}` });
  for (const t of [0, top / 2, top]) {
    svg.append(el('line', { x1: padL, x2: W - padR, y1: y(t), y2: y(t), class: 'grid' }),
      el('text', { x: padL - 6, y: y(t) + 4, class: 'axis', 'text-anchor': 'end' }, Number(t).toLocaleString()));
  }
  const fmtDay = (d, opts) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });
  const ticks = days.length <= 31 ? [0, Math.floor(days.length / 2), days.length - 1] : [0, Math.floor(days.length / 3), Math.floor((2 * days.length) / 3), days.length - 1];
  for (const i of ticks) svg.append(el('text', { x: x(i), y: H - 8, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle' }, fmtDay(days[i].day, { month: 'short', day: 'numeric' })));
  const pts = days.map((d, i) => `${x(i).toFixed(1)},${y(d.downloads).toFixed(1)}`);
  svg.append(el('path', { d: `M${pts[0]} L${pts.join(' L')} L${x(days.length - 1)},${y(0)} L${x(0)},${y(0)} Z`, class: 'area' }),
    el('path', { d: `M${pts.join(' L')}`, class: 'line' }));
  const rule = el('line', { y1: padT, y2: y(0), class: 'rule', visibility: 'hidden' });
  const dot = el('circle', { r: 4, class: 'dot', visibility: 'hidden' });
  svg.append(rule, dot);
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const box = h('div', { class: 'chart-box' }, svg, tip);
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(days.length - 1, Math.round(((px - padL) / (W - padL - padR)) * (days.length - 1))));
    const d = days[i];
    rule.setAttribute('x1', x(i)); rule.setAttribute('x2', x(i)); rule.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(d.downloads)); dot.setAttribute('visibility', 'visible');
    tip.replaceChildren(h('b', null, Number(d.downloads).toLocaleString()), ` downloads, ${fmtDay(d.day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}`);
    tip.hidden = false;
    const left = (x(i) / W) * r.width;
    tip.style.left = `${Math.min(Math.max(left, 80), r.width - 80)}px`;
  };
  const hide = () => { tip.hidden = true; rule.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
  svg.addEventListener('pointermove', (e) => show(e.clientX));
  svg.addEventListener('pointerleave', hide);
  return box;
}

/** Horizontal bars with a share; rows = [{name, downloads}]. */
function shareBars(rows, total) {
  const max = Math.max(1, ...rows.map((a) => a.downloads));
  return h('ul', { class: 'hbars' }, rows.map((a) => h('li', { title: `${a.name}: ${fmtNum(a.downloads)} downloads` },
    h('span', { class: 'hbar-name' }, a.name),
    h('span', { class: 'hbar-track' }, h('span', { class: 'hbar', style: `width:${Math.max(1, (100 * a.downloads) / max)}%` })),
    h('span', { class: 'hbar-value' }, `${Math.round((100 * a.downloads) / (total || 1))}%`))));
}

/** Daily downloads and countries, with a range switch; polls while OP3 records are being read. */
function op3DailyPanels(p) {
  let days = 30;
  const chartPanel = h('section', { class: 'panel' });
  const countryPanel = h('section', { class: 'panel' });
  const usPanel = h('section', { class: 'panel' });
  let usView = 'markets';
  let timer = null;
  cleanup.push(() => clearTimeout(timer));
  const load = async () => {
    clearTimeout(timer);
    let d;
    try {
      d = await api('GET', `/api/podcasts/${p.id}/op3/daily?days=${days}`);
    } catch (e) {
      chartPanel.replaceChildren(h('h2', null, 'Downloads by day'), h('p', { class: 'error' }, e.message));
      countryPanel.hidden = true;
      usPanel.hidden = true;
      return;
    }
    const ranges = h('div', { class: 'page-sizes', role: 'group', 'aria-label': 'Time range' },
      [[30, '30 days'], [90, '90 days'], [365, 'Year']].map(([n, label]) => h('button', { type: 'button', 'aria-pressed': String(n === days), onclick: () => { days = n; load(); } }, label)));
    const empty = !d.syncedUntil;
    const behind = d.syncedUntil && Date.now() - Date.parse(d.syncedUntil) > 2 * 86_400_000;
    const status = d.syncing
      ? h('p', { class: 'hint' }, h('span', { class: 'light warn' }, empty ? 'Reading download records from OP3 (the first time takes a while; it’s saved as it goes)…' : 'Updating from OP3…'))
      : d.error ? h('p', { class: 'warn-note' }, `The last update stopped partway (${d.error}). What was read is kept, and the next update carries on from there.`)
        : empty ? h('p', { class: 'hint' }, 'Daily numbers appear after the next update from OP3.')
          : behind ? h('p', { class: 'hint' }, `Counted up to ${fmtDate(d.syncedUntil)} so far; the rest of the history is read over the next few updates.`) : null;
    chartPanel.replaceChildren(...[
      h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' },
        h('div', null, h('h2', null, 'Downloads by day'),
          h('p', { class: 'hint' }, empty ? 'Daily numbers come from OP3’s download records (days in UTC).' : `${fmtNum(d.total)} downloads in this range. Days are in UTC.`)),
        ranges),
      status,
      empty ? null : dailyChart(d.days),
    ].filter(Boolean));
    if (empty || !d.countries.length) countryPanel.hidden = true;
    else {
      countryPanel.hidden = false;
      const top = d.countries.slice(0, 10).map((c) => ({ name: countryName(c.code), downloads: c.downloads }));
      const rest = d.countries.slice(10).reduce((a, c) => a + c.downloads, 0);
      if (rest) top.push({ name: 'Other countries', downloads: rest });
      countryPanel.replaceChildren(h('h2', null, 'Countries'),
        h('p', { class: 'hint' }, `Share of downloads by country, ${days === 365 ? 'over the last year' : `over the last ${days} days`}.`),
        shareBars(top, d.total));
    }
    // US markets (Nielsen DMA) and states: hidden until there are enough US downloads to show.
    if (empty || d.usTotal < 50) usPanel.hidden = true;
    else {
      usPanel.hidden = false;
      const rows = (usView === 'markets' ? d.markets : d.states).map((r) => ({ name: r.code ? r.name : 'Unknown', downloads: r.downloads }));
      const known = rows.filter((r) => r.name !== 'Unknown');
      const top = known.slice(0, 10);
      const rest = known.slice(10).reduce((a, r) => a + r.downloads, 0);
      if (rest) top.push({ name: usView === 'markets' ? 'Other markets' : 'Other states', downloads: rest });
      const unknown = rows.find((r) => r.name === 'Unknown');
      if (unknown) top.push(unknown);
      const toggle = h('div', { class: 'page-sizes', role: 'group', 'aria-label': 'Group US downloads by' },
        [['markets', 'Markets'], ['states', 'States']].map(([k, label]) => h('button', { type: 'button', 'aria-pressed': String(k === usView), onclick: () => { usView = k; load(); } }, label)));
      usPanel.replaceChildren(
        h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' },
          h('div', null, h('h2', null, 'United States'),
            h('p', { class: 'hint' }, `${fmtNum(d.usTotal)} US downloads ${days === 365 ? 'over the last year' : `over the last ${days} days`}, by ${usView === 'markets' ? 'market (Nielsen DMA)' : 'state'}. Locations come from the listener’s IP address, so they’re approximate.`)),
          toggle),
        shareBars(top, d.usTotal));
    }
    if (d.syncing) timer = setTimeout(load, 4000);
  };
  chartPanel.append(h('h2', null, 'Downloads by day'), h('p', { class: 'hint' }, 'Loading…'));
  countryPanel.hidden = true;
  usPanel.hidden = true;
  load();
  return [chartPanel, countryPanel, usPanel];
}

async function tabOp3(p, canEdit, reload) {
  let s;
  try {
    s = await api('GET', `/api/podcasts/${p.id}/op3`);
  } catch (e) {
    const box = h('section', { class: 'panel' }, h('h2', null, 'OP3 Stats'));
    if (e.status === 409) {
      box.append(h('p', null, 'Stats need an OP3 API token, which an administrator adds once for the whole site.'),
        state.me.isAdmin ? h('p', null, h('a', { href: '#/site' }, 'Add the token in Site settings')) : h('p', { class: 'hint' }, 'Ask an administrator to add it in Site settings.'));
    } else if (e.status === 404) {
      box.append(h('p', null, e.message));
    } else {
      box.append(h('p', { class: 'error' }, e.message), h('button', { type: 'button', onclick: reload }, 'Try again'));
    }
    return box;
  }

  const wrap = h('div', { class: 'op3' });
  // While a refresh runs, check back every few seconds and redraw when it's done.
  const poll = () => {
    const t = setTimeout(async () => {
      try {
        const next = await api('GET', `/api/podcasts/${p.id}/op3`);
        if (next.refreshing) return poll();
        if (wrap.isConnected) wrap.replaceWith(await tabOp3(p, canEdit, reload));
      } catch { /* leave what's shown */ }
    }, 4000);
    cleanup.push(() => clearTimeout(t));
  };
  if (s.refreshing) poll();

  const hasData = s.counts || s.episodes.length || s.apps.length;
  if (!hasData) {
    const box = h('section', { class: 'panel' }, h('h2', null, 'OP3 Stats'));
    if (s.refreshing) box.append(h('p', { class: 'hint' }, h('span', { class: 'light warn' }, 'Getting this show’s numbers from OP3 for the first time…')));
    else if (s.error) box.append(h('p', null, s.error));
    else box.append(h('p', null, 'No numbers from OP3 yet.'));
    wrap.append(box);
    return wrap;
  }

  const refreshMsg = h('span', { class: 'hint', role: 'status' });
  const refreshBtn = h('button', {
    type: 'button',
    class: 'quiet',
    disabled: s.refreshing,
    onclick: async () => {
      refreshBtn.disabled = true;
      try {
        const r = await api('POST', `/api/podcasts/${p.id}/op3/refresh`);
        if (r.started || r.refreshing) {
          refreshBtn.textContent = 'Refreshing…';
          poll();
        } else {
          refreshMsg.textContent = 'Refreshed in the last 15 minutes.';
          refreshBtn.disabled = false;
        }
      } catch (e) {
        refreshMsg.textContent = e.message;
        refreshBtn.disabled = false;
      }
    },
  }, s.refreshing ? 'Refreshing…' : 'Refresh now');
  /** A note under a panel whose last update failed (its saved numbers stay). */
  const partNote = (err, at) => (err ? h('p', { class: 'warn-note' }, `The last update of this part didn’t finish (${err}).${at ? ` Showing numbers from ${fmtDate(at, true)}.` : ''}`) : null);

  // Headline numbers
  const c = s.counts ?? {};
  s.weeklyDownloads = c.weeklyDownloads ?? [];
  const at = s.allTime;
  const allTimeLabel = !at.firstDay ? 'All-time downloads'
    : at.complete ? `All-time downloads, since ${fmtDate(at.firstDay)}`
      : `Downloads since ${fmtDate(at.firstDay)} (still reading older history)`;
  const tiles = h('div', { class: 'stat-tiles' },
    [[allTimeLabel, at.firstDay ? at.downloads : null], ['Downloads, last 30 days', c.monthlyDownloads], ['Weekly average', c.weeklyAvgDownloads], ['Episodes counted', s.episodes.length]]
      .map(([label, v]) => h('div', { class: 'stat-tile' }, h('span', { class: 'stat-value' }, fmtNum(v)), h('span', { class: 'stat-label' }, label))));

  // Last four weeks (OP3 lists them oldest first)
  const weeks = s.weeklyDownloads;
  const maxW = Math.max(1, ...weeks);
  const weekLabel = (i) => (i === weeks.length - 1 ? 'Last 7 days' : `${(weeks.length - 1 - i) * 7 + 1}–${(weeks.length - i) * 7} days ago`);
  const weekChart = weeks.length ? h('div', { class: 'week-bars', role: 'img', 'aria-label': `Downloads per week, oldest first: ${weeks.map(fmtNum).join(', ')}` },
    weeks.map((n, i) => h('div', { class: 'week', title: `${weekLabel(i)}: ${fmtNum(n)} downloads` },
      h('span', { class: 'week-value' }, fmtNum(n)),
      h('span', { class: 'week-track' }, h('span', { class: 'week-bar', style: `height:${Math.max(2, (100 * n) / maxW)}%` })),
      h('span', { class: 'week-label' }, weekLabel(i))))) : h('p', { class: 'hint' }, 'No weekly numbers yet.');

  // Apps
  const totalApps = s.apps.reduce((a, x) => a + x.downloads, 0) || 1;
  const topApps = s.apps.slice(0, 8);
  const otherApps = s.apps.slice(8).reduce((a, x) => a + x.downloads, 0);
  if (otherApps) topApps.push({ name: 'Other apps', downloads: otherApps });
  const appList = topApps.length ? shareBars(topApps, totalApps) : h('p', { class: 'hint' }, 'No app data yet.');

  // Episodes table, sortable
  const cols = [
    ['title', 'Episode'], ['pubdate', 'Published'], ['downloads1', '1 day'], ['downloads7', '7 days'], ['downloads30', '30 days'], ['downloadsAll', 'All time'],
  ];
  let sortKey = 'pubdate';
  let sortDir = -1;
  let showAll = false;
  const tableBox = h('div');
  const drawTable = () => {
    const rows = [...s.episodes].sort((a, b) => {
      const x = a[sortKey], y = b[sortKey];
      if (x === y) return 0;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sortDir;
    });
    const shown = showAll ? rows : rows.slice(0, 10);
    tableBox.replaceChildren(...[
      h('div', { class: 'table-wrap' }, h('table', { class: 'op3-episodes' },
        h('thead', null, h('tr', null, cols.map(([k, label]) => h('th', { class: k === 'title' || k === 'pubdate' ? '' : 'num', 'aria-sort': sortKey === k ? (sortDir > 0 ? 'ascending' : 'descending') : null },
          h('button', { type: 'button', class: 'sort', onclick: () => { if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'title' ? 1 : -1; } drawTable(); } },
            label, sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : ''))))),
        h('tbody', null, shown.map((e) => h('tr', null,
          h('td', null, e.title ?? e.itemGuid),
          h('td', null, fmtDate(e.pubdate)),
          ['downloads1', 'downloads7', 'downloads30', 'downloadsAll'].map((k) => h('td', { class: 'num' }, fmtNum(e[k])))))))),
      rows.length > 10 ? h('button', { type: 'button', class: 'quiet', style: 'margin-top:8px', onclick: () => { showAll = !showAll; drawTable(); } }, showAll ? 'Show the first 10' : `Show all ${rows.length} episodes`) : null,
    ].filter(Boolean));
  };
  drawTable();

  wrap.append(
    h('section', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between;align-items:flex-start' },
        h('div', null, h('h2', null, 'OP3 Stats'),
          h('p', { class: 'hint' }, 'Downloads made through the OP3 prefix, bots excluded. ',
            s.statsPageUrl ? h('a', { href: s.statsPageUrl, target: '_blank', rel: 'noopener' }, 'Open on op3.dev') : null),
          h('p', { class: 'hint' }, s.refreshing ? 'Updating from OP3 now…'
            : `Updated from OP3 ${fmtDate(s.refreshedAt, true)}. Updates every 6 hours; next around ${new Date(s.nextRefreshAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`)),
        h('div', { style: 'text-align:right' }, refreshBtn, h('div', null, refreshMsg))),
      s.error ? h('p', { class: 'warn-note' }, `The last update didn’t finish: ${s.error}`) : null,
      partNote(s.countsError, s.countsAt),
      tiles),
    ...op3DailyPanels(p),
    h('section', { class: 'panel' }, h('h2', null, 'Last four weeks'), partNote(s.countsError, s.countsAt), weekChart),
    h('section', { class: 'panel' }, h('h2', null, 'Episodes'), h('p', { class: 'hint' }, 'Downloads in each episode’s first day, week and month, and in total. Select a column to sort. OP3’s own figures cover its most recent episodes; the rest are counted from its download records, so they fill in as the show’s history is read.'), partNote(s.episodesError, s.episodesAt), tableBox),
    h('section', { class: 'panel' }, h('h2', null, 'Apps'), h('p', { class: 'hint' }, 'Share of downloads by app over the last three months.'), partNote(s.appsError, s.appsAt), appList));
  return wrap;
}

// Overview: the move checklist + facts
async function tabOverview(p, canEdit, reload) {
  const parts = [];
  if (p.setup?.done && p.setup.overviewHidesAt) {
    const hides = new Date(p.setup.overviewHidesAt);
    parts.push(h('section', { class: 'panel setup-done' },
      h('h2', null, 'Setup is complete'),
      p.setup.overviewHidden
        ? h('p', { class: 'muted' }, 'This tab is hidden now that setup is done. Show facts are under Settings.')
        : h('p', { class: 'muted' }, `This tab hides on ${fmtDate(hides)}, 7 days after the last step was finished. Show facts and the feed address are always under Settings.`)));
  }
  if (p.sourceFeedUrl) {
    const m = p.media;
    const mediaDone = p.status === 'active' && !m.pending;
    const redirectOk = p.redirect?.status === 'ok';
    const podpingOn = p.podping.enabled;

    const checkErr = formError();
    const checkBtn = h('button', {
      type: 'button',
      disabled: !canEdit,
      onclick: async () => {
        checkErr.hidden = true;
        checkBtn.disabled = true;
        checkBtn.textContent = 'Checking…';
        try {
          await api('POST', `/api/podcasts/${p.id}/redirect-check`);
          await refreshPodcasts();
          reload();
        } catch (e) {
          showError(checkErr, e);
          checkBtn.disabled = false;
          checkBtn.textContent = 'Check the redirect';
        }
      },
    }, 'Check the redirect');

    parts.push(h('section', { class: 'panel' },
      h('h2', null, redirectOk && podpingOn ? 'This show has moved' : 'Finish moving this show'),
      h('p', { class: 'muted' }, redirectOk && podpingOn
        ? 'Apps that follow the old feed are being sent here, and new episodes are announced through Podping.'
        : 'Your old feed keeps working until you redirect it. Work through these in order.'),
      h('ol', { class: 'steps' },
        h('li', { class: mediaDone && !m.failed ? 'done' : 'attention' },
          h('div', null,
            h('h3', null, 'Copy the media'),
            h('p', { class: 'muted' },
              p.status === 'importing' ? 'Files are still being copied.'
                : `${m.done} files copied (${fmtBytes(m.bytes)}).` +
                (m.failed ? ` ${m.failed} couldn’t be copied and still load from the old host; the import notes list them.` : '')))),
        h('li', { class: redirectOk ? 'done' : p.redirect?.status ? 'attention' : '' },
          h('div', null,
            h('h3', null, 'Redirect the old feed here'),
            h('p', { class: 'muted' }, 'At your old host, set a permanent (301) redirect from your old feed to the new one. Apple Podcasts and other apps then move your subscribers automatically.'),
            h('dl', { class: 'facts', style: 'margin:12px 0' },
              h('dt', null, 'From'), h('dd', null, p.sourceFeedUrl),
              h('dt', null, 'To'), h('dd', null, p.feedUrl)),
            p.redirect?.detail ? h('p', { class: redirectOk ? 'muted' : 'error' }, p.redirect.detail,
              p.redirect.checkedAt ? h('span', { class: 'hint' }, ` Checked ${fmtDate(p.redirect.checkedAt, true)}.`) : null) : null,
            checkErr,
            h('div', { class: 'actions', style: 'margin-top:8px' },
              h('button', { type: 'button', onclick: () => copy(p.feedUrl, 'New feed address copied') }, 'Copy new address'),
              checkBtn))),
        h('li', { class: podpingOn ? 'done' : '' },
          h('div', null,
            h('h3', null, 'Turn on Podping'),
            h('p', { class: 'muted' }, 'Once the redirect is in place, Podping tells apps the moment you publish.'),
            h('a', { class: 'btn', href: `#/show/${p.id}/podping` }, 'Podping settings'))))));
  }

  if (!p.sourceFeedUrl && canEdit) {
    const { checklist } = await api('GET', `/api/podcasts/${p.id}/details`);
    if (checklist.length) {
      parts.push(checklistPanel(checklist, h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: `#/show/${p.id}/details` }, 'Edit show details'),
        h('a', { class: 'btn', href: `#/show/${p.id}/episodes/new` }, 'New episode'))));
    }
  }

  // Import notes for this show
  const { jobs } = await api('GET', '/api/imports');
  const job = jobs.find((j) => j.podcastId === p.id && j.status === 'done');
  if (job?.warnings?.length) {
    parts.push(h('section', { class: 'panel' },
      h('details', null, h('summary', null, `${job.warnings.length} note${job.warnings.length === 1 ? '' : 's'} from the import`),
        h('ul', { class: 'warnings' }, job.warnings.map((w) => h('li', null, w))))));
  }
  return h('div', null, parts);
}

// ───────────── uploads ─────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Name to show for a stored file: the last part of its address, without our 8-character prefix. */
function fileLabel(url, name) {
  if (name) return name.replace(/^[0-9a-f]{8,10}-/, '');
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || url).replace(/^[0-9a-f]{8,10}-/, '');
  } catch {
    return url;
  }
}

/**
 * Upload a file in chunks of a few MB. Cloudflare Tunnel limits a single request to 100 MB,
 * and chunks let a dropped connection pick up where it stopped. Returns the stored file.
 */
async function uploadFile(podcastId, file, kind, { onProgress, signal } = {}) {
  const { upload } = await api('POST', `/api/podcasts/${podcastId}/uploads`, { filename: file.name, size: file.size, kind });
  const base = `/api/podcasts/${podcastId}/uploads/${upload.id}`;
  let offset = upload.received;
  try {
    while (offset < file.size) {
      if (signal?.aborted) throw new DOMException('Upload cancelled', 'AbortError');
      const end = Math.min(file.size, offset + upload.chunkSize);
      for (let attempt = 1; ; attempt++) {
        let res = null;
        let data = null;
        try {
          res = await fetch(`${base}?offset=${offset}`, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: file.slice(offset, end),
            signal,
          });
          data = await res.json().catch(() => null);
        } catch (e) {
          if (e.name === 'AbortError') throw e;
        }
        if (res?.ok || (res?.status === 409 && typeof data?.received === 'number')) {
          offset = data.received;
          break;
        }
        if (res && res.status < 500 && res.status !== 408 && res.status !== 429) {
          throw new ApiError(res.status, data?.error ?? `Upload failed (${res.status})`);
        }
        if (attempt >= 6) throw new Error('The connection keeps dropping. Check your internet connection, then try again.');
        await sleep(Math.min(30_000, 1000 * 2 ** attempt));
      }
      onProgress?.(offset / file.size);
    }
    // A big file can take longer to store than one request may last, so the server may answer
    // "still working" and we ask again every couple of seconds until it's stored.
    onProgress?.(1, 'Processing…');
    let r = await api('POST', `${base}/complete`);
    const give = Date.now() + 30 * 60_000;
    let misses = 0;
    while (!r.media) {
      if (r.upload?.status === 'failed') throw new Error(r.upload.error || 'The file could not be stored. Try uploading it again.');
      if (Date.now() > give) throw new Error('Storing the file is taking very long. Refresh in a few minutes: it may still finish.');
      await sleep(2000);
      if (signal?.aborted) throw new DOMException('Upload cancelled', 'AbortError');
      try {
        r = { upload: (await api('GET', base)).upload };
        misses = 0;
      } catch (e) {
        if (e instanceof ApiError && e.status < 500) throw e;
        if (++misses > 30) throw e;
        continue;
      }
      if (r.upload.status === 'done') {
        if (!r.upload.media) throw new Error('That file was removed. Upload it again.');
        r = { media: r.upload.media };
      }
    }
    return r.media;
  } catch (e) {
    if (e.name === 'AbortError') api('DELETE', base).catch(() => {});
    throw e;
  }
}

/**
 * "Choose file" button with progress and cancel. `dropTarget` (optional) also accepts a dragged file.
 * Calls onDone(media) when the file is stored.
 */
function uploader({ podcastId, kind, accept, label, onDone, onStart, dropTarget, primary = false }) {
  const input = h('input', { type: 'file', accept, hidden: true });
  const pick = h('button', { type: 'button', class: primary ? 'primary' : '', onclick: () => input.click() }, label);
  const bar = h('span');
  const meter = h('div', { class: 'meter', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Upload progress' }, bar);
  const what = h('span', { class: 'hint' });
  const cancel = h('button', { type: 'button', class: 'quiet' }, 'Cancel');
  const progress = h('div', { class: 'upload-progress', hidden: true }, meter, h('div', { class: 'upload-line' }, what, cancel));
  const err = formError();
  let ctrl = null;

  async function start(file) {
    if (!file || ctrl) return;
    err.hidden = true;
    ctrl = new AbortController();
    pick.disabled = true;
    progress.hidden = false;
    const set = (f) => {
      const pct = Math.floor(f * 100);
      bar.style.width = `${pct}%`;
      meter.setAttribute('aria-valuenow', pct);
      what.textContent = f < 1 ? `Uploading ${file.name}: ${pct}% of ${fmtBytes(file.size)}` : `Checking ${file.name}…`;
    };
    set(0);
    onStart?.();
    try {
      const media = await uploadFile(podcastId, file, kind, { onProgress: set, signal: ctrl.signal });
      onDone(media);
    } catch (e) {
      if (e.name !== 'AbortError') showError(err, e);
    } finally {
      ctrl = null;
      pick.disabled = false;
      progress.hidden = true;
      input.value = '';
    }
  }
  input.addEventListener('change', () => start(input.files[0]));
  cancel.addEventListener('click', () => ctrl?.abort());
  if (dropTarget) {
    dropTarget.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      dropTarget.classList.add('over');
    });
    dropTarget.addEventListener('dragleave', () => dropTarget.classList.remove('over'));
    dropTarget.addEventListener('drop', (ev) => {
      ev.preventDefault();
      dropTarget.classList.remove('over');
      start(ev.dataTransfer.files[0]);
    });
  }
  return { button: pick, el: h('div', { class: 'uploader' }, input, progress, err), busy: () => !!ctrl };
}

// ───────────── chapter editor ─────────────

/** "1:02:03.5", "62:03", "125" → seconds (or null when it isn't a time). */
function parseTime(text) {
  const t = String(text).trim();
  if (!t) return null;
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(t)) return null;
  const parts = t.split(':').map(Number);
  const secs = parts.reduce((a, n) => a * 60 + n, 0);
  return Number.isFinite(secs) ? Math.round(secs * 1000) / 1000 : null;
}
/** Seconds → "1:02:03.5" / "2:03" (tenths only when present). */
function fmtTime(s) {
  if (s === null || s === undefined) return '';
  const whole = Math.floor(s);
  const tenths = Math.round((s - whole) * 10);
  const base = fmtDuration(whole + (tenths === 10 ? 1 : 0));
  return tenths && tenths !== 10 ? `${base}.${tenths}` : base;
}

/**
 * Chapters for one episode: a list to edit (times, titles, links, images,
 * hidden markers), a player to set times by ear, JSON import, chapters read
 * from the MP3's tags, and an option to write them back into the MP3.
 * Saved by the episode's Save button (after the episode itself).
 */
function chaptersEditor({ p, episodeId, canEdit, audio, markDirty }) {
  let rows = [];
  let isDirty = false;
  let saved = null; // last server state (url, mp3Write…)
  let uploads = 0;
  const el = h('div', { class: 'chapters-editor' });
  const list = h('div', { class: 'chapter-rows' });
  const notes = h('div');
  const offer = h('div');
  const status = h('p', { class: 'hint', role: 'status' });
  const player = h('audio', { controls: true, preload: 'none' });
  const writeMp3 = h('input', { type: 'checkbox', checked: true });
  const writeRow = h('label', { class: 'check', hidden: true }, writeMp3,
    h('span', null, 'Also write the chapters into the MP3 file', h('span', { class: 'hint' }, ' (Apple Podcasts and some other apps read chapters from the file itself)')));
  const changed = () => { isDirty = true; markDirty(); validate(); };

  const row = (c) => ({ startTime: c.startTime ?? null, timeText: fmtTime(c.startTime), title: c.title ?? '', url: c.url ?? '', img: c.img ?? null, imgRef: c.img ?? null, toc: c.toc !== false });
  const load = (list2, dirty = true) => {
    rows = list2.map(row).sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
    if (dirty) changed();
    draw();
  };

  function syncPlayer() {
    const a = audio();
    const src = a && /^https?:/.test(a.url) ? a.url : null;
    if (src && player.getAttribute('src') !== src) player.setAttribute('src', src);
    player.hidden = !src;
    writeRow.hidden = !(a && a.mp3);
  }

  function validate() {
    const msgs = [];
    const times = rows.map((r) => r.startTime);
    if (rows.some((r) => r.startTime === null)) msgs.push('Every chapter needs a start time, like 12:30.');
    const seen = new Set();
    for (const t of times) {
      if (t === null) continue;
      if (seen.has(t)) msgs.push(`Two chapters start at ${fmtTime(t)}.`);
      seen.add(t);
    }
    const dur = audio()?.duration;
    if (dur && times.some((t) => t !== null && t >= dur)) msgs.push(`A chapter starts after the audio ends (${fmtTime(dur)}).`);
    if (rows.length && times[0] !== null && Math.min(...times.filter((t) => t !== null)) > 0) msgs.push('Tip: most apps expect the first chapter to start at 0:00.');
    if (rows.some((r) => !r.title.trim())) msgs.push('Every chapter needs a title.');
    notes.replaceChildren(...msgs.map((m) => h('p', { class: m.startsWith('Tip') ? 'hint' : 'warn-note' }, m)));
    return msgs.filter((m) => !m.startsWith('Tip'));
  }

  function draw() {
    syncPlayer();
    list.replaceChildren(...rows.map((r, i) => {
      const time = h('input', { type: 'text', inputmode: 'decimal', value: r.timeText, placeholder: '0:00', 'aria-label': `Chapter ${i + 1} start time`, class: 'ch-time' });
      time.addEventListener('input', () => { r.timeText = time.value; r.startTime = parseTime(time.value); time.classList.toggle('invalid', r.startTime === null); changed(); });
      time.addEventListener('change', () => { if (r.startTime !== null) { rows.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0)); draw(); } });
      const title = h('input', { type: 'text', value: r.title, placeholder: 'Chapter title', 'aria-label': `Chapter ${i + 1} title`, maxlength: 500 });
      title.addEventListener('input', () => { r.title = title.value; changed(); });
      const link = h('input', { type: 'url', value: r.url, placeholder: 'Link (optional)', 'aria-label': `Chapter ${i + 1} link` });
      link.addEventListener('input', () => { r.url = link.value; changed(); });
      const toc = h('input', { type: 'checkbox', checked: r.toc });
      toc.addEventListener('change', () => { r.toc = toc.checked; changed(); });
      const imgUp = uploader({
        podcastId: p.id, kind: 'image', accept: 'image/jpeg,image/png,image/webp', label: r.img ? 'Change image' : 'Add image',
        onDone: (m) => { r.img = m.url; r.imgRef = { mediaId: m.id }; changed(); draw(); },
      });
      const useNow = h('button', { type: 'button', class: 'quiet', title: 'Set this chapter to where the player is', onclick: () => {
        r.startTime = Math.round(player.currentTime * 10) / 10; r.timeText = fmtTime(r.startTime); rows.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0)); changed(); draw();
      } }, 'Use player time');
      const play = h('button', { type: 'button', class: 'quiet', 'aria-label': `Play from chapter ${i + 1}`, onclick: () => {
        if (r.startTime === null) return;
        player.currentTime = r.startTime;
        player.play().catch(() => {});
      } }, '▶');
      return h('div', { class: 'chapter-row' },
        h('div', { class: 'ch-art' }, r.img ? h('img', { src: r.img, alt: '', loading: 'lazy' }) : h('span', { class: 'ep-thumb empty', 'aria-hidden': 'true' })),
        h('div', { class: 'ch-main' },
          h('div', { class: 'ch-line' }, time, title),
          h('div', { class: 'ch-line' }, link),
          h('div', { class: 'ch-tools' },
            play, useNow,
            h('label', { class: 'check small' }, toc, 'Show in chapter list'),
            imgUp.button,
            r.img ? h('button', { type: 'button', class: 'quiet', onclick: () => { r.img = r.imgRef = null; changed(); draw(); } }, 'Remove image') : null,
            h('button', { type: 'button', class: 'quiet danger', onclick: () => { rows.splice(i, 1); changed(); draw(); } }, 'Remove chapter')),
          imgUp.el));
    }));
    if (!rows.length) list.append(h('p', { class: 'hint' }, 'No chapters yet. Add them here, import a chapters file (Audacity labels, .txt or JSON), or read them from the MP3.'));
    validate();
    drawStatus();
  }

  function drawStatus() {
    const w = saved?.mp3Write;
    status.className = w?.status === 'failed' ? 'error' : 'hint';
    status.textContent = saved?.writing || w?.status === 'running' ? 'Writing the chapters into the MP3…'
      : w?.status === 'failed' ? `Writing the chapters into the MP3 didn’t finish: ${w.error}`
        : w?.status === 'done' ? `Chapters written into the MP3 ${fmtDate(w.at, true)}.` : '';
  }

  // JSON import (read in the browser; saved with the episode).
  const jsonInput = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', hidden: true, onchange: async () => {
    const f = jsonInput.files[0];
    jsonInput.value = '';
    if (!f) return;
    try {
      const text = await f.text();
      // Plain text, either of:
      //   Audacity labels: "48.587234<tab>263.426961<tab>Title" (start and end in seconds; some locales use a comma)
      //   Auphonic, mp4chaps and many editors: "00:01:05.500 Title <https://link>"
      if (!text.trim().startsWith('{')) {
        const list = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => {
          const a = /^\s*(\d+(?:[.,]\d+)?)\t(\d+(?:[.,]\d+)?)\t(.*?)\s*$/.exec(line);
          if (a) return { startTime: Number(a[1].replace(',', '.')), title: a[3], url: null };
          const m = /^\s*(\d+(?::\d{1,2}){1,2}(?:\.\d+)?)\s+(.*?)\s*(?:<(https?:\/\/[^>]+)>)?\s*$/.exec(line);
          return m ? { startTime: parseTime(m[1]), title: m[2], url: m[3] ?? null } : null;
        }).filter((c) => c && c.startTime !== null && Number.isFinite(c.startTime) && c.title)
          .sort((x, y) => x.startTime - y.startTime);
        if (!list.length) throw new Error('No chapters found. Use an Audacity label file, or one line per chapter with a time and a title, like 00:05:30 Interview.');
        if (rows.length && !confirm(`Replace the ${rows.length} chapters here with the ${list.length} in ${f.name}?`)) return;
        load(list);
        toast(`${rows.length} chapters imported. Save the episode to keep them.`);
        return;
      }
      const doc = JSON.parse(text);
      if (!Array.isArray(doc?.chapters)) throw new Error('That JSON file has no "chapters" list. Use the Podcast Namespace chapters format.');
      if (rows.length && !confirm(`Replace the ${rows.length} chapters here with the ${doc.chapters.length} in ${f.name}?`)) return;
      load(doc.chapters.filter((c) => typeof c?.startTime === 'number').map((c) => ({ startTime: c.startTime, title: c.title ?? '', url: c.url ?? null, img: c.img ?? null, toc: c.toc })));
      toast(`${rows.length} chapters imported. Save the episode to keep them.`);
    } catch (e) {
      toast(e instanceof SyntaxError ? 'That isn’t a valid JSON file' : e.message);
    }
  } });

  async function fromAudio(mediaId, count) {
    if (rows.length && !confirm(`Replace the ${rows.length} chapters here with ${count ? `the ${count}` : 'those'} in the audio file?`)) return;
    offer.replaceChildren(h('p', { class: 'hint' }, 'Reading chapters from the audio file…'));
    try {
      const r = await api('POST', `/api/podcasts/${p.id}/media/${mediaId}/id3-chapters`);
      offer.replaceChildren();
      if (!r.chapters.length) return toast('No chapters found in the audio file');
      load(r.chapters);
      toast(`${r.chapters.length} chapters loaded from the audio file. Save the episode to keep them.`);
    } catch (e) {
      offer.replaceChildren(h('p', { class: 'error' }, e.message));
    }
  }

  const addBtn = h('button', { type: 'button', onclick: () => {
    const at = player.currentTime > 0 ? Math.round(player.currentTime * 10) / 10 : rows.length ? (rows.at(-1).startTime ?? 0) + 60 : 0;
    rows.push(row({ startTime: at, title: '' }));
    rows.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
    changed();
    draw();
    list.querySelectorAll('input[aria-label$="title"]')[rows.findIndex((r) => r.startTime === at)]?.focus();
  } }, 'Add chapter');
  const audioBtn = h('button', { type: 'button', class: 'quiet', onclick: () => {
    const id = audio()?.mediaId ?? saved?.audio?.mediaId;
    if (!id) return toast('Upload the MP3 first');
    fromAudio(id);
  } }, 'Read from the MP3');

  // AI chapters, only when asked for: each chapter maker the show uses runs on its own request, and every draft
  // is shown to check and edit. Nothing changes here until "Use these chapters" is chosen.
  let ai = null; // {providers: [{id, label, configured, credits}], options}
  let drafts = []; // {id, label, status: 'working'|'done'|'error', rows, error, model, at, credits}
  let active = null;
  let aiOptions = null;
  const aiBox = h('div', { class: 'ai-chapters' });
  const aiBtn = h('button', { type: 'button', class: 'quiet', hidden: true, onclick: () => openAi() }, 'Make chapters with AI');

  /** Show the panel, and bring it into view: the button is far from the top of this section. */
  function showAi(content) {
    aiBox.replaceChildren(content);
    aiBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function openAi() {
    const picks = ai.providers.map((pr) => {
      const cb = h('input', { type: 'checkbox', checked: pr.configured, disabled: !pr.configured });
      const note = !pr.configured ? ' (not set up yet)' : pr.credits ? ` (about ${pr.credits} credits)` : '';
      return { pr, cb, label: h('label', { class: 'check' }, cb, pr.label + note) };
    });
    const o = ai.options;
    const sel = (value, opts) => { const x = h('select', null, opts.map(([v, t]) => h('option', { value: v }, t))); x.value = value; return x; };
    const style = sel(o.style, [['strict', 'Close to the spoken words'], ['balance', 'Balanced'], ['creative', 'Creative']]);
    const count = sel(o.count, [['fewer', 'Fewer chapters'], ['moderate', 'A moderate number'], ['more', 'More chapters']]);
    const ads = h('input', { type: 'checkbox', checked: o.ads });
    const links = h('input', { type: 'checkbox', checked: o.links });
    const go = h('button', { type: 'button', class: 'primary', onclick: () => {
      const chosen = picks.filter((x) => x.cb.checked).map((x) => x.pr);
      if (!chosen.length) return toast('Choose at least one chapter maker');
      if (isDirty && !confirm('Chapters here have unsaved changes. Make new ones anyway? (They only replace these if you choose “Use these chapters”.)')) return;
      const credits = chosen.reduce((n, pr) => n + (pr.credits ?? 0), 0);
      if (credits && !confirm(`This uses about ${credits} PodChapters credits. Go ahead?`)) return;
      aiOptions = { style: style.value, count: count.value, ads: ads.checked, links: links.checked };
      drafts = chosen.map((pr) => ({ id: pr.id, label: pr.label, status: 'working', rows: [] }));
      active = drafts[0].id;
      drafts.forEach((d) => runDraft(d));
      drawAi();
    } }, 'Make chapters');
    showAi(h('div', { class: 'panel-inline' },
      h('p', { class: 'muted' }, 'Each chapter maker reads this episode’s transcript and suggests chapters. You check them before anything changes here.'),
      h('div', { class: 'fields-grid' }, field('Chapter titles', style), field('Number of chapters', count)),
      h('label', { class: 'check' }, ads, 'Mark ads and sponsor segments (titles start with “Ad:”)'),
      h('label', { class: 'check' }, links, 'Add links mentioned in the episode to their chapters'),
      h('div', null, ...picks.map((x) => x.label)),
      h('div', { class: 'actions' }, go, h('button', { type: 'button', class: 'quiet', onclick: () => { aiBox.replaceChildren(); drafts = []; } }, 'Close'))));
  }

  async function runDraft(d) {
    d.status = 'working';
    d.error = null;
    try {
      const r = await api('POST', `/api/podcasts/${p.id}/episodes/${episodeId}/chapters/generate`, { provider: d.id, options: aiOptions });
      d.rows = r.chapters.map(row);
      d.model = r.model;
      d.at = new Date(r.generatedAt);
      d.credits = r.credits;
      d.status = 'done';
    } catch (e) {
      d.status = 'error';
      d.error = e.message;
    }
    if (drafts.includes(d)) drawAi();
  }

  function useDraft(d) {
    if (d.rows.some((r) => r.startTime === null)) return toast('Every chapter needs a start time, like 12:30.');
    if (!d.rows.length) return toast('There are no chapters to use.');
    if (rows.length && !confirm(`Replace the ${rows.length} chapters here with these ${d.rows.length}? (Nothing is saved until you save the episode.)`)) return;
    // Links and images typed in earlier stay when a new chapter starts at the same time.
    const old = rows;
    const keep = (r) => { const m = old.find((o) => o.startTime !== null && Math.abs(o.startTime - r.startTime) < 1); return { startTime: r.startTime, title: r.title, url: r.url || m?.url || null, img: r.img || m?.img || null, toc: r.toc }; };
    load(d.rows.map(keep));
    aiBox.replaceChildren();
    drafts = [];
    toast(`${d.rows.length} chapters loaded. Check them, then save the episode to keep them.`);
  }

  function drawAi() {
    const tabs = h('div', { class: 'actions', role: 'tablist' }, drafts.map((d) => h('button', {
      type: 'button', role: 'tab', class: d.id === active ? 'primary' : 'quiet', 'aria-selected': d.id === active ? 'true' : 'false',
      onclick: () => { active = d.id; drawAi(); },
    }, d.label + (d.status === 'working' ? ' …' : d.status === 'error' ? ' (failed)' : ''))));
    const d = drafts.find((x) => x.id === active);
    let body;
    if (d.status === 'working') body = h('p', { class: 'hint', role: 'status' }, `${d.label} is making chapters. This can take a minute or two…`);
    else if (d.status === 'error') body = h('div', null, h('p', { class: 'error' }, d.error), h('button', { type: 'button', onclick: () => { runDraft(d); drawAi(); } }, 'Try again'));
    else {
      const trs = d.rows.map((r) => {
        const time = h('input', { type: 'text', value: r.timeText, 'aria-label': 'Start time', size: 8 });
        time.addEventListener('input', () => { r.timeText = time.value; r.startTime = parseTime(time.value); time.classList.toggle('invalid', r.startTime === null); });
        const title = h('input', { type: 'text', value: r.title, 'aria-label': 'Chapter title', maxlength: 200 });
        title.addEventListener('input', () => { r.title = title.value; });
        return h('div', { class: 'chapter-row' }, time, title,
          h('button', { type: 'button', class: 'quiet', 'aria-label': 'Remove this chapter', onclick: () => { d.rows = d.rows.filter((x) => x !== r); drawAi(); } }, 'Remove'));
      });
      const made = [d.model ? `${d.label} (${d.model})` : d.label, d.at ? `made ${d.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : null, d.credits ? `${d.credits} credits used` : null].filter(Boolean).join(', ');
      body = h('div', null,
        h('p', { class: 'hint' }, `${made}. ${d.rows.length} chapters.`),
        h('div', { class: 'chapter-rows' }, trs),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'primary', onclick: () => useDraft(d) }, 'Use these chapters'),
          h('button', { type: 'button', onclick: () => { d.rows.push(row({ startTime: (d.rows.at(-1)?.startTime ?? 0) + 60, title: '' })); drawAi(); } }, 'Add chapter'),
          h('button', { type: 'button', class: 'quiet', onclick: () => {
            if (d.credits !== null && d.id === 'podchapters' && !confirm('Make them again? PodChapters charges credits for each run.')) return;
            runDraft(d); drawAi();
          } }, 'Make again')));
    }
    showAi(h('div', { class: 'panel-inline' }, tabs, body, h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'quiet', onclick: () => { aiBox.replaceChildren(); drafts = []; } }, 'Close'))));
  }

  el.append(
    h('p', { class: 'muted' }, 'Chapters let listeners skip to a part of the episode. Play the audio, pause where a chapter starts and choose “Use player time”.'),
    offer,
    player,
    list,
    notes,
    canEdit ? h('div', { class: 'actions', style: 'margin-top:8px' }, addBtn,
      h('button', { type: 'button', class: 'quiet', onclick: () => jsonInput.click() }, 'Import chapters file (Audacity labels, .txt or .json)'), audioBtn, aiBtn,
      h('button', { type: 'button', class: 'quiet', onclick: () => { if (rows.length && confirm('Remove all chapters?')) { rows = []; changed(); draw(); } } }, 'Remove all')) : null,
    aiBox,
    jsonInput,
    writeRow,
    status);

  // Existing episode: load its chapters.
  if (episodeId && canEdit) {
    api('GET', `/api/podcasts/${p.id}/episodes/${episodeId}/chapters/generate`).then((r) => {
      if (r.providers?.some((x) => x.configured)) { ai = r; aiBtn.hidden = false; }
    }).catch(() => {});
  }
  if (episodeId) {
    api('GET', `/api/podcasts/${p.id}/episodes/${episodeId}/chapters`).then((r) => {
      saved = r;
      if (r.error) offer.replaceChildren(h('p', { class: 'warn-note' }, r.error));
      load(r.chapters, false);
      audioBtn.hidden = !(r.audio?.mp3 || audio()?.mp3);
      if (r.writing) pollWrite(episodeId);
    }).catch((e) => offer.replaceChildren(h('p', { class: 'error' }, e.message)));
  } else draw();

  function pollWrite(id) {
    const t = setTimeout(async () => {
      try {
        const r = await api('GET', `/api/podcasts/${p.id}/episodes/${id}/chapters`);
        saved = { ...saved, ...r };
        drawStatus();
        if (r.writing || r.mp3Write?.status === 'running') pollWrite(id);
      } catch { /* stop */ }
    }, 3000);
    cleanup.push(() => clearTimeout(t));
  }

  return {
    el,
    dirty: () => isDirty,
    busy: () => uploads > 0,
    /** A new audio file was uploaded: offer the chapters in its tags. */
    audioChanged(m) {
      syncPlayer();
      audioBtn.hidden = !/mpeg/.test(m.mimeType ?? '');
      offer.replaceChildren();
      if (m.id3Chapters) {
        offer.replaceChildren(h('div', { class: 'warn-note offer' },
          `This MP3 has ${m.id3Chapters} chapter${m.id3Chapters === 1 ? '' : 's'} in it. `,
          h('button', { type: 'button', onclick: () => fromAudio(m.id, m.id3Chapters) }, 'Use them')));
      }
    },
    async save(id, opts = {}) {
      const errs = validate();
      if (errs.length) throw new Error(`Chapters: ${errs[0]}`);
      const a = audio();
      const r = await api('PUT', `/api/podcasts/${p.id}/episodes/${id}/chapters`, {
        chapters: rows.map((r2) => ({ startTime: r2.startTime, title: r2.title, url: r2.url || null, img: r2.imgRef, toc: r2.toc })),
        writeToMp3: !opts.noMp3 && !!(a?.mp3 && writeMp3.checked && rows.length),
      });
      saved = r;
      isDirty = false;
    },
  };
}

// ───────────── episodes list ─────────────

function episodeState(e) {
  if (e.status === 'draft') return h('span', { class: 'pill draft' }, 'Draft');
  if (!e.inFeed) return h('span', { class: 'pill scheduled' }, `Scheduled ${fmtDate(e.pub_date ?? e.pubDate, true)}`);
  return null;
}

const PAGE_SIZES = [10, 25, 50, 0]; // 0 = all
const pageMemory = {}; // podcastId → page, so returning from the editor lands on the same page

function savedPageSize() {
  try {
    const v = localStorage.getItem('fh.episodesPerPage');
    if (v !== null && PAGE_SIZES.includes(Number(v))) return Number(v);
  } catch { /* storage unavailable: use the default */ }
  return 10;
}
function savePageSize(n) {
  try { localStorage.setItem('fh.episodesPerPage', String(n)); } catch { /* ignore */ }
}

/** Page numbers to show: first, last, and two either side of the current one, with gaps as null. */
function pageList(current, total) {
  const keep = new Set([1, total, current - 2, current - 1, current, current + 1, current + 2].filter((n) => n >= 1 && n <= total));
  const out = [];
  let last = 0;
  for (const n of [...keep].sort((a, b) => a - b)) {
    if (n - last > 1) out.push(null);
    out.push(n);
    last = n;
  }
  return out;
}

/** A small square of the episode's own artwork (lazy-loaded; the browser shrinks it). */
function episodeThumb(e) {
  if (!e.imageUrl) return h('span', { class: 'ep-thumb empty', 'aria-hidden': 'true' });
  const img = h('img', { class: 'ep-thumb', src: e.imageUrl, alt: '', loading: 'lazy', decoding: 'async', width: 48, height: 48,
    onerror: () => img.replaceWith(h('span', { class: 'ep-thumb empty', 'aria-hidden': 'true' })) });
  return img;
}

function episodeRow(p, e, op3, thumbs) {
  const c = op3?.get(e.guid);
  return h('tr', null,
    h('td', null, h('div', { class: thumbs ? 'ep-cell' : null },
      thumbs ? episodeThumb(e) : null,
      h('div', null,
      h('a', { class: 'ep-title', href: `#/show/${p.id}/episodes/${e.id}` }, e.title || 'Untitled'),
      ' ', episodeState(e),
      h('div', { class: 'hint' }, [
        e.itunes_season ? `Season ${e.itunes_season}` : null,
        e.itunes_episode ? `Episode ${e.itunes_episode}` : null,
        e.itunes_episode_type && e.itunes_episode_type !== 'full' ? e.itunes_episode_type[0].toUpperCase() + e.itunes_episode_type.slice(1) : null,
        e.hasTranscript ? 'Transcript' : null,
        e.hasChapters ? 'Chapters' : null,
        !e.enclosure_url ? 'No audio yet' : null,
      ].filter(Boolean).join(' · '))))),
    h('td', { class: 'nowrap' }, e.status === 'draft' ? '—' : fmtDate(e.pub_date)),
    h('td', { class: 'num' }, fmtDuration(e.itunes_duration)),
    h('td', { class: 'num nowrap' }, e.enclosure_length ? fmtBytes(Number(e.enclosure_length)) : '—'),
    op3 !== undefined ? h('td', { class: 'num', title: c ? `First week ${fmtNum(c.downloads7)}, first month ${fmtNum(c.downloads30)}` : null }, op3 === null ? '' : c ? fmtNum(c.downloadsAll) : '—') : null);
}

async function tabEpisodes(p, canEdit) {
  const { episodes } = await api('GET', `/api/podcasts/${p.id}/episodes`);
  const newBtn = canEdit ? h('a', { class: 'btn primary', href: `#/show/${p.id}/episodes/new` }, 'New episode') : null;
  const live = h('div', { id: 'section-live', class: 'settings-section' }, await tabLive(p, canEdit, () => render()));
  // Something on air or coming up goes first, so Go live / End is right there.
  const liveFirst = p.live.now || p.live.upcoming;
  if (!episodes.length) {
    return h('div', null,
      liveFirst ? live : null,
      h('div', { class: 'section-head' }, h('p', { class: 'muted' }, 'No episodes yet.'), newBtn),
      h('div', { class: 'panel' },
        h('h2', null, 'Publish your first episode'),
        h('p', { class: 'muted' }, 'Upload the audio, give it a title and description, and publish it now or schedule it for later.'),
        canEdit ? h('a', { class: 'btn primary', href: `#/show/${p.id}/episodes/new` }, 'New episode') : null),
      liveFirst ? null : live);
  }

  let size = savedPageSize();
  let page = pageMemory[p.id] ?? 1;
  const tbody = h('tbody');
  const count = h('p', { class: 'muted', 'aria-live': 'polite' });
  const sizes = h('div', { class: 'page-sizes', role: 'group', 'aria-label': 'Episodes per page' });
  const pager = h('nav', { class: 'pager', 'aria-label': 'Episode pages' });
  const table = h('table', { class: 'episodes' },
    h('thead', null, h('tr', null,
      h('th', null, 'Episode'), h('th', null, 'Published'), h('th', { class: 'num' }, 'Length'), h('th', { class: 'num' }, 'Size'),
      p.op3 ? h('th', { class: 'num', title: 'All-time downloads counted by OP3' }, 'Downloads') : null)),
    tbody);
  // OP3 counts load after the list; until then the column is blank (undefined = no column at all).
  let op3 = p.op3 ? null : undefined;
  // Thumbnails only when at least one episode has its own artwork.
  const thumbs = episodes.some((e) => e.imageUrl);
  if (p.op3) op3EpisodeCounts(p).then((m) => { if (m) { op3 = m; draw(); } });

  function draw(scroll) {
    const pages = size ? Math.max(1, Math.ceil(episodes.length / size)) : 1;
    page = Math.min(Math.max(1, page), pages);
    pageMemory[p.id] = page;
    const from = size ? (page - 1) * size : 0;
    const shown = size ? episodes.slice(from, from + size) : episodes;
    tbody.replaceChildren(...shown.map((e) => episodeRow(p, e, op3, thumbs)));

    const n = episodes.length;
    count.textContent = (size && n > size ? `Showing ${from + 1}–${from + shown.length} of ${n} episodes.` : `${n} episode${n === 1 ? '' : 's'}.`) +
      ' Drafts and scheduled episodes aren’t in the feed yet.';

    sizes.replaceChildren(h('span', { class: 'hint' }, 'Per page'), ...PAGE_SIZES.map((sz) => h('button', {
      type: 'button',
      'aria-pressed': String(sz === size),
      onclick: () => {
        // Keep the first episode on screen in view when the page size changes.
        size = sz;
        page = sz ? Math.floor(from / sz) + 1 : 1;
        savePageSize(sz);
        draw();
      },
    }, sz ? String(sz) : 'All')));

    const goTo = (n2) => {
      page = n2;
      draw(true);
    };
    pager.hidden = pages <= 1;
    pager.replaceChildren(
      h('button', { type: 'button', disabled: page === 1, onclick: () => goTo(page - 1) }, '‹ Previous'),
      h('div', { class: 'pages' }, pageList(page, pages).map((n2) => n2 === null
        ? h('span', { class: 'gap', 'aria-hidden': 'true' }, '…')
        : h('button', { type: 'button', 'aria-current': n2 === page ? 'page' : null, 'aria-label': `Page ${n2}`, onclick: () => goTo(n2) }, String(n2)))),
      h('button', { type: 'button', disabled: page === pages, onclick: () => goTo(page + 1) }, 'Next ›'));
    if (scroll) table.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  draw();

  return h('div', null,
    liveFirst ? live : null,
    h('div', { class: 'section-head' }, count, newBtn),
    h('div', { class: 'list-tools' }, sizes),
    h('div', { class: 'panel', style: 'padding:0' }, h('div', { class: 'table-wrap' }, table)),
    pager,
    liveFirst ? null : live);
}

// ───────────── people (<podcast:person>) ─────────────

const roleKey = (group, role) => `${group.toLowerCase()}|${role.toLowerCase()}`;

/** Role picker grouped by the Podcast Taxonomy. Picking a role sets its group too. */
function roleSelect(taxonomy, person) {
  const sel = h('select', { 'aria-label': 'Role' });
  for (const [group, roles] of Object.entries(taxonomy)) {
    sel.append(h('optgroup', { label: group }, roles.map((r) => h('option', { value: roleKey(group, r) }, r))));
  }
  // A missing role means host; a missing group means cast (or wherever the role lives).
  const role = (person.role ?? 'host').toLowerCase();
  let group = person.group?.toLowerCase();
  if (!group) group = Object.entries(taxonomy).find(([, rs]) => rs.some((r) => r.toLowerCase() === role))?.[0].toLowerCase() ?? 'cast';
  const key = `${group}|${role}`;
  if (![...sel.options].some((o) => o.value === key)) {
    sel.prepend(h('option', { value: key }, `${person.role ?? 'host'} (${person.group ?? 'cast'})`));
  }
  sel.value = key;
  return sel;
}

/**
 * Editable list of people: name, role, photo, link; reorder and remove.
 * `list` is changed in place; onChange is called after every edit.
 */
function peopleEditor({ podcastId, taxonomy, list, onChange, onUpload }) {
  const wrap = h('div', { class: 'people' });
  const rows = h('div', { class: 'people-list' });
  const changed = () => onChange?.();

  function draw() {
    rows.replaceChildren(...list.map((person, i) => {
      const name = h('input', { type: 'text', value: person.name, placeholder: 'Name', 'aria-label': 'Name', maxlength: 128, required: true });
      name.addEventListener('input', () => { person.name = name.value; changed(); });
      const role = roleSelect(taxonomy, person);
      role.addEventListener('change', () => {
        const [g, r] = role.value.split('|');
        person.group = g;
        person.role = r;
        changed();
      });
      const href = h('input', { type: 'url', value: person.href ?? '', placeholder: 'Link (website or profile)', 'aria-label': 'Link' });
      href.addEventListener('input', () => { person.href = href.value || null; changed(); });

      const photo = uploader({
        podcastId,
        kind: 'image',
        accept: '.jpg,.jpeg,.png,.webp,image/*',
        label: person.img ? 'Change photo' : 'Add photo',
        onDone: (m) => {
          person.img = m.url;
          person.imgRef = { mediaId: m.id };
          onUpload?.(m);
          changed();
          draw();
        },
      });
      const move = (d) => {
        list.splice(i + d, 0, list.splice(i, 1)[0]);
        changed();
        draw();
      };
      return h('div', { class: 'person' },
        artImg(person.img, person.name || '?', 'avatar'),
        h('div', { class: 'person-fields' }, name, role, href),
        h('div', { class: 'person-actions' },
          photo.button,
          person.img ? h('button', { type: 'button', class: 'quiet', onclick: () => { person.img = null; person.imgRef = null; changed(); draw(); } }, 'Remove photo') : null,
          h('button', { type: 'button', class: 'quiet', 'aria-label': `Move ${person.name || 'person'} up`, disabled: i === 0, onclick: () => move(-1) }, '↑'),
          h('button', { type: 'button', class: 'quiet', 'aria-label': `Move ${person.name || 'person'} down`, disabled: i === list.length - 1, onclick: () => move(1) }, '↓'),
          h('button', { type: 'button', class: 'quiet danger', onclick: () => { list.splice(i, 1); changed(); draw(); } }, 'Remove')),
        photo.el);
    }));
    if (!list.length) rows.append(h('p', { class: 'hint' }, 'No one listed yet.'));
  }
  draw();
  const add = h('button', {
    type: 'button',
    onclick: () => {
      list.push({ name: '', role: 'host', group: 'cast', img: null, imgRef: null, href: null });
      changed();
      draw();
      rows.querySelector('.person:last-child input')?.focus();
    },
  }, 'Add person');
  wrap.append(rows, h('div', { class: 'actions', style: 'margin-top:8px' }, add));
  return { el: wrap, redraw: draw };
}

/** People as the editor holds them → what the API takes. Existing photos are sent by address. */
const peoplePayload = (list) => list.map((p) => ({
  name: p.name, role: p.role, group: p.group, href: p.href || null, img: p.imgRef ?? (p.img ? { url: p.img } : null),
}));
const editablePeople = (people) => people.map((p) => ({ ...p, imgRef: null }));

function peopleSummary(people) {
  if (!people.length) return h('p', { class: 'hint' }, 'The show has no people listed. Add them on the Show details tab.');
  return h('ul', { class: 'people-chips' }, people.map((p) =>
    h('li', null, artImg(p.img, p.name, 'avatar'), h('span', null, h('b', null, p.name), h('small', null, p.role ?? 'host')))));
}

// ───────────── locations (<podcast:location>) ─────────────

const REL_TEXT = { subject: 'What it’s about', creator: 'Where it was made' };

/**
 * Locations list with an OpenStreetMap lookup that fills in coordinates, the OSM ID and country.
 * `list` is changed in place.
 */
function locationsEditor({ list, onChange, defaultRel }) {
  const changed = () => onChange?.();
  const rows = h('div', { class: 'locations-list' });
  const q = h('input', { type: 'search', placeholder: 'Search for a place, e.g. Johns Creek, GA', 'aria-label': 'Search for a place' });
  const find = h('button', { type: 'button' }, 'Look up');
  const results = h('ul', { class: 'place-results', hidden: true });
  const err = formError();

  async function search() {
    if (!q.value.trim()) return q.focus();
    err.hidden = true;
    find.disabled = true;
    find.textContent = 'Looking…';
    try {
      const { places } = await api('GET', `/api/places?q=${encodeURIComponent(q.value)}`);
      results.replaceChildren(...(places.length ? places.map((pl) => h('li', null, h('button', {
        type: 'button',
        class: 'quiet',
        onclick: () => {
          list.push({ name: pl.name, rel: defaultRel, geo: pl.geo, osm: pl.osm, country: pl.country });
          results.hidden = true;
          q.value = '';
          changed();
          draw();
        },
      }, h('b', null, pl.name), h('span', { class: 'hint' }, pl.label)))) : [h('li', { class: 'hint' }, 'Nothing found. Try adding the city or country.')]));
      results.hidden = false;
    } catch (e) {
      showError(err, e);
    } finally {
      find.disabled = false;
      find.textContent = 'Look up';
    }
  }
  find.addEventListener('click', search);
  q.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault(); // don't submit the whole form
      search();
    }
  });

  function draw() {
    rows.replaceChildren(...list.map((loc, i) => {
      const input = (key, attrs) => {
        const el = h('input', { type: 'text', value: loc[key] ?? '', ...attrs });
        el.addEventListener('input', () => { loc[key] = el.value.trim() || null; if (key === 'name') loc.name = el.value; changed(); });
        return el;
      };
      const rel = h('select', { 'aria-label': 'Type' }, Object.entries(REL_TEXT).map(([v, t]) => h('option', { value: v }, t)));
      rel.value = loc.rel ?? 'subject';
      rel.addEventListener('change', () => { loc.rel = rel.value; changed(); });
      const [lat, lon] = /^geo:(-?[\d.]+),(-?[\d.]+)/i.exec(loc.geo ?? '')?.slice(1) ?? [];
      return h('div', { class: 'location' },
        h('div', { class: 'location-main' },
          input('name', { placeholder: 'Place name, as listeners should see it', 'aria-label': 'Place name', maxlength: 128 }),
          rel,
          h('button', { type: 'button', class: 'quiet danger', onclick: () => { list.splice(i, 1); changed(); draw(); } }, 'Remove')),
        h('div', { class: 'location-codes' },
          h('label', null, 'Coordinates', input('geo', { placeholder: 'geo:34.0289,-84.1986' })),
          h('label', null, 'OpenStreetMap ID', input('osm', { placeholder: 'R119557' })),
          h('label', null, 'Country', input('country', { placeholder: 'US', maxlength: 2 })),
          lat ? h('a', { href: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=13/${lat}/${lon}`, target: '_blank', rel: 'noopener' }, 'View map') : null));
    }));
    if (!list.length) rows.append(h('p', { class: 'hint' }, 'No locations.'));
  }
  draw();
  const add = h('button', { type: 'button', class: 'quiet', onclick: () => { list.push({ name: '', rel: defaultRel, geo: null, osm: null, country: null }); changed(); draw(); rows.querySelector('.location:last-child input')?.focus(); } }, 'Add one by hand');
  return h('div', { class: 'locations' },
    h('div', { class: 'place-search' }, q, find),
    err, results, rows,
    h('div', { class: 'actions', style: 'margin-top:4px' }, add));
}

const locationsPayload = (list) => {
  if (list.some((l) => !l.name?.trim())) throw new Error('Every location needs a name.');
  return list.map((l) => ({ name: l.name, rel: l.rel, geo: l.geo, osm: l.osm, country: l.country }));
};

// ───────────── Podcasting 2.0 tag forms ─────────────

/** A small list editor: rows built by makeRow(item, index, redraw); add() returns a new item. */
function rowList({ list, makeRow, addLabel, add, empty, onChange }) {
  const rows = h('div', { class: 'tag-rows' });
  const changed = () => onChange?.();
  function draw() {
    rows.replaceChildren(...list.map((item, i) => {
      const remove = h('button', { type: 'button', class: 'quiet danger', onclick: () => { list.splice(i, 1); changed(); draw(); } }, 'Remove');
      return h('div', { class: 'tag-row' }, makeRow(item, i, changed, draw), h('div', { class: 'tag-row-end' }, remove));
    }));
    if (!list.length && empty) rows.append(h('p', { class: 'hint' }, empty));
  }
  draw();
  const addBtn = add ? h('button', { type: 'button', onclick: () => { list.push(add()); changed(); draw(); rows.querySelector('.tag-row:last-child input')?.focus(); } }, addLabel) : null;
  return { el: h('div', null, rows, addBtn ? h('div', { class: 'actions', style: 'margin-top:8px' }, addBtn) : null), redraw: draw };
}

const bound = (obj, key, attrs = {}) => {
  const el = h('input', { type: 'text', value: obj[key] ?? '', ...attrs });
  el.addEventListener('input', () => { obj[key] = el.value; el.dispatchEvent(new CustomEvent('fieldchange', { bubbles: true })); });
  return el;
};

// ── Value for value (podcast:value) ──

const sats = (btc) => {
  const n = Number(btc);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1e8) : null;
};

function valueEditor({ blocks, onChange }) {
  const wrap = h('div', { class: 'value-editor' });
  const changed = () => onChange?.();
  wrap.addEventListener('fieldchange', changed);

  function draw() {
    wrap.replaceChildren(...blocks.map((b, bi) => {
      const method = h('select', { 'aria-label': 'Payment method' },
        h('option', { value: 'keysend' }, 'Keysend (node and Lightning addresses)'),
        h('option', { value: 'lnaddress' }, 'Lightning address'));
      if (![...method.options].some((o) => o.value === b.method)) method.prepend(h('option', { value: b.method }, b.method));
      method.value = b.method;
      method.addEventListener('change', () => { b.method = method.value; changed(); });
      const suggested = bound(b, 'suggested', { inputmode: 'decimal', placeholder: '0.00000005000', 'aria-label': 'Suggested amount' });
      const satsNote = h('p', { class: 'hint' });
      const noteSats = () => { const s = sats(b.suggested); satsNote.textContent = s ? `About ${s.toLocaleString()} sats per payment.` : 'Optional. In bitcoin: 0.00000005 is 5 sats.'; };
      suggested.addEventListener('input', noteSats);
      noteSats();

      const total = h('p', { class: 'hint value-total' });
      const pctCells = [];
      const updatePct = () => {
        const sum = b.recipients.reduce((t, r) => t + (Number(r.split) || 0), 0);
        b.recipients.forEach((r, i) => { if (pctCells[i]) pctCells[i].textContent = sum ? `${Math.round(((Number(r.split) || 0) / sum) * 1000) / 10}%` : '—'; });
        total.textContent = `Splits are shares: each recipient gets their split ÷ ${sum || 0} of every payment.`;
      };
      const recipients = rowList({
        list: b.recipients,
        addLabel: 'Add recipient',
        add: () => ({ name: '', type: 'lnaddress', address: '', split: 0, fee: false, customKey: null, customValue: null }),
        onChange: () => { changed(); updatePct(); },
        empty: 'No recipients yet. Add the people who should receive payments.',
        makeRow: (r, i, rowChanged, redraw) => {
          const type = h('select', { 'aria-label': 'Address type' }, h('option', { value: 'lnaddress' }, 'Lightning address'), h('option', { value: 'node' }, 'Node pubkey'));
          if (![...type.options].some((o) => o.value === r.type)) type.prepend(h('option', { value: r.type }, r.type));
          type.value = r.type;
          const address = bound(r, 'address', { placeholder: r.type === 'node' ? '03ae9f91a0cb8ff43840e3c322c4c61f…' : 'name@getalby.com', 'aria-label': 'Address' });
          type.addEventListener('change', () => { r.type = type.value; address.placeholder = r.type === 'node' ? '03ae9f91a0cb8ff43840e3c322c4c61f…' : 'name@getalby.com'; rowChanged(); });
          const split = h('input', { type: 'text', inputmode: 'numeric', value: r.split ?? '', 'aria-label': 'Split (shares)', class: 'short' });
          split.addEventListener('input', () => { r.split = split.value === '' ? '' : Number(split.value); rowChanged(); });
          const pct = h('span', { class: 'pct' });
          pctCells[i] = pct;
          const fee = h('input', { type: 'checkbox', checked: r.fee });
          fee.addEventListener('change', () => { r.fee = fee.checked; rowChanged(); });
          const more = h('details', { class: 'more', open: r.customKey || r.customValue ? true : null }, h('summary', null, 'Custom record'),
            h('div', { class: 'row' },
              h('div', { class: 'field' }, h('label', null, 'Custom key'), bound(r, 'customKey', { placeholder: '696969' })),
              h('div', { class: 'field' }, h('label', null, 'Custom value'), bound(r, 'customValue', { placeholder: 'Optional' }))),
            h('p', { class: 'hint' }, 'Only if the recipient’s wallet asks for one (some node and Lightning address setups do).'));
          return h('div', { class: 'recipient' },
            h('div', { class: 'recipient-main' }, bound(r, 'name', { placeholder: 'Name', 'aria-label': 'Name' }), type, address,
              h('label', { class: 'split' }, split, pct), h('label', { class: 'check small' }, fee, 'Fee')),
            more);
        },
      });
      updatePct();

      const other = h('textarea', { class: 'code', rows: 3, spellcheck: 'false' }, b.other ?? '');
      other.addEventListener('input', () => { b.other = other.value; changed(); });
      return h('div', { class: 'value-block' },
        blocks.length > 1 ? h('h3', { class: 'sub' }, `Value block ${bi + 1}`) : null,
        h('div', { class: 'row' }, field('Method', method), h('div', { class: 'field' }, h('label', null, 'Suggested amount (BTC)'), suggested, satsNote)),
        h('h3', { class: 'sub' }, 'Recipients'),
        recipients.el,
        total,
        h('details', { class: 'more', open: b.other ? true : null }, h('summary', null, 'Time splits and other tags in this block'),
          h('div', { class: 'field', style: 'margin-top:8px' }, other,
            h('p', { class: 'hint' }, 'Advanced, as XML. For example a ', h('code', { class: 'inline' }, '<podcast:valueTimeSplit>'), ' that sends part of the payments to a song or guest during part of the episode.'))),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'quiet danger', onclick: () => { if (!confirm('Remove this value block and all its recipients?')) return; blocks.splice(bi, 1); changed(); draw(); } }, 'Remove value block')));
    }));
    if (!blocks.length) {
      wrap.append(h('p', { class: 'hint' }, 'Not set up. Listeners using Podcasting 2.0 apps can stream sats to you while they listen.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => { blocks.push(blankValue()); changed(); draw(); } }, 'Set up value for value')));
    }
  }
  draw();
  return { el: wrap, redraw: draw };
}

const blankValue = () => ({ type: 'lightning', method: 'keysend', suggested: '0.00000005000', recipients: [{ name: '', type: 'lnaddress', address: '', split: 100, fee: false, customKey: null, customValue: null }], other: '' });
const copyValue = (blocks) => JSON.parse(JSON.stringify(blocks));
const valuePayload = (blocks) => blocks.map((b) => ({
  type: b.type, method: b.method, suggested: b.suggested || null, other: b.other || '',
  recipients: b.recipients.map((r) => ({ name: r.name || null, type: r.type, address: (r.address || '').trim(), split: r.split === '' ? null : Number(r.split), fee: !!r.fee, customKey: r.customKey || null, customValue: r.customValue || null })),
}));

function valueSummary(blocks) {
  if (!blocks.length) return h('p', { class: 'hint' }, 'The show has no value split set up. Add one on the Show details tab.');
  return h('ul', { class: 'plain-list' }, blocks.flatMap((b) => b.recipients.map((r) => {
    const sum = b.recipients.reduce((t, x) => t + (Number(x.split) || 0), 0);
    return h('li', null, h('b', null, r.name || r.address), h('span', { class: 'hint' }, ` · ${sum ? Math.round((r.split / sum) * 1000) / 10 : 0}%${r.fee ? ' (fee)' : ''}`));
  })));
}

// ── Funding ──

function fundingEditor({ list, onChange }) {
  return rowList({
    list, onChange, addLabel: 'Add a support link', empty: 'No support links.',
    add: () => ({ url: '', label: '' }),
    makeRow: (f, i, changed) => {
      const label = bound(f, 'label', { placeholder: 'Support the show', maxlength: 128, 'aria-label': 'Link text' });
      const url = bound(f, 'url', { type: 'url', placeholder: 'https://…', 'aria-label': 'Link address' });
      [label, url].forEach((el) => el.addEventListener('input', changed));
      return h('div', { class: 'pair' }, label, url);
    },
  });
}

// ── Recommended shows (podcast:podroll) ──

function podrollEditor({ list, onChange }) {
  const changed = () => onChange?.();
  const url = h('input', { type: 'url', placeholder: 'Paste a show’s feed address', 'aria-label': 'Feed address of a show to recommend' });
  const find = h('button', { type: 'button' }, 'Add show');
  const err = formError();
  const rows = rowList({
    list, onChange, empty: 'No recommended shows.',
    makeRow: (r) => h('div', { class: 'remote' },
      h('b', null, r.title || r.feedUrl || `Show ${r.feedGuid}`),
      h('div', { class: 'hint' }, [r.title && r.feedUrl ? r.feedUrl : null, r.title || r.feedUrl ? `GUID ${r.feedGuid}` : 'No feed address saved, so its name can’t be shown'].filter(Boolean).join(' · '))),
  });
  // Show names for saved entries that have a feed address (titles aren't stored in the feed).
  (async () => {
    let found = false;
    for (const r of list.filter((x) => x.feedUrl && !x.title).slice(0, 20)) {
      try {
        r.title = (await api('GET', `/api/feed-lookup?url=${encodeURIComponent(r.feedUrl)}`)).show.title;
        found = true;
      } catch { /* leave the address showing */ }
    }
    if (found) rows.redraw();
  })();
  async function add() {
    if (!url.value.trim()) return url.focus();
    err.hidden = true;
    find.disabled = true;
    find.textContent = 'Looking…';
    try {
      const { show } = await api('GET', `/api/feed-lookup?url=${encodeURIComponent(url.value.trim())}`);
      if (list.some((x) => x.feedGuid === show.feedGuid)) throw new Error(`${show.title ?? 'That show'} is already on the list.`);
      list.push({ feedGuid: show.feedGuid, feedUrl: show.feedUrl, title: show.title, medium: null });
      url.value = '';
      changed();
      rows.redraw();
      toast(`Added ${show.title ?? 'the show'}`);
    } catch (e) {
      showError(err, e);
    } finally {
      find.disabled = false;
      find.textContent = 'Add show';
    }
  }
  find.addEventListener('click', add);
  url.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } });
  const guid = h('input', { type: 'text', placeholder: 'Podcast GUID', 'aria-label': 'Podcast GUID' });
  const manual = h('details', { class: 'more' }, h('summary', null, 'Add by GUID instead'),
    h('div', { class: 'place-search', style: 'margin-top:8px' }, guid, h('button', {
      type: 'button',
      onclick: () => { if (!guid.value.trim()) return guid.focus(); list.push({ feedGuid: guid.value.trim(), feedUrl: null, title: null, medium: null }); guid.value = ''; changed(); rows.redraw(); },
    }, 'Add')));
  return { el: h('div', null, h('div', { class: 'place-search' }, url, find), err, h('div', { style: 'margin-top:12px' }, rows.el), manual) };
}
const podrollPayload = (list) => list.map((r) => ({ feedGuid: r.feedGuid, feedUrl: r.feedUrl || null, medium: r.medium || null }));

// ── Publishing schedule (podcast:updateFrequency) ──

const SCHEDULES = [
  ['', 'Not set'], ['FREQ=DAILY', 'Daily'], ['FREQ=WEEKLY', 'Weekly'], ['FREQ=WEEKLY;INTERVAL=2', 'Every two weeks'],
  ['FREQ=MONTHLY', 'Monthly'], ['FREQ=MONTHLY;INTERVAL=2', 'Every two months'], ['custom', 'Custom rule'],
];

function scheduleEditor({ value, onChange }) {
  const v = value ? { ...value } : { label: '', rrule: null, dtstart: null, complete: false };
  const changed = () => onChange?.();
  const preset = h('select', { 'aria-label': 'How often new episodes come out' }, SCHEDULES.map(([r, t]) => h('option', { value: r }, t)));
  preset.value = !v.rrule ? '' : SCHEDULES.some(([r]) => r === v.rrule) ? v.rrule : 'custom';
  const label = bound(v, 'label', { placeholder: 'Shown in some apps, e.g. Every other Monday', maxlength: 128 });
  const rule = bound(v, 'rrule', { placeholder: 'FREQ=WEEKLY;BYDAY=MO', class: 'code-input' });
  const start = h('input', { type: 'date', value: v.dtstart ? String(v.dtstart).slice(0, 10) : '' });
  const complete = h('input', { type: 'checkbox', checked: v.complete });
  const ruleField = field('Rule (iCalendar RRULE)', rule, 'For example FREQ=WEEKLY;BYDAY=MO,TH for Mondays and Thursdays.');
  const sync = () => { ruleField.hidden = preset.value !== 'custom'; };
  preset.addEventListener('change', () => {
    if (preset.value !== 'custom') {
      v.rrule = preset.value || null;
      const name = SCHEDULES.find(([r]) => r === preset.value)?.[1];
      if (preset.value && (!v.label || SCHEDULES.some(([, t]) => t === v.label))) { v.label = name; label.value = name; }
    }
    sync();
    changed();
  });
  [label, rule].forEach((el) => el.addEventListener('input', changed));
  start.addEventListener('change', () => { v.dtstart = start.value || null; changed(); });
  complete.addEventListener('change', () => { v.complete = complete.checked; changed(); });
  sync();
  return {
    el: h('div', null,
      h('div', { class: 'row' }, field('How often', preset), field('Description', label)),
      ruleField,
      h('div', { class: 'row' }, field('Starting (optional)', start, 'For a show returning from a break, or a limited series.'),
        h('div', { class: 'field' }, h('label', { class: 'check' }, complete, 'No more episodes are planned')))),
    get: () => (!v.rrule && !v.label && !v.complete ? null : { label: v.label || null, rrule: preset.value === 'custom' ? v.rrule : (preset.value || null), dtstart: v.dtstart, complete: !!v.complete }),
  };
}

// ── License ──

const LICENSES = [
  ['', 'Not set'],
  ['cc-by-4.0', 'CC BY 4.0: credit me'],
  ['cc-by-sa-4.0', 'CC BY-SA 4.0: credit me, share alike'],
  ['cc-by-nd-4.0', 'CC BY-ND 4.0: credit me, no changes'],
  ['cc-by-nc-4.0', 'CC BY-NC 4.0: credit me, non-commercial'],
  ['cc-by-nc-sa-4.0', 'CC BY-NC-SA 4.0: credit me, non-commercial, share alike'],
  ['cc-by-nc-nd-4.0', 'CC BY-NC-ND 4.0: credit me, non-commercial, no changes'],
  ['cc0-1.0', 'CC0 1.0: public domain'],
  ['custom', 'Another license'],
];

function licenseEditor({ value, onChange, inherit }) {
  const v = value ? { ...value } : { identifier: '', url: null };
  const select = h('select', { 'aria-label': 'License' }, LICENSES.map(([id, t]) => h('option', { value: id }, id === '' && inherit ? 'Same as the show' : t)));
  const known = LICENSES.find(([id]) => id && id !== 'custom' && id === (v.identifier || '').toLowerCase());
  select.value = !v.identifier ? '' : known ? known[0] : 'custom';
  const name = bound(v, 'identifier', { placeholder: 'my-podcast-license-v1', maxlength: 128 });
  const url = bound(v, 'url', { type: 'url', placeholder: 'https://example.com/license.pdf' });
  const custom = h('div', { class: 'row' }, field('License name', name), field('Link to the license', url, 'Required for a license that isn’t on the list.'));
  const sync = () => { custom.hidden = select.value !== 'custom'; };
  select.addEventListener('change', () => {
    if (select.value !== 'custom') { v.identifier = select.value; v.url = null; }
    else if (known) { v.identifier = ''; name.value = ''; }
    sync();
    onChange?.();
  });
  [name, url].forEach((el) => el.addEventListener('input', () => onChange?.()));
  sync();
  return {
    el: h('div', null, field('License', select, 'How others may reuse your episodes.'), custom),
    get: () => {
      if (!select.value) return null;
      if (select.value === 'custom') return v.identifier ? { identifier: v.identifier, url: v.url || null } : null;
      // Unchanged: keep exactly what was stored (e.g. its original capitalisation and link).
      if (value && (value.identifier || '').toLowerCase() === select.value) return { identifier: value.identifier, url: value.url };
      return { identifier: select.value, url: null };
    },
  };
}

// ── Text records (podcast:txt) ──

function txtEditor({ list, onChange }) {
  return rowList({
    list, onChange, addLabel: 'Add text record', empty: 'None.',
    add: () => ({ purpose: '', value: '' }),
    makeRow: (t, i, changed) => {
      const purpose = bound(t, 'purpose', { placeholder: 'Purpose, e.g. verify', maxlength: 128, 'aria-label': 'Purpose', class: 'short-wide' });
      const value = bound(t, 'value', { placeholder: 'Value', maxlength: 4000, 'aria-label': 'Value' });
      [purpose, value].forEach((el) => el.addEventListener('input', changed));
      return h('div', { class: 'pair' }, purpose, value);
    },
  });
}
const txtPayload = (list) => list.map((t) => ({ purpose: t.purpose || null, value: t.value }));

// ───────────── episode editor ─────────────

const TRANSCRIPT_TYPES = [
  ['text/vtt', 'WebVTT (.vtt)'], ['application/x-subrip', 'SubRip (.srt)'], ['text/html', 'HTML'],
  ['application/json', 'JSON'], ['text/plain', 'Plain text'],
];

let epTab = 'details';
let epTabFor = null;

async function viewEpisode(p, canEdit, episodeId) {
  const flash = state.flash;
  state.flash = null;
  const isNew = episodeId === 'new';
  const epNew = isNew
    ? { status: 'draft', inFeed: false, title: '', description: '', link: null, enclosure: null, duration: null, season: null, episode: null,
        episodeType: 'full', explicit: null, imageUrl: null, block: false, transcripts: [], chapters: null, people: [], locations: [],
        value: [], funding: [], license: null, txt: [], otherTags: '', itunesTitle: null }
    : null;
  const epResp = isNew ? null : await api('GET', `/api/podcasts/${p.id}/episodes/${episodeId}`);
  const ep = epNew ?? epResp.episode;
  let processing = epResp?.processing ?? null;
  const showInfo = await api('GET', `/api/podcasts/${p.id}/details`);
  // Auphonic processing for this show (editors only).
  const auph = canEdit ? await api('GET', `/api/podcasts/${p.id}/auphonic`).catch(() => null) : null;
  const isLocal = auph?.settings?.provider === 'local';
  const who = isLocal ? 'this server' : 'Auphonic';
  const auphOn = !!(auph?.settings?.enabled && (isLocal ? auph.local?.available : auph.configured && auph.settings.preset));
  const LOCAL_PRESETS = { loudness: 'Loudness only', voice: 'Voice clean', studio: 'Studio voice', custom: 'Custom' };

  const unsaved = new Set(); // uploads not yet saved into the episode
  let dirty = false;
  const markDirty = () => (dirty = true);
  const onUnload = (ev) => {
    if (!dirty) return;
    ev.preventDefault();
    ev.returnValue = '';
  };
  window.addEventListener('beforeunload', onUnload);
  cleanup.push(() => {
    window.removeEventListener('beforeunload', onUnload);
    for (const id of unsaved) api('DELETE', `/api/podcasts/${p.id}/media/${id}`).catch(() => {});
  });

  // ── Audio ──
  let enclosure = null; // what to send: undefined = unchanged
  let enclosureChanged = false;
  const audioSlot = h('div');
  const duration = h('input', { type: 'text', inputmode: 'numeric', value: ep.duration != null ? fmtDuration(ep.duration) : '', placeholder: '45:30', pattern: '[0-9:.]*' });
  const linkUrl = h('input', { type: 'url', placeholder: 'https://cdn.example.com/episode-12.mp3' });
  const linkType = h('select', null, [['audio/mpeg', 'MP3'], ['audio/x-m4a', 'M4A / AAC'], ['video/mp4', 'MP4 video']].map(([v, t]) => h('option', { value: v }, t)));
  const linkLength = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Size in bytes (optional)' });
  let current = ep.enclosure ? { url: ep.enclosure.url, name: ep.enclosure.name, bytes: ep.enclosure.length, type: ep.enclosure.type, duration: ep.duration } : null;

  const drop = h('div', { class: 'dropzone' });
  const up = uploader({
    podcastId: p.id,
    kind: undefined,
    accept: '.mp3,.m4a,.aac,.mp4,.m4v,.mov,.ogg,.opus,.wav,.flac,audio/*,video/*',
    label: current ? 'Replace audio' : 'Choose audio file',
    primary: !current,
    dropTarget: drop,
    onStart: markDirty,
    onDone: (m) => {
      if (m.kind !== 'audio' && m.kind !== 'video') return toast('That isn’t an audio or video file');
      unsaved.add(m.id);
      enclosure = { mediaId: m.id };
      enclosureChanged = true;
      current = { url: m.url, name: m.name, bytes: m.bytes, type: m.mimeType, duration: m.duration };
      if (m.duration) duration.value = fmtDuration(m.duration);
      drawAudio();
      toast('Audio uploaded');
      chEd.audioChanged(m);
      if (auphOn && m.kind === 'audio') {
        processNew = true;
        processCb.checked = true;
        drawProcess();
        drawMode();
      }
    },
  });
  const useLink = h('details', { class: 'use-link' }, h('summary', null, 'Use a file hosted somewhere else'),
    h('div', { class: 'row', style: 'margin-top:12px' },
      h('div', { class: 'field', style: 'flex:3 1 280px' }, h('label', null, 'Address of the audio file'), linkUrl),
      field('Type', linkType), field('Size', linkLength)),
    h('div', { class: 'actions', style: 'margin-top:0' }, h('button', {
      type: 'button',
      onclick: () => {
        if (!linkUrl.value) return linkUrl.focus();
        enclosure = { url: linkUrl.value, type: linkType.value, length: linkLength.value ? Number(linkLength.value) : null };
        enclosureChanged = true;
        current = { url: linkUrl.value, name: null, bytes: enclosure.length, type: linkType.value, duration: null };
        markDirty();
        drawAudio();
      },
    }, 'Use this address')));

  function drawAudio() {
    up.button.textContent = current ? 'Replace audio' : 'Choose audio file';
    up.button.className = current ? '' : 'primary';
    if (current) {
      const player = /^https?:/.test(current.url) ? h('audio', { controls: true, preload: 'none', src: current.url }) : null;
      drop.replaceChildren(h('div', { class: 'file-row' },
        h('div', { class: 'file-icon', 'aria-hidden': 'true' }, (current.type ?? 'audio/').startsWith('video/') ? 'VID' : 'AUD'),
        h('div', null,
          h('b', null, fileLabel(current.url, current.name)),
          h('div', { class: 'hint' }, [current.bytes ? fmtBytes(current.bytes) : null, current.duration ? fmtDuration(current.duration) : null, current.type].filter(Boolean).join(' · ')))),
      player, h('div', { class: 'actions' }, up.button, h('span', { class: 'hint' }, 'or drop a new file here')));
    } else {
      drop.replaceChildren(h('p', { class: 'drop-text' }, 'Drop the episode’s audio here'),
        h('p', { class: 'hint' }, 'MP3 or M4A recommended. Large files are fine: uploads continue if the connection drops.'),
        h('div', { class: 'actions', style: 'justify-content:center' }, up.button));
    }
  }
  drawAudio();
  audioSlot.append(drop, up.el, useLink);

  // ── Auphonic processing ──
  let processNew = false; // a new upload waiting to be sent
  const processCb = h('input', { type: 'checkbox', checked: true, onchange: () => { drawMode(); drawProcess(); } });
  const procChapters = h('select', null,
    h('option', { value: 'ours' }, 'From the chapter editor below'),
    h('option', { value: 'auphonic' }, 'Let Auphonic create them'));
  procChapters.value = auph?.settings?.chapters ?? 'ours';
  const procNotes = h('input', { type: 'checkbox', checked: !!auph?.settings?.shownotes });
  const processBox = h('div', { class: 'process-box' });
  const willProcess = () => (processNew && processCb.checked) || (processing && ['starting', 'processing', 'importing'].includes(processing.status));
  function drawProcess() {
    const running = processing && ['starting', 'processing', 'importing'].includes(processing.status);
    const parts = [];
    if (processNew) {
      parts.push(h('label', { class: 'check' }, processCb, h('span', null,
        isLocal ? `Process the audio on this server before publishing (${LOCAL_PRESETS[auph.settings.localPreset]})` : `Process with Auphonic before publishing (preset: ${auph.settings.presetName})`,
        h('span', { class: 'hint' }, !isLocal && auph.settings.transcripts ? ' Transcripts are made too.' : ''))));
      if (processCb.checked && !isLocal) {
        parts.push(h('div', { class: 'process-options' },
          h('div', { class: 'row' }, field('Chapters', procChapters, 'Auphonic’s chapters replace the ones in the editor.')),
          h('label', { class: 'check' }, procNotes, 'Let Auphonic write show notes'),
          h('p', { class: 'hint', style: 'margin-top:0' }, 'They fill an empty description. If you’ve written one, they’re offered here when processing finishes.')));
      }
    }
    if (processing) {
      const local = processing.provider === 'local';
      const lufs = (n) => (typeof n === 'number' ? n.toFixed(1) : null);
      const loud = local && processing.result && lufs(processing.result.outputLufs) ? ` Loudness ${lufs(processing.result.inputLufs)} → ${lufs(processing.result.outputLufs)} LUFS.` : '';
      const stage = local ? (processing.status === 'starting' ? 'waiting its turn' : `${processing.stage ?? 'working'}${processing.progress ? ` ${processing.progress}%` : ''}`) : processing.stage;
      parts.push(h('p', { class: 'hint' },
        running ? h('span', { class: 'light warn' }, `Processing ${local ? 'on this server' : 'with Auphonic'}${stage ? ` (${stage})` : ''}…${processing.publishWhenDone ? ' It publishes when finished.' : ''}`)
          : processing.status === 'done' ? h('span', { class: 'light on' }, `Processed ${local ? 'on this server' : 'with Auphonic'} ${fmtDate(processing.finishedAt, true)}.${loud}${local && processing.result?.cover ? ' Artwork added.' : ''}`)
            : h('span', { class: 'light bad' }, `${local ? 'Audio' : 'Auphonic'} processing didn’t finish: ${processing.error}`)));
    }
    const notes = processing?.status === 'done' && processing.shownotes && !processing.shownotesApplied ? processing.shownotes : null;
    if (notes && (notes.long || notes.brief)) {
      const preview = h('div', { class: 'shownotes-preview' });
      preview.innerHTML = notes.long ?? `<p>${notes.brief.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</p>`;
      parts.push(h('div', { class: 'shownotes-offer' },
        h('b', null, 'Show notes from Auphonic'), preview,
        canEdit ? h('div', { class: 'actions', style: 'margin-top:4px' }, h('button', {
          type: 'button',
          onclick: async () => {
            if (dirty && !confirm('Replace the description with Auphonic’s show notes? Your other unsaved changes stay in the form.')) return;
            try {
              const r = await api('POST', `/api/podcasts/${p.id}/episodes/${ep.id}/process/use-shownotes`, {});
              processing = r.processing;
              desc.value = notes.long ?? notes.brief;
              drawProcess();
              toast('Description replaced with Auphonic’s show notes');
            } catch (e) {
              toast(e.message);
            }
          },
        }, 'Use as the description')) : null));
    }
    if (!isNew && !running && !processNew && processing?.originalDeletedAt && !processing.hasOriginal) {
      parts.push(h('p', { class: 'hint' }, `The original upload was deleted on ${new Date(processing.originalDeletedAt).toLocaleDateString()} to free up storage, so Reprocess isn’t available. Upload the audio again to process it.`));
    } else if (!isNew && auphOn && !running && !processNew && (ep.enclosure || processing?.hasOriginal)) {
      parts.push(h('div', { class: 'actions', style: 'margin-top:4px' }, h('button', {
        type: 'button',
        onclick: async () => {
          if (!confirm(isLocal ? 'Process this episode’s original audio on this server again? The current audio stays until the new file is ready.' : 'Process this episode’s original audio with Auphonic again? It uses Auphonic credits. The current audio stays until the new file is ready.')) return;
          try {
            const r = await api('POST', `/api/podcasts/${p.id}/episodes/${ep.id}/process`, { reprocess: true });
            processing = r.processing;
            drawProcess();
            pollProcess();
            toast(isLocal ? 'Queued' : 'Sent to Auphonic');
          } catch (e) {
            toast(e.message);
          }
        },
      }, `Reprocess ${isLocal ? 'on this server' : 'with Auphonic'}`)));
    }
    processBox.replaceChildren(...parts);
  }
  function pollProcess() {
    const t = setTimeout(async () => {
      try {
        const r = await api('GET', `/api/podcasts/${p.id}/episodes/${ep.id}/process`);
        processing = r.processing;
        if (processing && ['starting', 'processing', 'importing'].includes(processing.status)) return pollProcess();
        if (processing?.status === 'done' && !dirty) return render(); // shows the new audio and transcripts
        drawProcess();
        drawMode();
      } catch { /* stop */ }
    }, 5000);
    cleanup.push(() => clearTimeout(t));
  }
  if (auphOn || processing) drawProcess();
  if (processing && ['starting', 'processing', 'importing'].includes(processing.status)) pollProcess();
  audioSlot.append(processBox);

  // ── Details ──
  const title = h('input', { type: 'text', required: true, value: ep.title, maxlength: 1000 });
  const desc = h('textarea', { rows: 10 }, ep.description ?? '');
  const season = h('input', { type: 'text', inputmode: 'numeric', value: ep.season ?? '', pattern: '[0-9]*' });
  const number = h('input', { type: 'text', inputmode: 'numeric', value: ep.episode ?? '', pattern: '[0-9]*' });
  const etype = h('select', null, [['full', 'Full episode'], ['trailer', 'Trailer'], ['bonus', 'Bonus']].map(([v, t]) => h('option', { value: v }, t)));
  etype.value = ep.episodeType ?? 'full';
  const explicit = h('select', null, [['', 'Same as the show'], ['true', 'Explicit'], ['false', 'Clean']].map(([v, t]) => h('option', { value: v }, t)));
  explicit.value = ep.explicit === null || ep.explicit === undefined ? '' : String(ep.explicit);
  const link = h('input', { type: 'url', value: ep.link ?? '', placeholder: 'https://example.com/episodes/12' });
  const itunesTitle = h('input', { type: 'text', value: ep.itunesTitle ?? '', placeholder: 'Leave blank to use the title' });

  // Episode art
  let image; // undefined = unchanged
  let imageUrl = ep.imageUrl;
  const artSlot = h('div', { class: 'art-pick' });
  const artUp = uploader({
    podcastId: p.id,
    kind: 'image',
    accept: '.jpg,.jpeg,.png,image/jpeg,image/png',
    label: 'Upload image',
    onStart: markDirty,
    onDone: (m) => {
      unsaved.add(m.id);
      image = { mediaId: m.id };
      imageUrl = m.url;
      drawArt(m);
    },
  });
  function drawArt(m) {
    artSlot.replaceChildren(
      artImg(imageUrl, ep.title || '—'),
      h('div', null,
        h('p', { class: 'hint' }, imageUrl
          ? (m?.width ? `${m.width} × ${m.height} pixels. ` : '') + 'Shown instead of the show artwork in apps that support it.'
          : 'Optional. Square JPEG or PNG, 1400–3000 pixels. Without one, apps show the show artwork.'),
        h('div', { class: 'actions', style: 'margin-top:8px' }, artUp.button, imageUrl ? h('button', {
          type: 'button',
          class: 'quiet',
          onclick: () => {
            image = null;
            imageUrl = null;
            markDirty();
            drawArt();
          },
        }, 'Remove') : null),
        artUp.el));
  }
  drawArt();

  // ── Transcripts & chapters ──
  const transcripts = ep.transcripts.map((t) => ({ ...t, ref: { url: t.url } }));
    let transcriptsChanged = false;
  const tList = h('div', { class: 'file-list' });
  const tUp = uploader({
    podcastId: p.id,
    kind: 'transcript',
    accept: '.vtt,.srt,.html,.htm,.json,.txt',
    label: 'Add transcript',
    onStart: markDirty,
    onDone: (m) => {
      unsaved.add(m.id);
      transcripts.push({ url: m.url, name: m.name, type: m.mimeType, language: ep.language ?? p.language ?? '', rel: /vtt|subrip/.test(m.mimeType) ? 'captions' : null, ref: { mediaId: m.id } });
      transcriptsChanged = true;
      drawTranscripts();
    },
  });
  // Made on this server with whisper
  const trBox = h('div', { class: 'process-box' });
  let trJob = null;
  let trAvailable = false;
  function drawTr() {
    if (!trAvailable || isNew) return trBox.replaceChildren();
    const j = trJob;
    const parts = [];
    const start = async (again) => {
      if (again && !confirm('Make the transcript again? It replaces this episode’s SRT, WebVTT, JSON and text transcripts.')) return;
      try {
        trJob = (await api('POST', `/api/podcasts/${p.id}/episodes/${ep.id}/transcription`, {})).job;
        drawTr();
        pollTr();
      } catch (e) {
        toast(e.message);
      }
    };
    const btn = (label, again) => h('button', { type: 'button', disabled: !ep.enclosure || dirty, title: dirty ? 'Save the episode first' : null, onclick: () => start(again) }, label);
    if (j?.active) {
      parts.push(h('p', { class: 'hint', role: 'status' }, j.status === 'queued'
        ? `Waiting to make a transcript${j.waitingBehind ? ` (${j.waitingBehind} ahead)` : ''}…`
        : `Making a transcript on this server (${j.progress ?? 0}%)…`));
    } else if (j?.status === 'failed') {
      parts.push(h('p', { class: 'error' }, `The transcript wasn’t made: ${j.error}`), h('div', { class: 'actions' }, btn('Try again', false)));
    } else if (j?.status === 'done') {
      const r = j.result ?? {};
      parts.push(h('p', { class: 'hint' }, `Made on this server (${r.model}, ${r.cues} lines, ${r.words} words${r.seconds ? `, ${Math.max(1, Math.round(r.seconds / 60))} min` : ''}). Edit the text files in Transcripts if a name or term needs fixing.`), h('div', { class: 'actions' }, btn('Make it again', true)));
    } else {
      parts.push(h('div', { class: 'actions' }, btn('Make a transcript on this server', transcripts.length > 0)),
        h('p', { class: 'hint' }, 'Listens to the episode’s audio here (nothing is sent out) and adds SRT, WebVTT, JSON and text transcripts. A long episode can take a while.'));
    }
    trBox.replaceChildren(...parts);
  }
  function pollTr() {
    const t = setTimeout(async () => {
      try {
        const r = await api('GET', `/api/podcasts/${p.id}/episodes/${ep.id}/transcription`);
        trJob = r.job;
        if (trJob?.active) { drawTr(); return pollTr(); }
        if (trJob?.status === 'done' && !dirty) return render(); // shows the new transcript files
        drawTr();
      } catch { /* stop */ }
    }, 4000);
    cleanup.push(() => clearTimeout(t));
  }
  if (!isNew) {
    api('GET', `/api/podcasts/${p.id}/episodes/${ep.id}/transcription`).then((r) => {
      trAvailable = r.available;
      trJob = r.job;
      drawTr();
      if (trJob?.active) pollTr();
    }).catch(() => {});
  }
  function drawTranscripts() {
    tList.replaceChildren(...transcripts.map((t, i) => {
      const lang = h('input', { type: 'text', value: t.language ?? '', placeholder: 'en', 'aria-label': 'Language', class: 'short' });
      lang.addEventListener('input', () => { t.language = lang.value; transcriptsChanged = true; markDirty(); });
      const cap = h('input', { type: 'checkbox', checked: t.rel === 'captions' });
      cap.addEventListener('change', () => { t.rel = cap.checked ? 'captions' : null; transcriptsChanged = true; markDirty(); });
      const type = TRANSCRIPT_TYPES.find(([v]) => v === t.type)?.[1] ?? t.type;
      return h('div', { class: 'file-row' },
        h('div', { class: 'file-icon', 'aria-hidden': 'true' }, 'TXT'),
        h('div', null, h('b', null, fileLabel(t.url, t.name)), h('div', { class: 'hint' }, type)),
        h('div', { class: 'file-opts' },
          lang,
          /vtt|subrip|srt/.test(t.type) ? h('label', { class: 'check small' }, cap, 'Captions') : null,
          h('button', { type: 'button', class: 'quiet', onclick: () => { transcripts.splice(i, 1); transcriptsChanged = true; markDirty(); drawTranscripts(); } }, 'Remove')));
    }));
    if (!transcripts.length) tList.append(h('p', { class: 'hint' }, 'No transcript. Apple Podcasts and other apps can show one as the episode plays.'));
  }
  drawTranscripts();

  const chEd = chaptersEditor({
    p,
    episodeId: isNew ? null : ep.id,
    canEdit,
    audio: () => (current ? { url: current.url, mediaId: enclosure?.mediaId ?? null, mp3: /mpeg|mp3/i.test(current.type ?? '') || /\.mp3(\?|$)/i.test(current.url), duration: current.duration ?? ep.duration } : null),
    markDirty,
  });

  // ── People ──
  const people = editablePeople(ep.people ?? []);
  let peopleChanged = false;
  let ownPeople = people.length > 0;
  const peopleSlot = h('div');
  const noHost = h('p', { class: 'warn-note', hidden: true }, 'No host in this list, so apps won’t show your hosts on this episode. Use “Copy in the show’s people” to add them.');
  const checkHost = () => {
    noHost.hidden = !ownPeople || !people.length || people.some((x) => /^(co-|guest )?host$/i.test(x.role ?? 'host'));
  };
  const pEditor = peopleEditor({
    podcastId: p.id,
    taxonomy: showInfo.roles,
    list: people,
    onChange: () => { peopleChanged = true; markDirty(); checkHost(); },
    onUpload: (m) => unsaved.add(m.id),
  });
  const copyShow = () => {
    const have = new Set(people.map((x) => x.name.trim().toLowerCase()));
    for (const sp of showInfo.show.people) if (!have.has(sp.name.trim().toLowerCase())) people.push({ ...sp, imgRef: null });
    peopleChanged = true;
    markDirty();
    pEditor.redraw();
    checkHost();
  };
  const peopleRadio = (own, labelText, small) => {
    const r = h('input', { type: 'radio', name: 'people-mode', checked: ownPeople === own });
    r.addEventListener('change', () => {
      ownPeople = own;
      peopleChanged = true;
      markDirty();
      if (own && !people.length) copyShow();
      drawPeople();
    });
    return h('label', { class: 'choice' }, r, h('span', null, labelText, h('small', null, small)));
  };
  function drawPeople() {
    peopleSlot.replaceChildren(
      h('div', { class: 'choices two' },
        peopleRadio(false, 'Same as the show', 'Apps show the show’s people for this episode'),
        peopleRadio(true, 'People for this episode', 'Add guests and anyone else on this episode')),
      ownPeople
        ? h('div', { style: 'margin-top:16px' },
          h('p', { class: 'hint' }, 'Leave this empty and the feed uses the show’s people for this episode. Add anyone here and this list replaces the show’s, so keep your hosts in it.'),
          noHost,
          pEditor.el,
          showInfo.show.people.length ? h('button', { type: 'button', class: 'quiet', style: 'margin-top:4px', onclick: copyShow }, 'Copy in the show’s people') : null)
        : h('div', { style: 'margin-top:16px' }, peopleSummary(showInfo.show.people)));
    checkHost();
  }
  drawPeople();

  // ── Locations ──
  const locations = (ep.locations ?? []).map((l) => ({ ...l }));
  let locationsChanged = false;
  const locEditor = locationsEditor({ list: locations, defaultRel: 'subject', onChange: () => { locationsChanged = true; markDirty(); } });

  // ── Value for value, support links, license, text records ──
  const changes = {};
  const mark = (k) => () => { changes[k] = true; markDirty(); };
  const valueBlocks = copyValue(ep.value ?? []);
  let ownValue = valueBlocks.length > 0;
  const vEditor = valueEditor({ blocks: valueBlocks, onChange: mark('value') });
  const valueSlot = h('div');
  const valueRadio = (own, labelText, small) => {
    const r = h('input', { type: 'radio', name: 'value-mode', checked: ownValue === own });
    r.addEventListener('change', () => {
      ownValue = own;
      changes.value = true;
      markDirty();
      if (own && !valueBlocks.length) valueBlocks.push(...copyValue(showInfo.show.value?.length ? showInfo.show.value : [blankValue()]));
      vEditor.redraw();
      drawValue();
    });
    return h('label', { class: 'choice' }, r, h('span', null, labelText, h('small', null, small)));
  };
  function drawValue() {
    valueSlot.replaceChildren(
      h('div', { class: 'choices two' },
        valueRadio(false, 'Same as the show', 'Payments follow the show’s split'),
        valueRadio(true, 'Split for this episode', 'For example, give a guest a share')),
      h('div', { style: 'margin-top:16px' }, ownValue
        ? [h('p', { class: 'hint' }, 'Apps use this split instead of the show’s for this episode, so include yourself.'), vEditor.el]
        : valueSummary(showInfo.show.value ?? [])));
  }
  drawValue();
  const funding = (ep.funding ?? []).map((f) => ({ ...f }));
  const fEditor = fundingEditor({ list: funding, onChange: mark('funding') });
  const lic = licenseEditor({ value: ep.license, onChange: mark('license'), inherit: true });
  const txt = (ep.txt ?? []).map((t) => ({ ...t }));
  const txtEd = txtEditor({ list: txt, onChange: mark('txt') });

  // ── Advanced ──
  const other = h('textarea', { class: 'code', rows: Math.min(16, Math.max(4, (ep.otherTags.match(/\n/g)?.length ?? 0) + 2)), spellcheck: 'false' }, ep.otherTags);
  const block = h('input', { type: 'checkbox', checked: ep.block });

  // ── Publishing ──
  const mode = { value: ep.status === 'draft' ? 'draft' : ep.inFeed ? 'live' : 'schedule' };
  const when = h('input', { type: 'datetime-local', value: toInputValue((ep.status === 'scheduled' || ep.status === 'draft') && ep.pubDate ? ep.pubDate : new Date(Date.now() + 86400_000).toISOString()) });
  // A date that has already passed is fine: the episode goes into the feed straight away with that date (an old episode put back).
  const inPast = () => !!when.value && new Date(when.value).getTime() <= Date.now();
  const liveDate = h('input', { type: 'datetime-local', value: toInputValue(ep.pubDate) });
  const save = h('button', { type: 'submit', class: 'primary' });
  const radio = (value, labelText, extra) => {
    const r = h('input', { type: 'radio', name: 'when', value, checked: mode.value === value });
    r.addEventListener('change', () => { mode.value = value; markDirty(); drawMode(); });
    return h('label', { class: 'choice' }, r, h('span', null, labelText, extra));
  };
  const modes = h('div', { class: 'choices' });
  function drawMode() {
    const published = !isNew && ep.status !== 'draft' && ep.inFeed;
    modes.replaceChildren(
      radio('draft', 'Draft', h('small', null, 'Not in the feed')),
      radio('live', published ? 'In the feed' : 'Publish now', published ? h('small', null, 'Publish date ', liveDate) : h('small', null, 'Appears in apps within minutes')),
      radio('schedule', 'Schedule', h('small', null, when)));
    liveDate.disabled = mode.value !== 'live';
    when.disabled = mode.value !== 'schedule';
    const waits = willProcess() && !published;
    save.textContent = mode.value === 'draft' ? (isNew || ep.status === 'draft' ? 'Save draft' : 'Move to drafts')
      : mode.value === 'schedule' ? (inPast() ? (waits ? 'Publish with this date when processing finishes' : 'Publish with this date') : waits ? 'Schedule after processing' : ep.status === 'scheduled' ? 'Save changes' : 'Schedule')
        : published ? 'Save changes' : waits ? 'Publish when processing finishes' : 'Publish now';
  }
  when.addEventListener('input', drawMode);
  drawMode();

  const err = formError();
  const stateLine = isNew ? 'New episode'
    : ep.status === 'draft' ? 'Draft'
      : ep.inFeed ? `In the feed since ${fmtDate(ep.pubDate, true)}` : `Scheduled for ${fmtDate(ep.pubDate, true)}`;
  const pingNote = p.podping.enabled
    ? 'Podping tells apps as soon as it’s in the feed.'
    : 'Apps pick it up the next time they check the feed.';

  const body = () => {
    const b = {
      title: title.value,
      description: desc.value,
      link: link.value || null,
      season: season.value || null,
      episode: number.value || null,
      episodeType: etype.value,
      explicit: explicit.value === '' ? null : explicit.value === 'true',
      itunesTitle: itunesTitle.value || null,
      duration: duration.value || null,
      otherTags: other.value,
      block: block.checked,
    };
    if (enclosureChanged) b.enclosure = enclosure;
    if (image !== undefined) b.image = image;
    if (peopleChanged) {
      if (ownPeople && people.some((x) => !x.name.trim())) throw new Error('Every person needs a name.');
      b.people = ownPeople ? peoplePayload(people) : [];
    }
    if (locationsChanged) b.locations = locationsPayload(locations);
    if (changes.value) b.value = ownValue ? valuePayload(valueBlocks) : [];
    if (changes.funding) b.funding = funding;
    if (changes.license) b.license = lic.get();
    if (changes.txt) b.txt = txtPayload(txt);
    if (transcriptsChanged) b.transcripts = transcripts.map((t) => ({ ...t.ref, type: t.type, language: t.language || null, rel: t.rel }));
    if (mode.value === 'draft') b.status = 'draft';
    else if (mode.value === 'schedule') {
      if (!when.value) throw new Error('Choose when to publish');
      b.status = 'published';
      b.pubDate = localIso(when.value);
    } else {
      b.status = 'published';
      b.pubDate = liveDate.value && !isNew && ep.status !== 'draft' && ep.inFeed ? localIso(liveDate.value) : null;
    }
    return b;
  };

  // ── Tabs ──
  const EP_TABS = [
    ['details', 'Audio and details', () => !!ep.enclosure || !!ep.title],
    ['people', 'People', () => (ep.people?.length ?? 0) > 0],
    ['locations', 'Locations', () => (ep.locations?.length ?? 0) > 0],
    ['value', 'Value and support', () => (ep.value?.length ?? 0) + (ep.funding?.length ?? 0) > 0],
    ['chapters', 'Transcripts and chapters', () => (ep.transcripts?.length ?? 0) > 0 || !!ep.chapters],
    ['more', 'More', () => !!(ep.otherTags || ep.license || ep.txt?.length || ep.itunesTitle || ep.block)],
  ];
  // Stay on the same tab when this page redraws after a save; start on the first tab for another episode.
  if (epTabFor !== episodeId && !(epTabFor === 'new' && !isNew)) epTab = 'details';
  epTabFor = episodeId;
  const tabButtons = new Map();
  const showTab = (id, focus) => {
    if (!EP_TABS.some(([t]) => t === id)) id = 'details';
    epTab = id;
    for (const [t] of EP_TABS) {
      const on = t === id;
      tabButtons.get(t).setAttribute('aria-selected', on ? 'true' : 'false');
      tabButtons.get(t).tabIndex = on ? 0 : -1;
      const panel = form.querySelector(`#ep-tab-${t}`);
      if (panel) panel.hidden = !on;
    }
    if (focus) tabButtons.get(id).focus();
  };
  const tabBar = h('div', { class: 'tabs ep-tabs', role: 'tablist', 'aria-label': 'Episode sections',
    onkeydown: (ev) => {
      const i = EP_TABS.findIndex(([t]) => t === epTab);
      const to = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? EP_TABS.length - 1 : null;
      if (to === null) return;
      ev.preventDefault();
      showTab(EP_TABS[(to + EP_TABS.length) % EP_TABS.length][0], true);
    } },
    EP_TABS.map(([id, label, has]) => {
      const b = h('button', { type: 'button', role: 'tab', id: `ep-t-${id}`, 'aria-controls': `ep-tab-${id}`, onclick: () => showTab(id) },
        label, has() ? h('span', { class: 'tab-dot', title: 'Has content' }) : null);
      tabButtons.set(id, b);
      return b;
    }));
  const form = h('form', {
    class: 'editor',
    novalidate: true,
    oninput: markDirty,
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (up.busy() || artUp.busy() || tUp.busy() || chEd.busy()) return showError(err, 'Wait for the upload to finish.');
      busy(form, async () => {
        try {
          const b = body();
          // A new upload going to Auphonic: the episode keeps its current audio (or none) until the processed file
          // is ready, and an episode that isn't public yet publishes when processing finishes.
          const sendIt = processNew && processCb.checked && enclosure?.mediaId;
          let intent = null;
          if (sendIt) {
            delete b.enclosure;
            if (!(ep.inFeed && !isNew) && b.status === 'published') {
              intent = { pubDate: b.pubDate ?? null };
              b.status = 'draft';
              delete b.pubDate;
            }
          }
          const r = isNew
            ? await api('POST', `/api/podcasts/${p.id}/episodes`, b)
            : await api('PATCH', `/api/podcasts/${p.id}/episodes/${ep.id}`, b);
          unsaved.clear();
          const e = r.episode;
          // Chapters are saved on their own, once the episode exists.
          if (chEd.dirty()) await chEd.save(e.id, { noMp3: !!sendIt });
          if (sendIt) {
            try {
              await api('POST', `/api/podcasts/${p.id}/episodes/${e.id}/process`, { mediaId: enclosure.mediaId, publish: intent, chapters: procChapters.value, shownotes: procNotes.checked });
              toast(intent ? `${isLocal ? 'Queued for processing' : 'Sent to Auphonic'}. It publishes when processing finishes.` : isLocal ? 'Queued for processing' : 'Sent to Auphonic');
            } catch (pe) {
              // Auphonic didn't take it: keep the upload as the episode's audio (still a draft) so nothing is lost.
              await api('PATCH', `/api/podcasts/${p.id}/episodes/${e.id}`, { enclosure: { mediaId: enclosure.mediaId } });
              state.flash = `${isLocal ? 'Processing' : 'Auphonic'} didn’t take this episode: ${pe.message} It’s saved as a draft with the unprocessed audio. Fix the problem, then use “Reprocess ${isLocal ? 'on this server' : 'with Auphonic'}”.`;
            }
          }
          dirty = false;
          if (!sendIt) toast(e.status === 'draft' ? 'Draft saved' : !e.inFeed ? `Scheduled for ${fmtDate(e.pubDate, true)}` : ep.inFeed ? 'Saved' : 'Published');
          await refreshPodcasts();
          go(`#/show/${p.id}/episodes/${e.id}`);
        } catch (e) {
          showError(err, e);
          if (/title/i.test(e.message ?? '')) showTab('details');
          err.scrollIntoView({ block: 'nearest' });
        }
      });
    },
  },
  h('fieldset', { class: 'plain', disabled: !canEdit },
    h('div', { class: 'editor-main' },
      tabBar,
      h('div', { class: 'tabpanel', id: 'ep-tab-details', role: 'tabpanel', 'aria-labelledby': 'ep-t-details' },
      h('section', { class: 'panel' }, h('h2', null, 'Audio'), audioSlot,
        h('div', { class: 'row', style: 'margin-top:16px' }, field('Length', duration, 'Filled in from the file. hh:mm:ss'))),
      h('section', { class: 'panel' }, h('h2', null, 'Details'),
        field('Title', title),
        field('Description', desc, 'Show notes. Basic HTML works: <p>, <a href>, <b>, <i>, <ul>, <li>.'),
        h('div', { class: 'row' }, field('Season', season), field('Episode number', number), field('Type', etype), field('Content', explicit)),
        h('div', { class: 'field' }, h('label', null, 'Episode art'), artSlot),
        field('Episode web page', link, 'Optional. A page about this episode on your website.'))),
      h('div', { class: 'tabpanel', id: 'ep-tab-people', role: 'tabpanel', 'aria-labelledby': 'ep-t-people', hidden: true },
      h('section', { class: 'panel' }, h('h2', null, 'People'), peopleSlot)),
      h('div', { class: 'tabpanel', id: 'ep-tab-locations', role: 'tabpanel', 'aria-labelledby': 'ep-t-locations', hidden: true },
      h('section', { class: 'panel' }, h('h2', null, 'Locations'),
        h('p', { class: 'muted' }, 'Places this episode is about, or where it was recorded. Apps can show them on a map.'),
        locEditor)),
      h('div', { class: 'tabpanel', id: 'ep-tab-value', role: 'tabpanel', 'aria-labelledby': 'ep-t-value', hidden: true },
      h('section', { class: 'panel' }, h('h2', null, 'Value for value'), valueSlot),
      h('section', { class: 'panel' }, h('h2', null, 'Support links'),
        h('p', { class: 'muted' }, 'Links just for this episode, such as a guest’s book or a cause you mention.'),
        fEditor.el)),
      h('div', { class: 'tabpanel', id: 'ep-tab-chapters', role: 'tabpanel', 'aria-labelledby': 'ep-t-chapters', hidden: true },
      h('section', { class: 'panel' }, h('h2', null, 'Transcripts and chapters'),
        h('h3', { class: 'sub' }, 'Transcripts'), tList, tUp.el, h('div', { class: 'actions', style: 'margin-top:8px' }, tUp.button), trBox,
        h('h3', { class: 'sub' }, 'Chapters'), chEd.el)),
      h('div', { class: 'tabpanel', id: 'ep-tab-more', role: 'tabpanel', 'aria-labelledby': 'ep-t-more', hidden: true },
      h('section', { class: 'panel' }, h('h2', null, 'More tags and options'),
        h('div', null,
          field('Title for Apple Podcasts', itunesTitle, 'Only if it should differ from the title, e.g. without the episode number.'),
          lic.el,
          h('div', { class: 'field' }, h('label', null, 'Text records'), txtEd.el),
          h('div', { class: 'field' },
            h('label', { for: 'other-tags' }, 'Other tags'),
            (other.id = 'other-tags', other),
            h('p', { class: 'hint' }, 'Any other iTunes or Podcasting 2.0 tags for this episode, as XML: soundbites, alternate enclosures, social interaction and so on. For example ',
              h('code', { class: 'inline' }, '<podcast:soundbite startTime="73.0" duration="60.0">Best bit</podcast:soundbite>'))),
          h('label', { class: 'check' }, block, 'Hide this episode from Apple Podcasts'),
          ep.guid ? h('p', { class: 'hint', style: 'margin-top:12px' }, `GUID: ${ep.guid}`) : null)))),
    h('aside', { class: 'editor-side' },
      h('section', { class: 'panel publish' },
        h('h2', null, 'Publishing'),
        h('p', { class: 'state' }, stateLine),
        modes,
        err,
        canEdit ? h('div', { class: 'actions' }, save) : null,
        h('p', { class: 'hint', style: 'margin-top:12px' }, pingNote),
        !isNew && canEdit ? h('button', {
          type: 'button',
          class: 'quiet danger delete',
          onclick: async () => {
            if (!confirm(`Delete “${ep.title}”? It disappears from the feed and its files are removed. This can’t be undone.`)) return;
            try {
              await api('DELETE', `/api/podcasts/${p.id}/episodes/${ep.id}`);
              dirty = false;
              toast('Episode deleted');
              await refreshPodcasts();
              go(`#/show/${p.id}/episodes`);
            } catch (e) {
              showError(err, e);
            }
          },
        }, 'Delete episode') : null))));

  showTab(epTab);

  const op3Slot = h('div');
  if (!isNew && p.op3 && ep.guid) {
    op3EpisodeCounts(p).then((m) => {
      const c = m?.get(ep.guid);
      if (!c) return;
      op3Slot.replaceChildren(h('section', { class: 'panel' },
        h('h2', null, 'Downloads'),
        h('p', { class: 'hint' }, 'Counted by OP3, bots excluded.'),
        h('div', { class: 'stat-tiles' },
          [['First day', c.downloads1], ['First week', c.downloads7], ['First month', c.downloads30], ['All time', c.downloadsAll]]
            .map(([label, v]) => h('div', { class: 'stat-tile' }, h('span', { class: 'stat-value' }, fmtNum(v)), h('span', { class: 'stat-label' }, label))))));
    });
  }
  return h('div', null,
    h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' }, h('a', { href: `#/show/${p.id}/episodes` }, 'Episodes'), h('span', { 'aria-hidden': 'true' }, ' / '),
      h('span', null, isNew ? 'New episode' : ep.title)),
    flash ? h('p', { class: 'warn-note', role: 'alert', style: 'margin-bottom:16px' }, flash) : null,
    op3Slot,
    form);
}

// ───────────── show details ─────────────

const LANGUAGES = [
  ['en', 'English'], ['en-us', 'English (US)'], ['en-gb', 'English (UK)'], ['es', 'Spanish'], ['es-mx', 'Spanish (Mexico)'],
  ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['pt-br', 'Portuguese (Brazil)'], ['nl', 'Dutch'],
  ['sv', 'Swedish'], ['no', 'Norwegian'], ['da', 'Danish'], ['fi', 'Finnish'], ['pl', 'Polish'], ['ja', 'Japanese'],
  ['ko', 'Korean'], ['zh', 'Chinese'], ['hi', 'Hindi'], ['ar', 'Arabic'],
];

function languageInput(value) {
  const id = `langs-${Math.random().toString(36).slice(2, 8)}`;
  const input = h('input', { type: 'text', list: id, value: value ?? '', placeholder: 'en', maxlength: 35 });
  return [input, h('datalist', { id }, LANGUAGES.map(([v, t]) => h('option', { value: v }, t)))];
}

/** A select of "Category" and "Category › Subcategory". Keeps a category the list doesn't have (from an import). */
function categorySelect(all, current, optional) {
  const sel = h('select', null, h('option', { value: '' }, optional ? 'None' : 'Choose a category'));
  const key = (c) => (c ? (c.sub?.[0] ? `${c.text}|${c.sub[0]}` : c.text) : '');
  const known = new Set();
  for (const [top, subs] of Object.entries(all)) {
    known.add(top);
    subs.forEach((s) => known.add(`${top}|${s}`));
    sel.append(h('optgroup', { label: top }, h('option', { value: top }, top), subs.map((s) => h('option', { value: `${top}|${s}` }, `${top} › ${s}`))));
  }
  if (current && !known.has(key(current))) sel.prepend(h('option', { value: key(current) }, `${[current.text, ...current.sub].join(' › ')} (not an Apple category)`));
  sel.value = key(current);
  const initial = sel.value;
  return {
    el: sel,
    get: () => {
      if (!sel.value) return null;
      if (sel.value === initial && current) return current; // unchanged: keep it exactly
      const [text, sub] = sel.value.split('|');
      return { text, sub: sub ? [sub] : [] };
    },
  };
}

let detailsTab = 'artwork';
let detailsTabFor = null;

async function tabDetails(p, canEdit, reload) {
  const d = await api('GET', `/api/podcasts/${p.id}/details`);
  const s = d.show;
  const err = formError();

  // Artwork
  let image; // undefined = unchanged
  let art = { url: s.imageUrl, size: s.imageSize };
  const artSlot = h('div', { class: 'art-pick big' });
  const artUp = uploader({
    podcastId: p.id,
    kind: 'image',
    accept: '.jpg,.jpeg,.png,image/jpeg,image/png',
    label: s.imageUrl ? 'Replace artwork' : 'Upload artwork',
    onDone: (m) => {
      image = { mediaId: m.id };
      art = { url: m.url, size: { width: m.width, height: m.height } };
      drawArt();
    },
  });
  function drawArt() {
    const sz = art.size;
    const ok = sz && sz.width === sz.height && sz.width >= 1400 && sz.width <= 3000;
    artSlot.replaceChildren(artImg(art.url, s.title),
      h('div', null,
        h('p', { class: sz && !ok ? 'error' : 'hint' }, sz
          ? `${sz.width} × ${sz.height} pixels. ${ok ? 'Good for Apple Podcasts.' : 'Apple needs a square image 1400 to 3000 pixels wide.'}`
          : 'A square JPEG or PNG, 1400 to 3000 pixels wide. This is what listeners see in every app.'),
        h('div', { class: 'actions', style: 'margin-top:8px' }, artUp.button),
        artUp.el));
  }
  drawArt();

  const title = h('input', { type: 'text', required: true, value: s.title });
  const desc = h('textarea', { rows: 6 }, s.description ?? '');
  const author = h('input', { type: 'text', value: s.author ?? '', placeholder: 'The name listeners see under the title' });
  const [lang, langList] = languageInput(s.language);
  const cats = [0, 1, 2].map((i) => categorySelect(d.categories, s.categories[i], i > 0));
  const ownerName = h('input', { type: 'text', value: s.ownerName ?? '' });
  const ownerEmail = h('input', { type: 'email', value: s.ownerEmail ?? '' });
  const link = h('input', { type: 'url', value: s.link ?? '', placeholder: 'https://example.com' });
  const copyright = h('input', { type: 'text', value: s.copyright ?? '', placeholder: `© ${new Date().getFullYear()} ${s.author ?? ''}`.trim() });
  const type = h('select', null, h('option', { value: 'episodic' }, 'Episodic: newest first'), h('option', { value: 'serial' }, 'Serial: in order, start at episode 1'));
  type.value = s.type ?? 'episodic';
  const explicit = h('input', { type: 'checkbox', checked: s.explicit });
  const medium = h('select', null, h('option', { value: '' }, 'Not set (podcast)'), d.mediums.map((m) => h('option', { value: m }, m[0].toUpperCase() + m.slice(1))));
  medium.value = s.medium ?? '';
  const locked = h('select', null, h('option', { value: '' }, 'Not set'), h('option', { value: 'true' }, 'Locked: other hosts may not import this feed'), h('option', { value: 'false' }, 'Unlocked'));
  locked.value = s.locked === null ? '' : String(s.locked);
  const hideEmail = h('input', { type: 'checkbox', role: 'switch', checked: s.hideOwnerEmail });
  // An older lock email (usually from the previous host) that differs from the owner email.
  let clearLockOwner = false;
  const oldLockOwner = s.lockedOwner && s.lockedOwner !== s.ownerEmail
    ? h('p', { class: 'hint' }, `The lock names ${s.lockedOwner}, saved from before. `,
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); clearLockOwner = true; e.target.parentElement.textContent = 'The lock will name the owner email when you save.'; } }, 'Use the owner email instead'))
    : null;
  const complete = h('input', { type: 'checkbox', checked: s.complete });
  const block = h('input', { type: 'checkbox', checked: s.block });
  const newFeed = h('input', { type: 'url', value: s.newFeedUrl ?? '', placeholder: 'Only when moving this show to another host' });
  const people = editablePeople(s.people);
  let peopleChanged = false;
  const pEditor = peopleEditor({ podcastId: p.id, taxonomy: d.roles, list: people, onChange: () => (peopleChanged = true) });
  const locations = s.locations.map((l) => ({ ...l }));
  let locationsChanged = false;
  const locEditor = locationsEditor({ list: locations, defaultRel: 'creator', onChange: () => (locationsChanged = true) });
  const valueBlocks = copyValue(s.value ?? []);
  const changes = {};
  const mark = (k) => () => (changes[k] = true);
  const vEditor = valueEditor({ blocks: valueBlocks, onChange: mark('value') });
  const funding = (s.funding ?? []).map((f) => ({ ...f }));
  const fEditor = fundingEditor({ list: funding, onChange: mark('funding') });
  const podroll = (s.podroll ?? []).map((r) => ({ ...r }));
  const prEditor = podrollEditor({ list: podroll, onChange: mark('podroll') });
  const sched = scheduleEditor({ value: s.updateFrequency, onChange: mark('updateFrequency') });
  const lic = licenseEditor({ value: s.license, onChange: mark('license') });
  const txt = (s.txt ?? []).map((t) => ({ ...t }));
  const txtEd = txtEditor({ list: txt, onChange: mark('txt') });
  const other = h('textarea', { class: 'code', id: 'show-other-tags', rows: Math.min(16, Math.max(4, (s.otherTags.match(/\n/g)?.length ?? 0) + 2)), spellcheck: 'false' }, s.otherTags);

  const parts = [
    ['artwork', 'Artwork', h('section', { class: 'panel' },
      h('h2', null, 'Artwork'), artSlot)],
    ['about', 'About the show', h('section', { class: 'panel' },
      h('h2', null, 'About the show'),
      field('Title', title),
      field('Description', desc, 'What the show is about. Directories show this on the show page.'),
      h('div', { class: 'row' }, field('Author', author), h('div', { class: 'field' }, h('label', { for: (lang.id = 'show-lang') }, 'Language'), lang, langList)),
      h('div', { class: 'row' }, field('Category', cats[0].el), field('Second category', cats[1].el), field('Third category', cats[2].el)),
      h('div', { class: 'row' }, field('Owner name', ownerName), field('Owner email', ownerEmail)),
      h('label', { class: 'switch', style: 'margin:4px 0 4px' }, hideEmail, 'Hide owner email in the feed'),
      h('p', { class: 'hint', style: 'margin-bottom:16px' }, 'Keeps the email out of your public feed, away from spam. Apple, Spotify and other hosts email this address to confirm you own the show, so turn hiding off while you claim the show somewhere or move it to another host.'),
      h('div', { class: 'row' }, field('Website', link), field('Copyright', copyright)),
      h('div', { class: 'row' }, field('Show type', type), h('div', { class: 'field' }, h('label', { class: 'check' }, explicit, 'Explicit content'))))],
    ['people', 'People', h('section', { class: 'panel' },
      h('h2', null, 'People'),
      h('p', { class: 'muted' }, 'Hosts and regular crew. Podcasting 2.0 apps show them with every episode, unless an episode lists its own people.'),
      pEditor.el)],
    ['locations', 'Locations', h('section', { class: 'panel' },
      h('h2', null, 'Locations'),
      h('p', { class: 'muted' }, 'Where the show is made, or the places it covers. Episodes can list their own.'),
      locEditor)],
    ['value', 'Value for value', h('section', { class: 'panel' },
      h('h2', null, 'Value for value'),
      h('p', { class: 'muted' }, 'Lightning payments (sats) that listeners can stream or boost from Podcasting 2.0 apps such as Fountain, Podverse and Castamatic. Episodes can have their own split.'),
      vEditor.el)],
    ['support', 'Support links', h('section', { class: 'panel' },
      h('h2', null, 'Support links'),
      h('p', { class: 'muted' }, 'Where listeners can support the show: Patreon, a tip jar, merch and so on. Apps show these as buttons.'),
      fEditor.el)],
    ['podroll', 'Recommended shows', h('section', { class: 'panel' },
      h('h2', null, 'Recommended shows'),
      h('p', { class: 'muted' }, 'Other podcasts you recommend (a podroll). Apps that support it list them on your show page.'),
      prEditor.el)],
    ['schedule', 'Schedule and license', h('section', { class: 'panel' },
      h('h2', null, 'Schedule and license'),
      sched.el,
      lic.el)],
    ['more', 'More tags and options', h('section', { class: 'panel' },
      h('h2', null, 'More tags and options'),
      h('div', null,
        h('div', { class: 'row' }, field('Medium', medium), field('Locked', locked, 'The lock names the owner email, unless it’s hidden.')),
        oldLockOwner,
        h('label', { class: 'check' }, complete, 'This show is finished: no more episodes'),
        h('label', { class: 'check', style: 'margin-top:8px' }, block, 'Hide this show from Apple Podcasts'),
        h('div', { class: 'field', style: 'margin-top:16px' },
          h('label', null, 'Text records'), txtEd.el,
          h('p', { class: 'hint' }, 'Short values that services read from your feed, such as ownership verification codes. Old ones can be removed once they’ve done their job.')),
        h('div', { class: 'field', style: 'margin-top:16px' },
          h('label', { for: 'show-other-tags' }, 'Other tags'), other,
          h('p', { class: 'hint' }, 'Any other iTunes or Podcasting 2.0 channel tags, as XML: trailers, images, chat, social interaction and so on. Live shows are on the Episodes tab.')),
        field('New feed address', newFeed, 'Sets <itunes:new-feed-url>. Leave blank unless you’re moving this show away from here.'),
        s.podcastGuid ? h('p', { class: 'hint' }, `Podcast GUID: ${s.podcastGuid}`) : null))],
  ];
  if (detailsTabFor !== p.id) detailsTab = parts[0][0];
  detailsTabFor = p.id;
  const dButtons = new Map();
  const dPanels = new Map();
  const showTab = (id, focus) => {
    if (!dPanels.has(id)) id = parts[0][0];
    detailsTab = id;
    for (const [k] of parts) {
      const on = k === id;
      dButtons.get(k).setAttribute('aria-selected', on ? 'true' : 'false');
      dButtons.get(k).tabIndex = on ? 0 : -1;
      dPanels.get(k).hidden = !on;
    }
    if (focus) dButtons.get(id).focus();
  };
  const tabs = h('div', null,
    h('div', { class: 'tabs ep-tabs', role: 'tablist', 'aria-label': 'Show details sections',
      onkeydown: (ev) => {
        const i = parts.findIndex(([k]) => k === detailsTab);
        const to = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? parts.length - 1 : null;
        if (to === null) return;
        ev.preventDefault();
        showTab(parts[(to + parts.length) % parts.length][0], true);
      } },
    parts.map(([k, label]) => {
      const b = h('button', { type: 'button', role: 'tab', id: `sd-t-${k}`, 'aria-controls': `sd-tab-${k}`, onclick: () => showTab(k) }, label);
      dButtons.set(k, b);
      return b;
    })),
    parts.map(([k, , el]) => {
      const panel = h('div', { id: `sd-tab-${k}`, class: 'tabpanel', role: 'tabpanel', 'aria-labelledby': `sd-t-${k}`, hidden: true }, el);
      dPanels.set(k, panel);
      return panel;
    }));

  const form = h('form', {
    novalidate: true,
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (artUp.busy()) return showError(err, 'Wait for the upload to finish.');
      if (newFeed.value && newFeed.value !== (s.newFeedUrl ?? '') &&
        !confirm('A new feed address tells Apple and other apps to move every subscriber to that address. Only do this when you’re leaving this host. Continue?')) return;
      busy(form, async () => {
        try {
          const body = {
            title: title.value, description: desc.value, author: author.value, language: lang.value,
            categories: cats.map((c) => c.get()).filter(Boolean),
            ownerName: ownerName.value, ownerEmail: ownerEmail.value, link: link.value || null, copyright: copyright.value,
            type: type.value, explicit: explicit.checked, medium: medium.value || null,
            locked: locked.value === '' ? null : locked.value === 'true', hideOwnerEmail: hideEmail.checked,
            complete: complete.checked, block: block.checked, newFeedUrl: newFeed.value || null, otherTags: other.value,
          };
          if (clearLockOwner) body.lockedOwner = null;
          if (image !== undefined) body.image = image;
          if (peopleChanged) {
            if (people.some((x) => !x.name.trim())) throw new Error('Every person needs a name.');
            body.people = peoplePayload(people);
          }
          if (locationsChanged) body.locations = locationsPayload(locations);
          if (changes.value) body.value = valuePayload(valueBlocks);
          if (changes.funding) body.funding = funding;
          if (changes.podroll) body.podroll = podrollPayload(podroll);
          if (changes.updateFrequency) body.updateFrequency = sched.get();
          if (changes.license) body.license = lic.get();
          if (changes.txt) body.txt = txtPayload(txt);
          await api('PUT', `/api/podcasts/${p.id}/details`, body);
          toast('Show details saved');
          await refreshPodcasts();
          reload();
        } catch (e) {
          if (/title/i.test(e.message ?? '')) showTab('about');
          showError(err, e);
        }
      });
    },
  },
  h('fieldset', { class: 'plain', disabled: !canEdit }, tabs,
    err,
    canEdit ? h('div', { class: 'actions', style: 'margin-bottom:24px' }, h('button', { class: 'primary', type: 'submit' }, 'Save show details')) : null));

  showTab(detailsTab);
  return h('div', null, d.checklist.length ? checklistPanel(d.checklist) : null, form);
}

function checklistPanel(items, extra) {
  return h('section', { class: 'panel checklist' },
    h('h2', null, 'Before you submit to Apple Podcasts and Spotify'),
    h('ul', null, items.map((t) => h('li', null, t))),
    extra ?? null);
}

// ───────────── new show ─────────────

async function viewNewShow() {
  const err = formError();
  const title = h('input', { type: 'text', required: true, placeholder: 'Garden Talk' });
  const slug = h('input', { type: 'text', pattern: '[a-z0-9](?:[a-z0-9\\-]{0,58}[a-z0-9])?', placeholder: 'garden-talk' });
  const desc = h('textarea', { rows: 4 });
  const author = h('input', { type: 'text', value: state.me.displayName ?? '' });
  const [lang, langList] = languageInput('en');
  const { categories } = await api('GET', '/api/categories');
  const cat = categorySelect(categories, null, false);
  const ownerEmail = h('input', { type: 'email', value: state.me.email });
  const explicit = h('input', { type: 'checkbox' });
  const preview = h('span');
  let slugEdited = false;
  const auto = () => title.value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const update = () => {
    if (!slugEdited) slug.value = auto();
    preview.textContent = `${state.setup.publicBaseUrl}/${slug.value || 'your-show'}/feed.xml`;
  };
  title.addEventListener('input', update);
  slug.addEventListener('input', () => {
    slugEdited = true;
    slug.value = slug.value.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    update();
  });
  update();

  const form = h('form', {
    class: 'panel',
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      busy(form, async () => {
        try {
          const { podcast } = await api('POST', '/api/podcasts', {
            title: title.value, slug: slug.value || undefined, description: desc.value, author: author.value,
            language: lang.value, categories: cat.get() ? [cat.get()] : [], ownerEmail: ownerEmail.value, ownerName: author.value,
            explicit: explicit.checked,
          });
          await refreshPodcasts();
          toast('Show created. Add the artwork next.');
          go(`#/show/${podcast.id}/details`);
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('h2', null, 'Start a new show'),
  h('p', { class: 'muted' }, 'You can change everything except the feed address later.'),
  field('Title', title),
  field('Feed address', slug, 'Lowercase letters, numbers and dashes. This can’t change once the show is listed.'),
  h('p', { class: 'preview', style: 'margin-top:-8px;margin-bottom:16px' }, h('b', null, 'Your feed'), preview),
  field('Description', desc),
  h('div', { class: 'row' }, field('Author', author), h('div', { class: 'field' }, h('label', { for: (lang.id = 'new-lang') }, 'Language'), lang, langList)),
  h('div', { class: 'row' }, field('Category', cat.el), field('Owner email', ownerEmail, 'Not shown to listeners in most apps.')),
  h('label', { class: 'check' }, explicit, 'Explicit content'),
  err,
  h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Create show')));

  return h('div', { class: 'page' }, h('div', { class: 'page-head' }, h('h1', null, 'Start a new show')), form);
}

// Stats prefixes: one checkbox per service, ID fields where needed, order for the chain
async function tabPrefixes(p, canEdit, reload) {
  const [cfg, eps] = await Promise.all([
    api('GET', `/api/podcasts/${p.id}/prefixes`),
    api('GET', `/api/podcasts/${p.id}/episodes`),
  ]);
  const sample = eps.episodes.find((e) => e.enclosure_url)?.enclosure_url ?? `${p.mediaUrl}audio/episode.mp3`;

  // Working copy: every service appears once (custom may appear several times).
  let rows = cfg.services.filter((s) => s.key !== 'custom').map((s) => {
    const saved = cfg.settings.find((x) => x.serviceKey === s.key);
    return { serviceKey: s.key, enabled: !!saved?.enabled, paramValue: saved?.paramValue ?? '', position: saved?.position ?? 100 + cfg.services.indexOf(s) };
  });
  rows.push(...cfg.settings.filter((x) => x.serviceKey === 'custom').map((x) => ({ ...x, paramValue: x.paramValue ?? '' })));
  rows.sort((a, b) => a.position - b.position);
  // Ticked services first, in chain order; the rest below.
  const settle = () => { rows = [...rows.filter((r) => r.enabled), ...rows.filter((r) => !r.enabled)]; };
  settle();
  let altEnclosures = cfg.prefixAlternateEnclosures;

  const svc = (k) => cfg.services.find((s) => s.key === k);
  const list = h('ul', { class: 'prefixes' });
  const preview = h('div', { class: 'preview' });
  const err = formError();

  const chain = () => rows.filter((r) => r.enabled).map((r) => {
    const s = svc(r.serviceKey);
    if (s.key === 'custom') return r.paramValue ? (r.paramValue.endsWith('/') ? r.paramValue : r.paramValue + '/') : 'https://…/';
    return s.template.replace('{param}', r.paramValue || `{${s.paramLabel}}`);
  });
  const strip = (u) => u.replace(/^https?:\/\//i, '');
  const drawPreview = () => {
    const c = chain();
    let out = sample;
    for (let i = c.length - 1; i >= 0; i--) out = c[i] + strip(out);
    preview.replaceChildren(h('b', null, c.length ? 'Episode links will look like this' : 'Episode links (no prefixes)'), out);
  };

  const draw = () => {
    const onCount = rows.filter((r) => r.enabled).length;
    const items = rows.map((r, i) => {
      const s = svc(r.serviceKey);
      const box = h('input', {
        type: 'checkbox',
        checked: r.enabled,
        disabled: !canEdit,
        onchange: () => {
          r.enabled = box.checked;
          // Newly ticked services join the end of the chain.
          rows.splice(i, 1);
          rows.splice(box.checked ? onCount : onCount - 1, 0, r);
          settle();
          draw();
        },
      });
      const param = s.paramLabel ? h('input', {
        type: s.key === 'custom' ? 'url' : 'text',
        value: r.paramValue,
        placeholder: s.key === 'custom' ? 'https://tracking.example.com/prefix/' : '',
        disabled: !canEdit,
        'aria-label': `${s.name} ${s.paramLabel}`,
        oninput: (e) => { r.paramValue = e.target.value; drawPreview(); },
      }) : null;
      return h('li', null,
        h('div', null,
          h('label', { class: 'check' }, box, h('span', null, s.name)),
          param && (r.enabled || s.key === 'custom') ? h('div', { class: 'param' }, h('label', { class: 'hint' }, s.paramLabel), param) : null),
        canEdit ? h('div', { class: 'order' },
          s.key === 'custom' ? h('button', { type: 'button', class: 'quiet', 'aria-label': 'Remove custom prefix', onclick: () => { rows.splice(i, 1); draw(); } }, 'Remove') : null,
          r.enabled && onCount > 1 ? [
            h('button', { type: 'button', class: 'quiet', disabled: i === 0, 'aria-label': `Move ${s.name} earlier`, onclick: () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); } }, '↑'),
            h('button', { type: 'button', class: 'quiet', disabled: i === onCount - 1, 'aria-label': `Move ${s.name} later`, onclick: () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; draw(); } }, '↓'),
          ] : null) : null);
    });
    if (onCount && onCount < rows.length) items.splice(onCount, 0, h('li', { class: 'divider' }, 'Not in use'));
    list.replaceChildren(...items);
    drawPreview();
  };
  draw();

  const alt = h('input', { type: 'checkbox', checked: altEnclosures, disabled: !canEdit, onchange: () => { altEnclosures = alt.checked; } });
  const save = h('button', {
    class: 'primary',
    type: 'button',
    disabled: !canEdit,
    onclick: async () => {
      err.hidden = true;
      save.disabled = true;
      try {
        await api('PUT', `/api/podcasts/${p.id}/prefixes`, {
          settings: rows.map((r, i) => ({ ...r, position: i })),
          prefixAlternateEnclosures: altEnclosures,
        });
        toast('Stats prefixes saved');
        reload();
      } catch (e) {
        showError(err, e);
        save.disabled = false;
      }
    },
  }, 'Save stats prefixes');

  return h('div', { class: 'panel' },
    h('h2', null, 'Stats prefixes'),
    h('p', { class: 'muted' }, 'Measurement services count downloads by sitting in front of each episode’s link. Tick the ones you have an account with. Ticked services run in the order shown; use the arrows to change it.'),
    list,
    canEdit ? h('div', { class: 'actions', style: 'margin-top:4px' },
      h('button', { type: 'button', class: 'quiet', onclick: () => { rows.push({ serviceKey: 'custom', enabled: true, paramValue: '', position: rows.length }); settle(); draw(); } }, 'Add a custom prefix')) : null,
    preview,
    h('div', { class: 'field', style: 'margin-top:16px' },
      h('label', { class: 'check' }, alt, h('span', null, 'Also add prefixes to alternate versions (such as video editions)'))),
    err,
    canEdit ? h('div', { class: 'actions' }, save) : h('p', { class: 'hint' }, 'You have read-only access to this show.'));
}

async function tabPodping(p, canEdit, reload) {
  const st = await api('GET', `/api/podcasts/${p.id}/podping`);
  const toggle = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked: st.enabled,
    disabled: !canEdit,
    onchange: async () => {
      toggle.disabled = true;
      try {
        await api('PUT', `/api/podcasts/${p.id}/podping`, { enabled: toggle.checked });
        toast(toggle.checked ? 'Podping turned on' : 'Podping turned off');
        await refreshPodcasts();
        reload();
      } catch (e) {
        toast(e.message);
        toggle.checked = !toggle.checked;
        toggle.disabled = false;
      }
    },
  });
  const reasons = { update: 'Feed updated', scheduled: 'Live show scheduled', live: 'Went live', liveEnd: 'Live show ended' };
  return h('div', null,
    h('section', { class: 'panel' },
      h('h2', null, 'Podping'),
      h('p', { class: 'muted' }, 'Podping tells podcast apps the moment your feed changes, so new episodes show up in minutes instead of hours. It goes through Podcast Index; there’s nothing to set up.'),
      h('label', { class: 'switch' }, toggle, st.enabled ? 'Podping is on for this show' : 'Podping is off for this show'),
      h('p', { class: 'hint', style: 'margin-top:12px' }, 'Imported shows start with Podping off. Turn it on after your old host redirects to this feed; turning it on announces the feed once.')),
    st.pings.length ? h('section', { class: 'panel', style: 'padding:0' },
      h('h3', { class: 'table-title' }, 'Recent notifications'), h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Change'), h('th', null, 'Result'), h('th', null, 'When'))),
      h('tbody', null, st.pings.map((x) => h('tr', null,
        h('td', null, reasons[x.reason] ?? x.reason),
        h('td', null, x.status === 'sent' ? h('span', { class: 'light on' }, 'Sent')
          : x.status === 'pending' ? h('span', { class: 'light warn' }, x.attempts ? `Retrying (${x.lastError})` : 'Waiting to send')
            : h('span', { class: 'light bad' }, `Gave up: ${x.lastError}`)),
        h('td', { class: 'nowrap' }, fmtDate(x.sentAt ?? x.createdAt, true)))))))) : null);
}

// ───────────── website rebuilds ─────────────

const BUILD_EVENT_LABELS = {
  published: 'New episode published',
  edited: 'Episode edited',
  deleted: 'Episode deleted or unpublished',
  scheduled: 'Scheduled episode goes live',
  show: 'Show details changed',
};

async function siteBuildPanel(p, canEdit) {
  const panel = h('section', { class: 'panel' });
  const draw = (b) => {
    let service = b.service;
    const values = {}; // field key → value typed in this session
    let headers = (b.settings.headerNames ?? []).map((name) => ({ name, value: '' }));
    const err = formError();
    const testMsg = h('p', { class: 'hint', role: 'status' });

    const enabled = h('input', { type: 'checkbox', role: 'switch', checked: b.enabled, disabled: !canEdit });
    const select = h('select', { disabled: !canEdit }, b.services.map((sv) => h('option', { value: sv.id }, sv.name)));
    select.value = service;
    const fieldsBox = h('div');
    const savedFor = (key) => b.service === service && (key === 'url' ? b.saved.url : key === 'token' ? b.saved.token : false);

    const drawFields = () => {
      const sv = b.services.find((x) => x.id === service);
      const same = b.service === service;
      const rows = sv.fields.map((f) => {
        if (f.type === 'headers') {
          const list = h('div', { class: 'header-rows' });
          const drawHeaders = () => list.replaceChildren(...headers.map((hd, i) => h('div', { class: 'row header-row' },
            h('input', { type: 'text', value: hd.name, placeholder: 'Header name', 'aria-label': 'Header name', spellcheck: 'false', oninput: (e) => { hd.name = e.target.value; } }),
            h('input', { type: 'password', value: hd.value, autocomplete: 'off', 'aria-label': 'Header value',
              placeholder: same && b.saved.headers.includes(hd.name) ? 'Saved. Leave blank to keep it.' : 'Value', oninput: (e) => { hd.value = e.target.value; } }),
            h('button', { type: 'button', class: 'quiet', 'aria-label': `Remove header ${hd.name}`, onclick: () => { headers.splice(i, 1); drawHeaders(); } }, 'Remove'))),
            h('button', { type: 'button', class: 'quiet', onclick: () => { headers.push({ name: '', value: '' }); drawHeaders(); } }, 'Add a header'));
          drawHeaders();
          return h('div', { class: 'field wide' }, h('label', null, f.label), list, f.hint ? h('p', { class: 'hint' }, f.hint) : null);
        }
        let input;
        const current = values[f.key] ?? (same && !f.secret ? b.settings[f.key] ?? '' : '');
        if (f.type === 'select') {
          input = h('select', { onchange: (e) => { values[f.key] = e.target.value; } }, f.options.map((o) => h('option', { value: o }, o)));
          input.value = current || f.default || f.options[0];
        } else if (f.type === 'json') {
          input = h('textarea', { rows: 3, placeholder: f.placeholder ?? '', spellcheck: 'false', oninput: (e) => { values[f.key] = e.target.value; } }, current);
        } else {
          input = h('input', {
            type: f.secret ? 'password' : 'text', autocomplete: 'off', spellcheck: 'false', value: f.secret ? values[f.key] ?? '' : current,
            placeholder: f.secret && savedFor(f.key) ? 'Saved. Leave blank to keep it.' : f.placeholder ?? f.default ?? '',
            oninput: (e) => { values[f.key] = e.target.value; },
          });
        }
        return field(f.label, input, f.hint);
      });
      fieldsBox.replaceChildren(
        h('p', { class: 'hint' }, sv.help, sv.docsUrl ? [' ', h('a', { href: sv.docsUrl, target: '_blank', rel: 'noopener' }, 'Their guide')] : null),
        h('div', { class: 'fields-grid' }, rows));
    };
    select.addEventListener('change', () => {
      const had = b.service !== select.value && (b.saved.url || b.saved.token || b.saved.headers.length);
      if (had && b.service === service && !confirm(`Switch to ${select.selectedOptions[0].textContent}? The saved ${b.services.find((x) => x.id === b.service).name} details are replaced when you save.`)) {
        select.value = service;
        return;
      }
      service = select.value;
      for (const k of Object.keys(values)) delete values[k];
      headers = service === b.service ? (b.settings.headerNames ?? []).map((name) => ({ name, value: '' })) : [];
      testMsg.textContent = '';
      drawFields();
    });
    drawFields();

    const events = Object.entries(BUILD_EVENT_LABELS).map(([k, label]) => {
      const cb = h('input', { type: 'checkbox', value: k, checked: b.events.includes(k), disabled: !canEdit });
      return { k, cb, el: h('label', { class: 'check' }, cb, label) };
    });
    const body = () => ({
      enabled: enabled.checked,
      service,
      fields: { ...values, headers: headers.filter((x) => x.name.trim()) },
      events: events.filter((e) => e.cb.checked).map((e) => e.k),
    });

    const form = h('form', {
      onsubmit: (ev) => {
        ev.preventDefault();
        err.hidden = true;
        busy(form, async () => {
          try {
            const r = await api('PUT', `/api/podcasts/${p.id}/site-build`, body());
            toast('Website rebuild settings saved');
            draw(r);
          } catch (e) {
            showError(err, e);
          }
        });
      },
    },
    h('label', { class: 'switch', style: 'margin:4px 0 16px' }, enabled, 'Rebuild the website when the feed changes'),
    h('div', { class: 'fields-grid' }, field('Build service', select)),
    fieldsBox,
    h('div', { class: 'field' }, h('label', null, 'Rebuild when'), h('div', { class: 'check-list' }, events.map((e) => e.el))),
    err,
    canEdit ? h('div', { class: 'actions' },
      h('button', { class: 'primary', type: 'submit' }, 'Save website rebuild'),
      h('button', {
        type: 'button',
        onclick: async () => {
          testMsg.className = 'hint';
          testMsg.textContent = 'Sending a test…';
          try {
            const r = await api('POST', `/api/podcasts/${p.id}/site-build/test`, { service, fields: body().fields });
            testMsg.className = r.result.ok ? 'hint' : 'error';
            testMsg.textContent = r.result.ok ? `The build service answered ${r.result.detail}: a rebuild should be starting.` : `It didn’t work: ${r.result.detail}`;
            historyBox.replaceChildren(history(r.history));
          } catch (e) {
            testMsg.className = 'error';
            testMsg.textContent = e.message;
          }
        },
      }, 'Test'),
      b.saved.url || b.saved.token ? h('button', {
        type: 'button',
        onclick: async () => {
          try {
            const r = await api('POST', `/api/podcasts/${p.id}/site-build/run`);
            toast('Rebuild requested');
            historyBox.replaceChildren(history(r.history));
          } catch (e) {
            toast(e.message);
          }
        },
      }, 'Rebuild now') : null) : null,
    testMsg);

    const trig = { auto: 'Feed changed', manual: 'Rebuild now', test: 'Test' };
    const history = (list) => (list.length ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Why'), h('th', null, 'Result'))),
      h('tbody', null, list.map((x) => h('tr', null,
        h('td', { class: 'nowrap' }, fmtDate(x.sentAt ?? x.createdAt, true)),
        h('td', null, x.trigger === 'auto' ? x.events.map((e) => BUILD_EVENT_LABELS[e] ?? e).join(', ') : trig[x.trigger]),
        h('td', null, x.status === 'sent' ? h('span', { class: 'light on' }, `Started (HTTP ${x.lastStatus})`)
          : x.status === 'pending' ? h('span', { class: 'light warn' }, x.attempts ? `Retrying: ${x.lastError}` : `Waiting until ${new Date(x.nextTryAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`)
            : h('span', { class: 'light bad' }, `Failed${x.attempts > 1 ? ` after ${x.attempts} tries` : ''}: ${x.lastError}`))))))) : h('p', { class: 'hint' }, 'No rebuilds yet.'));
    const historyBox = h('div', null, history(b.history));

    panel.replaceChildren(
      h('h2', null, 'Website rebuild'),
      h('p', { class: 'muted' }, 'When the feed changes, ask your website’s host to rebuild it, so new episodes appear on the site within a few minutes. Several quick changes make one rebuild, about 45 seconds after the last one. This works whether or not Podping is on.'),
      form,
      h('h3', { class: 'table-title', style: 'padding-left:0' }, 'Recent rebuilds'),
      historyBox);
  };
  draw(await api('GET', `/api/podcasts/${p.id}/site-build`));
  return panel;
}

// Live items
async function tabLive(p, canEdit, reload) {
  const { liveItems } = await api('GET', `/api/podcasts/${p.id}/live`);
  const wrap = h('div');
  const statusText = { pending: 'Scheduled', live: 'On air', ended: 'Ended' };

  const setStatus = async (li, status, btn) => {
    if (status === 'ended' && !confirm(`End “${li.title}”? Apps will show it as over.`)) return;
    btn.disabled = true;
    try {
      await api('POST', `/api/podcasts/${p.id}/live/${li.id}/status`, { status });
      toast(status === 'live' ? 'You’re live' : status === 'ended' ? 'Live show ended' : 'Moved back to scheduled');
      await refreshPodcasts();
      reload();
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
    }
  };

  // On air first, then upcoming (soonest first), then past (most recent first).
  const rank = { live: 0, pending: 1, ended: 2 };
  const t = (li) => (li.start ? Date.parse(li.start) : 0);
  const items = liveItems.slice().sort((a, b) =>
    rank[a.status] - rank[b.status] || (a.status === 'ended' ? t(b) - t(a) : t(a) - t(b)));
  const list = h('ul', { class: 'live-list' }, items.map((li) => {
    const btns = [];
    if (canEdit) {
      if (li.status === 'pending') {
        const b = h('button', { type: 'button', class: 'golive', onclick: () => setStatus(li, 'live', b) }, 'Go live');
        btns.push(b);
      }
      if (li.status === 'live') {
        const b = h('button', { type: 'button', class: 'danger solid', onclick: () => setStatus(li, 'ended', b) }, 'End live show');
        btns.push(b);
      }
      if (li.status === 'ended') {
        const b = h('button', { type: 'button', onclick: () => setStatus(li, 'pending', b) }, 'Schedule again');
        btns.push(b);
      }
      btns.push(h('button', { type: 'button', class: 'quiet', onclick: () => openForm(li) }, 'Edit'));
      if (li.status !== 'live') {
        btns.push(h('button', {
          type: 'button',
          class: 'quiet',
          onclick: async () => {
            if (!confirm(`Remove “${li.title}” from the feed?`)) return;
            await api('DELETE', `/api/podcasts/${p.id}/live/${li.id}`);
            toast('Live show removed');
            await refreshPodcasts();
            reload();
          },
        }, 'Remove'));
      }
    }
    return h('li', { class: li.status === 'live' ? 'is-live' : '' },
      h('div', null,
        h('h3', null, li.title, h('span', { class: `pill ${li.status}` }, statusText[li.status])),
        h('p', { class: 'when' }, li.start ? fmtDate(li.start, true) : 'No start time', li.end ? ` until ${fmtDate(li.end, true)}` : ''),
        li.streamUrl ? h('p', { class: 'stream' }, li.streamUrl) : null,
        li.contentLinks.length ? h('p', { class: 'hint' }, li.contentLinks.map((l, i) => [i ? ', ' : '', h('a', { href: l.href, target: '_blank', rel: 'noopener' }, l.text)])) : null),
      h('div', { class: 'btns' }, btns));
  }));

  const formSlot = h('div');
  function openForm(li) {
    const err = formError();
    const title = h('input', { type: 'text', required: true, value: li?.title ?? '' });
    const start = h('input', { type: 'datetime-local', required: true, value: toInputValue(li?.start) });
    const end = h('input', { type: 'datetime-local', value: toInputValue(li?.end) });
    const stream = h('input', { type: 'url', required: true, value: li?.streamUrl ?? '', placeholder: 'https://stream.example.com/live.mp3' });
    const type = h('select', null, [
      ['audio/mpeg', 'MP3 audio'], ['audio/aac', 'AAC audio'], ['audio/ogg', 'Ogg / Opus audio'],
      ['application/x-mpegURL', 'HLS stream (.m3u8)'], ['video/mp4', 'MP4 video'],
    ].map(([v, t]) => h('option', { value: v }, t)));
    type.value = li?.streamType ?? 'audio/mpeg';
    const image = h('input', { type: 'url', value: li?.imageUrl ?? '', placeholder: 'Optional' });
    const desc = h('textarea', null, li?.description ?? '');
    const links = (li?.contentLinks ?? []).concat([{ href: '', text: '' }, { href: '', text: '' }]).slice(0, Math.max(2, (li?.contentLinks?.length ?? 0) + 1));
    const linkRows = links.map((l) => ({
      href: h('input', { type: 'url', value: l.href, placeholder: 'https://youtube.com/live/…', 'aria-label': 'Link address' }),
      text: h('input', { type: 'text', value: l.text, placeholder: 'Watch on YouTube', 'aria-label': 'Link text' }),
    }));

    const form = h('form', {
      class: 'panel',
      onsubmit: (ev) => {
        ev.preventDefault();
        err.hidden = true;
        busy(form, async () => {
          const body = {
            title: title.value,
            start: localIso(start.value),
            end: end.value ? localIso(end.value) : null,
            streamUrl: stream.value,
            streamType: type.value,
            imageUrl: image.value || null,
            description: desc.value,
            contentLinks: linkRows.filter((r) => r.href.value).map((r) => ({ href: r.href.value, text: r.text.value })),
          };
          try {
            if (li) await api('PATCH', `/api/podcasts/${p.id}/live/${li.id}`, body);
            else await api('POST', `/api/podcasts/${p.id}/live`, body);
            toast(li ? 'Live show updated' : 'Live show scheduled');
            await refreshPodcasts();
            reload();
          } catch (e) {
            showError(err, e);
          }
        });
      },
    },
    h('h2', null, li ? `Edit “${li.title}”` : 'Schedule a live show'),
    h('p', { class: 'muted' }, 'This adds the broadcast to your feed so apps can show it as coming up. This site doesn’t stream: use the address of your own stream (Icecast, YouTube and so on).'),
    field('Title', title),
    h('div', { class: 'row' }, field('Starts', start), field('Ends (optional)', end)),
    h('div', { class: 'row' }, field('Stream address', stream), field('Stream type', type)),
    field('Description (optional)', desc),
    field('Image address (optional)', image),
    h('div', { class: 'field' }, h('label', null, 'Links to watch or listen (optional)'),
      linkRows.map((r) => h('div', { class: 'row', style: 'margin-bottom:8px' }, h('div', { style: 'flex:2 1 260px' }, r.href), h('div', { style: 'flex:1 1 160px' }, r.text)))),
    li?.otherTags?.length ? h('p', { class: 'hint' }, `Also kept from the original feed: ${li.otherTags.join(', ')}.`) : null,
    err,
    h('div', { class: 'actions' },
      h('button', { class: 'primary', type: 'submit' }, li ? 'Save changes' : 'Schedule live show'),
      h('button', { type: 'button', onclick: () => formSlot.replaceChildren() }, 'Cancel')));
    formSlot.replaceChildren(form);
    title.focus();
    form.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  wrap.append(
    h('section', { class: 'panel' },
      h('h2', null, 'Live shows'),
      h('p', { class: 'muted' }, p.podping.enabled
        ? 'Going live and ending a show update the feed and send a Podping, so listeners’ apps react right away.'
        : 'Going live and ending a show update the feed. Turn on Podping to alert apps instantly.'),
      items.length ? list : h('p', { class: 'muted' }, 'No live shows scheduled.'),
      canEdit ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => openForm(null) }, 'Schedule a live show')) : null),
    formSlot);
  return wrap;
}

// ───────────── team ─────────────

const ROLE_HELP = [
  ['Owner', 'Everything, including the team, the feed address and deleting the show. One per show.'],
  ['Editor', 'Episodes, show details, stats prefixes, Podping and live shows.'],
  ['Viewer', 'Can look at everything, can’t change anything.'],
];

async function tabTeam(p, canEdit, reload) {
  const { team, me } = await api('GET', `/api/podcasts/${p.id}/team`);
  const isOwner = p.role === 'owner';
  const err = formError();
  const act = async (fn, msg) => {
    err.hidden = true;
    try {
      await fn();
      if (msg) toast(msg);
      await refreshPodcasts();
      reload();
    } catch (e) {
      showError(err, e);
    }
  };

  const rows = team.map((m) => {
    const who = h('div', null, h('b', null, m.displayName || m.email), m.userId === me ? h('span', { class: 'hint' }, ' (you)') : null,
      m.displayName ? h('div', { class: 'hint' }, m.email) : null);
    let roleCell;
    const actions = [];
    if (m.role === 'owner') roleCell = h('span', { class: 'pill' }, 'Owner');
    else if (isOwner) {
      const sel = h('select', { 'aria-label': `Role for ${m.email}` }, h('option', { value: 'editor' }, 'Editor'), h('option', { value: 'viewer' }, 'Viewer'));
      sel.value = m.role;
      sel.addEventListener('change', () => act(() => api('PATCH', `/api/podcasts/${p.id}/team/${m.userId}`, { role: sel.value }), 'Role changed'));
      roleCell = sel;
      actions.push(h('button', {
        type: 'button',
        class: 'quiet',
        onclick: () => {
          if (!confirm(`Make ${m.displayName || m.email} the owner of “${p.title}”? You’ll stay on the team as an editor.`)) return;
          act(() => api('PATCH', `/api/podcasts/${p.id}/team/${m.userId}`, { role: 'owner' }), 'Ownership handed over');
        },
      }, 'Make owner'));
      actions.push(h('button', {
        type: 'button',
        class: 'quiet danger',
        onclick: () => confirm(`Remove ${m.displayName || m.email} from “${p.title}”?`) &&
          act(() => api('DELETE', `/api/podcasts/${p.id}/team/${m.userId}`), 'Removed from the team'),
      }, 'Remove'));
    } else {
      roleCell = h('span', { class: 'pill' }, m.role === 'editor' ? 'Editor' : 'Viewer');
      if (m.userId === me) {
        actions.push(h('button', {
          type: 'button',
          class: 'quiet danger',
          onclick: async () => {
            if (!confirm(`Leave “${p.title}”? You’ll lose access until the owner adds you again.`)) return;
            try {
              await api('DELETE', `/api/podcasts/${p.id}/team/${me}`);
              await refreshPodcasts();
              toast('You left the show');
              go('#/');
            } catch (e) {
              showError(err, e);
            }
          },
        }, 'Leave this show'));
      }
    }
    return h('tr', null, h('td', null, who), h('td', null, roleCell), h('td', { class: 'team-actions' }, actions));
  });

  const parts = [h('section', { class: 'panel' },
    h('h2', null, 'Team'),
    h('p', { class: 'muted' }, isOwner ? 'Everyone here can open this show in their own dashboard.' : 'Everyone who can open this show. Only the owner can change the team.'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'team' },
      h('thead', null, h('tr', null, h('th', null, 'Person'), h('th', null, 'Role'), h('th', null, ''))),
      h('tbody', null, rows))),
    err)];

  if (isOwner) {
    const addErr = formError();
    const email = h('input', { type: 'email', required: true, placeholder: 'name@example.com' });
    const role = h('select', null, h('option', { value: 'editor' }, 'Editor'), h('option', { value: 'viewer' }, 'Viewer'));
    const form = h('form', {
      class: 'panel',
      onsubmit: (ev) => {
        ev.preventDefault();
        addErr.hidden = true;
        busy(form, async () => {
          try {
            await api('POST', `/api/podcasts/${p.id}/team`, { email: email.value, role: role.value });
            toast('Added to the team');
            reload();
          } catch (e) {
            showError(addErr, e);
          }
        });
      },
    },
    h('h2', null, 'Add someone'),
    h('p', { class: 'muted' }, state.me.isAdmin
      ? 'They need an account on this site. Create one on the People page if they don’t have one yet.'
      : 'They need an account on this site. If they don’t have one, ask the site administrator to create it.'),
    h('div', { class: 'row' }, h('div', { class: 'field', style: 'flex:3 1 260px' }, h('label', { for: 'team-email' }, 'Their email'), (email.id = 'team-email', email)), field('Role', role),
      h('div', { class: 'field', style: 'flex:0 0 auto' }, h('button', { class: 'primary', type: 'submit' }, 'Add'))),
    addErr);
    parts.push(form);
  }

  parts.push(h('section', { class: 'panel' }, h('h2', null, 'What each role can do'),
    h('dl', { class: 'facts', style: 'margin-top:12px' }, ROLE_HELP.map(([r, d]) => [h('dt', null, r), h('dd', null, d)]))));
  return h('div', null, parts);
}

/** The old feed's redirect status, with a Check again button for editors. */
function redirectFact(p) {
  const box = h('div');
  const r = p.redirect ?? {};
  const ok = r.status === 'ok';
  const msg = h('span', { class: 'hint', role: 'status' });
  const btn = p.role === 'viewer' ? null : h('button', {
    type: 'button',
    class: 'quiet',
    onclick: async () => {
      btn.disabled = true;
      msg.textContent = 'Checking…';
      try {
        const res = await api('POST', `/api/podcasts/${p.id}/redirect-check`);
        await refreshPodcasts();
        toast(res.result.status === 'ok' ? 'The old feed redirects here' : 'The old feed doesn’t redirect here');
        render();
      } catch (e) {
        msg.textContent = e.message;
        btn.disabled = false;
      }
    },
  }, 'Check again');
  box.append(
    h('span', { class: `light ${ok ? 'on' : r.status === 'temporary' || r.status === 'unreachable' ? 'warn' : r.status ? 'bad' : ''}` },
      r.confirmedAt && r.status === 'none' ? 'The old feed no longer redirects here: it answers directly again, so the redirect was removed at the old host.' : r.detail ?? 'Not checked yet'),
    h('div', { class: 'hint' },
      r.checkedAt ? `Checked ${fmtDate(r.checkedAt, true)}. ` : '',
      r.confirmedAt ? 'Checked again automatically every week; you’ll see a warning at the top of the show if it stops working.' : 'Checked automatically every week once it’s working.'),
    h('div', { class: 'row', style: 'gap:8px;margin-top:4px' }, btn, msg));
  return box;
}

async function feedAndDelete(p) {
  const err = formError();
  const confirmInput = h('input', { type: 'text', autocomplete: 'off', 'aria-label': `Type ${p.slug} to confirm` });
  const del = h('button', {
    class: 'danger solid',
    type: 'button',
    onclick: async () => {
      err.hidden = true;
      if (confirmInput.value !== p.slug) return showError(err, `Type ${p.slug} to confirm.`);
      del.disabled = true;
      try {
        await api('DELETE', `/api/podcasts/${p.id}`);
        await refreshPodcasts();
        toast('Show deleted');
        go('#/');
      } catch (e) {
        showError(err, e);
        del.disabled = false;
      }
    },
  }, 'Delete this show');
  return [
    h('section', { class: 'panel' },
      h('h2', null, 'Feed and show facts'),
      h('p', { class: 'muted' }, 'The feed address can’t be changed once a show is listed, because podcast apps and directories keep it.'),
      h('dl', { class: 'facts' },
        h('dt', null, 'Feed'), h('dd', null, p.feedUrl),
        h('dt', null, 'Media'), h('dd', null, p.mediaUrl),
        h('dt', null, 'Podcast GUID'), h('dd', null, p.podcastGuid ?? '—'),
        h('dt', null, 'Episodes'), h('dd', null, p.episodeCount),
        p.sourceFeedUrl ? [h('dt', null, 'Imported from'), h('dd', null, p.sourceFeedUrl)] : null,
        p.importedAt ? [h('dt', null, 'Imported'), h('dd', null, fmtDate(p.importedAt, true))] : null,
        p.sourceFeedUrl ? [h('dt', null, 'Old feed redirect'), h('dd', null, redirectFact(p))] : null,
        h('dt', null, 'Your access'), h('dd', null, { owner: 'Owner', editor: 'Editor', viewer: 'Viewer (read only)' }[p.role]))),
    p.role !== 'owner' ? null : h('section', { class: 'panel' },
      h('h2', null, 'Delete this show'),
      h('p', { class: 'muted' }, 'Removes the feed, every episode and all copied media from this server. Subscribers following this feed will stop getting episodes. This can’t be undone.'),
      field(`Type ${p.slug} to confirm`, confirmInput),
      err,
      h('div', { class: 'actions' }, del)),
  ];
}

/** Settings: Podping, stats prefixes, the team, feed facts and (owners) deleting the show. */
async function auphonicShowPanel(p, canEdit) {
  const panel = h('section', { class: 'panel' });
  const draw = async () => {
    const a = await api('GET', `/api/podcasts/${p.id}/auphonic?presets=1`);
    const st = a.settings;
    const head = [h('h2', null, 'Audio processing'),
      h('p', { class: 'muted' }, 'Clean up and level new uploads before they’re published, on this server or with Auphonic.')];
    const mode = h('select', { disabled: !canEdit },
      h('option', { value: 'off' }, 'Off'),
      h('option', { value: 'local' }, 'On this server'),
      h('option', { value: 'auphonic' }, 'With Auphonic'));
    mode.value = st.enabled ? st.provider : 'off';
    const sections = h('div');
    // ── on this server
    const lp = h('select', { disabled: !canEdit },
      h('option', { value: 'loudness' }, 'Loudness only'),
      h('option', { value: 'voice' }, 'Voice clean'),
      h('option', { value: 'studio' }, 'Studio voice (AI noise removal, recommended)'),
      h('option', { value: 'custom' }, 'Custom'));
    lp.value = st.localPreset;
    const lo = st.localOptions;
    const format = h('select', { disabled: !canEdit },
      h('option', { value: '64-mono' }, '64 kbps mono (smallest, speech only)'),
      h('option', { value: '128-mono' }, '128 kbps mono'),
      h('option', { value: '128-stereo' }, '128 kbps stereo (standard)'),
      h('option', { value: '256-stereo' }, '256 kbps stereo (music-heavy shows)'));
    format.value = lo.format;
    const target = h('input', { type: 'text', inputmode: 'decimal', value: lo.loudness === 'auto' ? 'auto' : String(lo.loudness), disabled: !canEdit, style: 'max-width:120px' });
    const noise = h('select', { disabled: !canEdit }, h('option', { value: 'off' }, 'Off'), h('option', { value: 'light' }, 'Light'), h('option', { value: 'strong' }, 'Strong'),
      h('option', { value: 'ai' }, 'AI (speech only; reduces music)'));
    noise.value = lo.noise;
    const leveling = h('select', { disabled: !canEdit }, h('option', { value: 'off' }, 'Off'), h('option', { value: 'gentle' }, 'Gentle'), h('option', { value: 'strong' }, 'Strong'),
      h('option', { value: 'adaptive' }, 'Adaptive (follows each speaker)'));
    leveling.value = lo.leveling;
    const rumble = h('input', { type: 'checkbox', checked: lo.rumble, disabled: !canEdit });
    const deess = h('input', { type: 'checkbox', checked: lo.deess, disabled: !canEdit });
    const DESC = {
      loudness: 'Sets the volume to the podcast standard (-16 LUFS stereo, -19 mono) and nothing else.',
      voice: 'Cuts low rumble, reduces background noise, softens harsh “s” sounds, evens out loud and quiet parts, then sets the volume.',
      studio: 'Like Voice clean, but noise is removed by an AI model that handles hiss, fans and room sound much better, and levels follow each speaker so a quiet guest comes up to match the host without lifting the noise between words. It treats music as noise, so intros, outros and music beds are reduced: use Voice clean for shows that have them.',
      custom: 'Choose each step yourself.',
    };
    const lpHint = h('p', { class: 'hint' });
    const customBox = h('div', { class: 'fields-grid', style: 'margin-top:8px' },
      field('Loudness target', target, '“auto” is -16 LUFS for stereo output and -19 for mono. Or type a number from -30 to -10.'),
      field('Noise reduction', noise),
      field('Leveling', leveling, 'Evens out loud and quiet parts. Adaptive follows each speaker and keeps pauses quiet.'),
      h('div', null, h('label', { class: 'check' }, rumble, 'Cut low rumble'), h('label', { class: 'check' }, deess, 'Soften harsh “s” sounds')));
    const localBox = h('div', null,
      a.local?.available ? null : h('p', { class: 'warn-note' }, 'ffmpeg isn’t installed on this server. Update PodSovereign (Site settings) to add it, then come back here.'),
      a.local?.available && a.local.aiNoise === false ? h('p', { class: 'warn-note' }, 'This server’s ffmpeg has no AI noise removal, so Studio voice and the AI option will fail. Light and Strong still work.') : null,
      h('div', { class: 'fields-grid' }, field('Preset', lp), field('Output', format, 'Constant bitrate MP3. Mono halves the file size for single-voice shows.')), lpHint, customBox,
      h('p', { class: 'hint' }, 'Your audio never leaves this server. The episode’s artwork (or the show’s) is embedded in the MP3 as its cover. Nothing is cut, so chapters and transcripts stay in time. The original upload is kept, and each episode has a Reprocess button. Jobs run one at a time, so a long episode can take a few minutes.'));
    // ── Auphonic
    const preset = h('select', { disabled: !canEdit }, h('option', { value: '' }, 'Choose a preset'), a.presets.map((x) => h('option', { value: x.uuid }, x.name)));
    if (st.preset && !a.presets.some((x) => x.uuid === st.preset)) preset.append(h('option', { value: st.preset }, st.presetName ?? st.preset));
    preset.value = st.preset ?? '';
    const transcripts = h('input', { type: 'checkbox', checked: st.transcripts, disabled: !canEdit });
    const chapters = h('select', { disabled: !canEdit },
      h('option', { value: 'ours' }, 'From the episode’s chapter editor'),
      h('option', { value: 'auphonic' }, 'Let Auphonic create them'));
    chapters.value = st.chapters;
    const shownotes = h('input', { type: 'checkbox', checked: st.shownotes, disabled: !canEdit });
    const auphBox = !a.configured
      ? h('p', { class: 'hint' }, state.me.isAdmin ? ['Add your Auphonic API key in ', h('a', { href: '#/site' }, 'Site settings'), ' first.'] : 'An administrator adds the Auphonic API key in Site settings first.')
      : h('div', null,
        h('p', { class: 'muted' }, 'Noise reduction, loudness and everything else come from your Auphonic preset; PodSovereign fills in the episode title, episode number (track), author (artist), podcast name (album), publisher and year.'),
        h('div', { class: 'fields-grid' }, field('Preset', preset, 'Your presets in Auphonic. Episode details sent from here replace the preset’s own title, artist and so on.')),
        h('label', { class: 'check' }, transcripts, 'Make transcripts (uses Auphonic’s speech recognition)'),
        h('div', { class: 'fields-grid', style: 'margin-top:12px' }, field('Chapters', chapters, 'The chapter editor holds chapters you type, import from a .txt or .json file, or read from the MP3. Auphonic’s are made from the speech.')),
        h('label', { class: 'check' }, shownotes, 'Let Auphonic write show notes'),
        h('p', { class: 'hint' }, 'Auphonic’s automatic chapters and show notes need a paid Auphonic plan and use its speech recognition. Its show notes fill an empty description; if the episode already has one, they wait in the editor for you to use or ignore.'),
        a.error ? h('p', { class: 'warn-note' }, a.error) : null);
    const show = () => {
      lpHint.textContent = DESC[lp.value];
      customBox.hidden = lp.value !== 'custom';
      localBox.hidden = mode.value !== 'local';
      auphBox.hidden = mode.value !== 'auphonic';
    };
    mode.onchange = show;
    lp.onchange = show;
    sections.append(localBox, auphBox);
    show();
    const err = formError();
    const form = h('form', {
      onsubmit: (ev) => {
        ev.preventDefault();
        err.hidden = true;
        busy(form, async () => {
          try {
            const body = { enabled: mode.value !== 'off' };
            if (mode.value === 'local') {
              const t = target.value.trim().toLowerCase();
              body.provider = 'local';
              body.localPreset = lp.value;
              body.localOptions = { format: format.value };
              if (lp.value === 'custom') {
                body.localOptions = { format: format.value, loudness: t === 'auto' || t === '' ? 'auto' : Number(t), noise: noise.value, leveling: leveling.value, rumble: rumble.checked, deess: deess.checked };
                if (body.localOptions.loudness !== 'auto' && !Number.isFinite(body.localOptions.loudness)) throw new Error('The loudness target is “auto” or a number such as -16');
              }
            } else if (mode.value === 'auphonic') {
              body.provider = 'auphonic';
              if (a.configured) Object.assign(body, { preset: preset.value || null, transcripts: transcripts.checked, chapters: chapters.value, shownotes: shownotes.checked });
            }
            await api('PUT', `/api/podcasts/${p.id}/auphonic`, body);
            toast('Audio processing settings saved');
          } catch (e) {
            showError(err, e);
          }
        });
      },
    },
    h('div', { class: 'fields-grid' }, field('Process new uploads', mode, 'Applies to uploads from now on. Episodes already published stay as they are until you reprocess them.')),
    sections, err,
    canEdit ? h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save audio processing')) : null);
    panel.replaceChildren(...head, form);
  };
  panel.append(h('h2', null, 'Audio processing'), h('p', { class: 'hint' }, 'Loading…'));
  draw().catch((e) => panel.replaceChildren(h('h2', null, 'Audio processing'), h('p', { class: 'error' }, e.message)));
  return panel;
}

function originalsShowPanel(p, canEdit) {
  const panel = h('section', { class: 'panel' }, h('h2', null, 'Originals of processed episodes'), h('p', { class: 'hint' }, 'Loading…'));
  api('GET', `/api/podcasts/${p.id}/retention`).then((r) => {
    const sel = h('select', { disabled: !canEdit },
      h('option', { value: '' }, r.site ? `Use the site setting (delete after ${r.site} days)` : 'Use the site setting (keep them)'),
      h('option', { value: '0' }, 'Keep them forever'),
      [7, 30, 90, 180, 365].map((d) => h('option', { value: String(d) }, `Delete after ${d} days`)));
    sel.value = r.days === null ? '' : String(r.days);
    if (sel.value !== (r.days === null ? '' : String(r.days))) sel.append(h('option', { value: String(r.days), selected: true }, `Delete after ${r.days} days`)), sel.value = String(r.days);
    const err = formError();
    const form = h('form', {
      onsubmit: (ev) => {
        ev.preventDefault();
        err.hidden = true;
        busy(form, async () => {
          try {
            await api('PUT', `/api/podcasts/${p.id}/retention`, { days: sel.value === '' ? null : Number(sel.value) });
            toast('Saved');
          } catch (e) {
            showError(err, e);
          }
        });
      },
    },
    h('p', { class: 'muted' }, 'When audio is processed, the original upload is kept so you can Reprocess. Deleting old originals frees storage, but those episodes can’t be reprocessed afterwards. The processed audio in your feed is never touched.'),
    field('Keep originals', sel),
    err,
    canEdit ? h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save')) : null);
    panel.replaceChildren(h('h2', null, 'Originals of processed episodes'), form);
  }).catch((e) => panel.replaceChildren(h('h2', null, 'Originals of processed episodes'), h('p', { class: 'error' }, e.message)));
  return panel;
}

function transcriptsShowPanel(p, canEdit) {
  const panel = h('section', { class: 'panel' }, h('h2', null, 'Transcripts on this server'), h('p', { class: 'hint' }, 'Loading…'));
  api('GET', `/api/podcasts/${p.id}/transcription`).then((a) => {
    const head = [h('h2', null, 'Transcripts on this server'),
      h('p', { class: 'muted' }, 'Turn speech into SRT, WebVTT, JSON and text transcripts with whisper, listed in the feed as podcast:transcript so apps can show captions. The audio never leaves this server. You can also make one for a single episode from its Transcripts section.')];
    if (!a.available) {
      panel.replaceChildren(...head, h('p', { class: 'hint' }, 'whisper isn’t installed on this server yet. Run Update now to add it.'));
      return;
    }
    const auto = h('input', { type: 'checkbox', checked: a.settings.auto, disabled: !canEdit });
    const lang = h('input', { type: 'text', value: a.settings.language ?? '', placeholder: a.settings.showLanguage ?? 'en', maxlength: 12, disabled: !canEdit, class: 'short' });
    const err = formError();
    const form = h('form', {
      onsubmit: (ev) => {
        ev.preventDefault();
        err.hidden = true;
        busy(form, async () => {
          try {
            await api('PUT', `/api/podcasts/${p.id}/transcription`, { auto: auto.checked, language: lang.value.trim() || null });
            toast('Transcript settings saved');
          } catch (e) {
            showError(err, e);
          }
        });
      },
    },
    h('label', { class: 'check' }, auto, h('span', null, 'Make a transcript for each new upload', h('span', { class: 'hint' }, ' Starts with audio added from now on; if the show cleans up audio on this server, it waits until that’s done. Older episodes keep what they have.'))),
    h('div', { class: 'fields-grid' }, field('Language', lang, `Leave empty to use the show’s language${a.settings.showLanguage ? ` (${a.settings.showLanguage})` : ''}, or type auto to let whisper detect it. English-only models always use English.`)),
    h('p', { class: 'hint' }, `Model: ${a.model}. An administrator picks it in Site settings → Audio processing.`),
    err,
    canEdit ? h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save transcript settings')) : null);
    panel.replaceChildren(...head, form);
  }).catch((e) => panel.replaceChildren(h('h2', null, 'Transcripts on this server'), h('p', { class: 'error' }, e.message)));
  return panel;
}

async function podchaptersShowPanel(p, canEdit) {
  const panel = h('section', { class: 'panel' });
  const title = h('h2', null, 'AI chapters');
  const intro = h('p', { class: 'muted' }, 'Make chapters with AI when you ask for them, from the episode’s own transcript. In an episode’s Chapters section, choose “Make chapters with AI”. Each chapter maker you turn on here makes its own suggestion to check and edit; nothing is saved until you save the episode.');
  panel.append(title, intro, h('p', { class: 'hint' }, 'Loading…'));
  (async () => {
    const a = await api('GET', `/api/podcasts/${p.id}/podchapters`);
    if (!a.available.podchapters && !a.available.gemini) {
      panel.replaceChildren(title, intro, h('p', { class: 'hint' }, state.me.isAdmin ? ['Add a PodChapters or Gemini API key in ', h('a', { href: '#/site' }, 'Site settings'), ' first.'] : 'An administrator adds a PodChapters or Gemini API key in Site settings first.'));
      return;
    }
    const pcOn = h('input', { type: 'checkbox', checked: a.providers.podchapters, disabled: !canEdit });
    const gemOn = h('input', { type: 'checkbox', checked: a.providers.gemini, disabled: !canEdit });
    const sel = (value, opts) => { const s = h('select', { disabled: !canEdit }, opts.map(([v, t]) => h('option', { value: v }, t))); s.value = value; return s; };
    const style = sel(a.settings.style, [['strict', 'Close to the spoken words'], ['balance', 'Balanced'], ['creative', 'Creative']]);
    const count = sel(a.settings.count, [['fewer', 'Fewer chapters'], ['moderate', 'A moderate number'], ['more', 'More chapters']]);
    const ads = h('input', { type: 'checkbox', checked: a.settings.ads, disabled: !canEdit });
    const links = h('input', { type: 'checkbox', checked: a.settings.links, disabled: !canEdit });
    const err = formError();
    const form = h('form', {
      onsubmit: (ev) => {
        ev.preventDefault();
        err.hidden = true;
        busy(form, async () => {
          try {
            await api('PUT', `/api/podcasts/${p.id}/podchapters`, { style: style.value, count: count.value, ads: ads.checked, links: links.checked, providers: { podchapters: pcOn.checked, gemini: gemOn.checked } });
            toast('AI chapter settings saved');
          } catch (e) {
            showError(err, e);
          }
        });
      },
    },
    h('h3', null, 'Chapter makers'),
    h('label', { class: 'check' }, pcOn, 'PodChapters' + (a.available.podchapters ? '' : ' (no API key in Site settings yet)')),
    h('label', { class: 'check' }, gemOn, 'Gemini' + (a.available.gemini ? '' : ' (no API key in Site settings yet)')),
    h('h3', null, 'Starting options for each run'),
    h('p', { class: 'hint' }, 'These fill in the options on an episode, where you can change them for that run.'),
    h('div', { class: 'fields-grid' }, field('Chapter titles', style, 'How closely titles follow what is said.'), field('Number of chapters', count)),
    h('label', { class: 'check' }, ads, 'Mark ads and sponsor segments (their titles start with “Ad:”)'),
    h('label', { class: 'check' }, links, 'Add links mentioned in the episode to their chapters'),
    err,
    canEdit ? h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save AI chapter settings')) : null);
    panel.replaceChildren(title, intro, form);
  })().catch((e) => panel.replaceChildren(title, h('p', { class: 'error' }, e.message)));
  return panel;
}

// The tab open on a show's Settings page; kept when the page redraws, reset for another show.
let settingsTab = 'podping';
let settingsTabFor = null;

async function tabSettings(p, canEdit, reload) {
  const [feedSection, deleteSection] = await feedAndDelete(p);
  const parts = [
    ['podping', 'Podping', await tabPodping(p, canEdit, reload)],
    ['rebuild', 'Website rebuild', await siteBuildPanel(p, canEdit)],
    ['auphonic', 'Audio processing', h('div', null, await auphonicShowPanel(p, canEdit), transcriptsShowPanel(p, canEdit), originalsShowPanel(p, canEdit))],
    ['podchapters', 'AI chapters', await podchaptersShowPanel(p, canEdit)],
    ['prefixes', 'Stats prefixes', await tabPrefixes(p, canEdit, reload)],
    ['team', 'Team', await tabTeam(p, canEdit, reload)],
    ['feed', 'Feed', feedSection],
    ['delete', 'Delete show', deleteSection],
  ].filter(([, , el]) => el);
  if (settingsTabFor !== p.id) settingsTab = parts[0][0];
  settingsTabFor = p.id;
  const buttons = new Map();
  const panels = new Map();
  const showTab = (id, focus) => {
    if (!panels.has(id)) id = parts[0][0];
    settingsTab = id;
    for (const [k] of parts) {
      const on = k === id;
      buttons.get(k).setAttribute('aria-selected', on ? 'true' : 'false');
      buttons.get(k).tabIndex = on ? 0 : -1;
      panels.get(k).hidden = !on;
    }
    if (focus) buttons.get(id).focus();
  };
  const bar = h('div', { class: 'tabs ep-tabs', role: 'tablist', 'aria-label': 'Settings sections',
    onkeydown: (ev) => {
      const i = parts.findIndex(([k]) => k === settingsTab);
      const to = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? parts.length - 1 : null;
      if (to === null) return;
      ev.preventDefault();
      showTab(parts[(to + parts.length) % parts.length][0], true);
    } },
  parts.map(([k, label]) => {
    const b = h('button', { type: 'button', role: 'tab', id: `st-t-${k}`, 'aria-controls': `section-${k}`, onclick: () => showTab(k) }, label);
    buttons.set(k, b);
    return b;
  }));
  const body = h('div', null, bar, parts.map(([k, , el]) => {
    const panel = h('div', { id: `section-${k}`, class: 'tabpanel settings-section', role: 'tabpanel', 'aria-labelledby': `st-t-${k}`, hidden: true }, el);
    panels.set(k, panel);
    return panel;
  }));
  showTab(settingsTab);
  return body;
}

// ───────────── account & people ─────────────

async function viewAccount() {
  const err = formError();
  const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const next = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 10 });
  const form = h('form', {
    class: 'panel',
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      busy(form, async () => {
        try {
          await api('POST', '/api/me/password', { currentPassword: cur.value, newPassword: next.value });
          form.reset();
          toast('Password changed. Other devices were signed out.');
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('h2', null, 'Change password'),
  h('p', { class: 'muted' }, 'Changing your password signs you out on every other device.'),
  field('Current password', cur),
  field('New password', next, 'At least 10 characters.'),
  err,
  h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Change password')));
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', null, 'Account'), h('p', { class: 'muted' }, state.me.email)),
    form);
}

async function viewPeople() {
  const { users } = await api('GET', '/api/admin/users');
  const err = formError();
  const email = h('input', { type: 'email', required: true });
  const name = h('input', { type: 'text' });
  const pw = h('input', { type: 'text', required: true, minlength: 10, autocomplete: 'off' });
  const admin = h('input', { type: 'checkbox' });
  const form = h('form', {
    class: 'panel',
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      busy(form, async () => {
        try {
          await api('POST', '/api/admin/users', { email: email.value, displayName: name.value, password: pw.value, isAdmin: admin.checked });
          toast('Account created');
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('h2', null, 'Add a podcaster'),
  h('p', { class: 'muted' }, 'They sign in with this email and the starting password, then can change it under Account. They see their own shows and any show they’re added to.'),
  h('div', { class: 'row' }, field('Email', email), field('Name (optional)', name)),
  field('Starting password', pw, 'At least 10 characters. Share it with them privately.'),
  h('div', { class: 'field' }, h('label', { class: 'check' }, admin, h('span', null, 'Make them an administrator too'))),
  err,
  h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Create account')));

  const deleteSlot = h('div');
  function openDelete(u) {
    const owned = u.shows.filter((x) => x.role === 'owner');
    const others = users.filter((x) => x.id !== u.id);
    const dErr = formError();
    let mode = owned.length ? 'transfer' : 'none';
    const to = h('select', null, others.map((x) => h('option', { value: x.id }, x.displayName ? `${x.displayName} (${x.email})` : x.email)));
    to.value = state.me.id;
    const confirmBox = h('input', { type: 'text', autocomplete: 'off', placeholder: 'delete' });
    const choice = (value, labelText, extra) => {
      const r = h('input', { type: 'radio', name: 'del-mode', checked: mode === value });
      r.addEventListener('change', () => { mode = value; });
      return h('label', { class: 'choice' }, r, h('span', null, labelText, extra));
    };
    const del = h('button', { type: 'button', class: 'danger solid' }, `Delete ${u.displayName || u.email}`);
    del.addEventListener('click', async () => {
      dErr.hidden = true;
      if (mode === 'delete' && confirmBox.value.trim().toLowerCase() !== 'delete') return showError(dErr, 'Type delete to confirm deleting their shows.');
      del.disabled = true;
      try {
        const body = mode === 'transfer' ? { shows: 'transfer', transferTo: to.value } : mode === 'delete' ? { shows: 'delete' } : {};
        const r = await api('DELETE', `/api/admin/users/${u.id}`, body);
        toast(r.transferred ? `Account deleted; ${r.transferred} show${r.transferred === 1 ? '' : 's'} handed over` : r.deletedShows ? 'Account and shows deleted' : 'Account deleted');
        await refreshPodcasts();
        render();
      } catch (e) {
        showError(dErr, e);
        del.disabled = false;
      }
    });
    deleteSlot.replaceChildren(h('section', { class: 'panel danger-panel' },
      h('h2', null, `Delete ${u.displayName || u.email}?`),
      h('p', { class: 'muted' }, 'They won’t be able to sign in, and they’re removed from every show’s team. This can’t be undone.'),
      owned.length ? [
        h('p', null, `They own ${owned.length === 1 ? 'one show' : `${owned.length} shows`}: ${owned.map((x) => x.title).join(', ')}.`),
        h('div', { class: 'choices' },
          choice('transfer', 'Give their shows to someone else', h('small', null, 'Episodes, media and feed addresses stay exactly as they are. ', to)),
          choice('delete', 'Delete their shows too', h('small', null, 'Removes the feeds, every episode and all media. Type delete to confirm: ', confirmBox))),
      ] : null,
      dErr,
      h('div', { class: 'actions' }, del, h('button', { type: 'button', onclick: () => deleteSlot.replaceChildren() }, 'Cancel'))));
    deleteSlot.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  const roleLabel = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', null, 'People')),
    h('section', { class: 'panel', style: 'padding:0' }, h('div', { class: 'table-wrap' }, h('table', { class: 'people-table' },
      h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Shows'), h('th', null, 'Joined'), h('th', null, ''))),
      h('tbody', null, users.map((u) => {
        const self = u.id === state.me.id;
        const adminBtn = h('button', {
          type: 'button',
          class: 'quiet',
          disabled: self && u.isAdmin,
          title: self ? 'You can’t remove your own administrator access' : null,
          onclick: async () => {
            if (u.isAdmin && !confirm(`Remove administrator access from ${u.displayName || u.email}?`)) return;
            try {
              await api('PATCH', `/api/admin/users/${u.id}`, { isAdmin: !u.isAdmin });
              toast(u.isAdmin ? 'No longer an administrator' : 'Now an administrator');
              render();
            } catch (e) {
              toast(e.message);
            }
          },
        }, u.isAdmin ? 'Remove admin' : 'Make admin');
        return h('tr', null,
          h('td', null, h('b', null, u.displayName || u.email), u.isAdmin ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'Admin') : null,
            self ? h('span', { class: 'hint' }, ' (you)') : null, u.displayName ? h('div', { class: 'hint' }, u.email) : null),
          h('td', null, u.shows.length
            ? h('ul', { class: 'show-roles' }, u.shows.map((x) => h('li', null, x.title, h('span', { class: 'hint' }, ` · ${roleLabel[x.role]}`))))
            : h('span', { class: 'hint' }, 'None')),
          h('td', { class: 'nowrap' }, fmtDate(u.createdAt)),
          h('td', { class: 'team-actions' }, adminBtn,
            self ? null : h('button', { type: 'button', class: 'quiet danger', onclick: () => openDelete(u) }, 'Delete')));
      }))))),
    deleteSlot,
    h('p', { class: 'hint', style: 'margin:-8px 0 24px' }, 'To let someone work on a show, add them on that show’s Team tab.'),
    form);
}

// ───────────── site settings (admin) ─────────────

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error('That file could not be read'));
  r.readAsDataURL(file);
});

async function refreshSetup() {
  state.setup = await api('GET', '/api/setup');
  applyBranding();
}

let siteTab = 'name';

async function viewSite() {
  const [{ settings: s }, storage, backups, usage] = await Promise.all([api('GET', '/api/admin/site'), api('GET', '/api/admin/storage'), api('GET', '/api/admin/backups'), api('GET', '/api/admin/storage-usage')]);
  const remoteStorage = storage.current.provider !== 'local';

  // Branding: name + logo + favicon
  const nameErr = formError();
  const name = h('input', { type: 'text', value: s.siteName, maxlength: 60, required: true });

  const assetBlock = (kind, label, hint, accept, has) => {
    const err = formError();
    const preview = h('img', { class: `asset-preview ${kind}`, src: `/site/${kind}?v=${state.setup.siteVersion}`, alt: `Current ${label.toLowerCase()}` });
    const file = h('input', {
      type: 'file',
      accept,
      class: 'sr-only',
      onchange: async () => {
        err.hidden = true;
        const f = file.files[0];
        if (!f) return;
        try {
          await api('POST', `/api/admin/site/${kind}`, { dataUrl: await readAsDataUrl(f) });
          await refreshSetup();
          toast(`${label} updated`);
          render();
        } catch (e) {
          showError(err, e);
        }
      },
    });
    const id = `upload-${kind}`;
    file.id = id;
    return h('div', { class: 'asset' },
      preview,
      h('div', null,
        h('h3', null, label),
        h('p', { class: 'hint' }, hint),
        err,
        h('div', { class: 'actions', style: 'margin-top:8px' },
          file,
          h('label', { for: id, class: 'btn', tabindex: 0, role: 'button', onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } } },
            has ? `Replace ${label.toLowerCase()}` : `Upload ${label.toLowerCase()}`),
          has ? h('button', {
            type: 'button',
            class: 'quiet',
            onclick: async () => {
              await api('DELETE', `/api/admin/site/${kind}`);
              await refreshSetup();
              toast(`${label} removed`);
              render();
            },
          }, 'Use the default') : null)));
  };

  const brandForm = h('form', {
    class: 'panel',
    onsubmit: (ev) => {
      ev.preventDefault();
      nameErr.hidden = true;
      busy(brandForm, async () => {
        try {
          await api('PUT', '/api/admin/site', { siteName: name.value });
          await refreshSetup();
          toast('Site name saved');
          render();
        } catch (e) {
          showError(nameErr, e);
        }
      });
    },
  },
  h('h2', null, 'Name and logo'),
  h('p', { class: 'muted' }, 'Shown on the sign-in page, in the sidebar and in browser tabs.'),
  field('Site name', name),
  nameErr,
  h('div', { class: 'actions', style: 'margin:0 0 24px' }, h('button', { class: 'primary', type: 'submit' }, 'Save site name')),
  assetBlock('logo', 'Logo', 'PNG, JPEG, WebP or SVG, up to 1 MB. A square mark works best; it’s shown small next to the site name.', 'image/png,image/jpeg,image/webp,image/svg+xml', s.hasLogo),
  assetBlock('favicon', 'Favicon', 'The browser-tab icon. PNG, SVG or ICO, up to 1 MB; 64×64 or larger.', 'image/png,image/svg+xml,image/x-icon,.ico', s.hasFavicon));

  // Address
  const addrErr = formError();
  const base = h('input', { type: 'url', value: s.publicBaseUrl, required: true, placeholder: 'https://podcasts.example.com' });
  const media = h('input', { type: 'url', value: s.mediaBaseUrl, placeholder: 'Same as the site address' });
  const here = location.origin;
  const useHere = here !== s.publicBaseUrl
    ? h('p', { class: 'hint' }, `You’re viewing this page at ${here}. `,
      h('a', { href: '#', onclick: (e) => { e.preventDefault(); base.value = here; } }, 'Use this address'))
    : null;
  const addrForm = h('form', {
    class: 'panel',
    onsubmit: (ev) => {
      ev.preventDefault();
      addrErr.hidden = true;
      const newBase = base.value.trim().replace(/\/+$/, '');
      try {
        const u = new URL(newBase);
        if (u.pathname !== '/' && u.pathname !== '') return showError(addrErr, `The site address can’t include a path. Use just the address, like ${u.origin}`);
      } catch {
        return showError(addrErr, 'Enter the full address, like https://podcasts.example.com');
      }
      const changing = newBase !== s.publicBaseUrl || media.value.trim().replace(/\/+$/, '') !== s.mediaBaseUrl;
      if (!changing) return toast('No changes to save');
      if (s.showCount && !confirm(
        `Change the address for ${s.showCount} show${s.showCount === 1 ? '' : 's'}?\n\n` +
        'Every feed and media link moves to the new address. Apps already subscribed keep using the old address, ' +
        'so keep the old address pointed at this server: requests that arrive there are redirected to the new one.')) return;
      busy(addrForm, async () => {
        try {
          const { result } = await api('PUT', '/api/admin/site', { publicBaseUrl: newBase, mediaBaseUrl: media.value.trim() || null });
          await refreshSetup();
          toast(result.addressChanged ? `Address saved. ${result.rewrittenShows} show${result.rewrittenShows === 1 ? '' : 's'} updated.` : 'Saved');
          if (new URL(state.setup.publicBaseUrl).origin !== location.origin) {
            alert(`Saved. This site’s address is now ${state.setup.publicBaseUrl}.\n\nMake sure that address reaches this server (DNS or your Cloudflare Tunnel) before sharing feeds.`);
          }
          render();
        } catch (e) {
          showError(addrErr, e);
        }
      });
    },
  },
  h('h2', null, 'Web address'),
  h('p', { class: 'muted' }, 'The address listeners and podcast apps use. Every show’s feed lives at this address followed by /show-name/feed.xml.'),
  field('Site address', base, 'Just the address, without a path, for example https://podcasts.example.com.'),
  useHere,
  remoteStorage
    ? h('p', { class: 'hint' }, `Episode files are served from ${storage.current.publicBase} (see the Media storage tab).`)
    : field('Media address (optional)', media, 'Leave blank to serve episode files from the site address. Set it to a pull-through CDN address that fetches from this server.'),
  s.previousHosts.length ? h('p', { class: 'hint' }, `Requests that reach this server at ${s.previousHosts.join(', ')} are redirected to the current address.`) : null,
  s.showCount ? h('p', { class: 'warn-note' }, 'Changing this after shows are live moves every feed. Subscribers only follow along if the old address still reaches this server.') : null,
  addrErr,
  h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save web address')));

  // Sign-ups
  const reg = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked: s.allowRegistration,
    onchange: async () => {
      reg.disabled = true;
      try {
        await api('PUT', '/api/admin/site', { allowRegistration: reg.checked });
        await refreshSetup();
        toast(reg.checked ? 'Anyone can now create an account' : 'Only admins can add accounts now');
      } catch (e) {
        toast(e.message);
        reg.checked = !reg.checked;
      }
      reg.disabled = false;
    },
  });

  const parts = [
    ['name', 'Name and logo', brandForm],
    ['address', 'Web address', addrForm],
    ['updates', 'Software updates', updatePanel()],
    ['storage', 'Media storage', h('div', null, storagePanel(storage), cleanupSitePanel())],
    ['usage', 'Storage used', usagePanel(usage)],
    ['verify', 'Ownership verification', verifyPanel(s)],
    ['backups', 'Backups', backupsPanel(backups)],
    ['op3', 'OP3 stats', op3Panel(s)],
    ['audio', 'Audio processing', audioSitePanel()],
    ['auphonic', 'Auphonic', auphonicSitePanel(s)],
    ['podchapters', 'PodChapters', podchaptersSitePanel(s)],
    ['gemini', 'Gemini', geminiSitePanel(s)],
    ['psc', 'Podlove chapters', pscCatchupPanel()],
    ['cloudflare', 'Cloudflare cache', cloudflarePanel(s)],
    ['signups', 'Sign-ups', h('section', { class: 'panel' },
      h('h2', null, 'Sign-ups'),
      h('label', { class: 'switch', style: 'margin-top:12px' }, reg, 'Anyone can create an account'),
      h('p', { class: 'hint', style: 'margin-top:8px' }, 'When off, only admins can add podcasters (under People).'))],
  ];
  if (!parts.some(([k]) => k === siteTab)) siteTab = parts[0][0];
  const buttons = new Map();
  const panels = new Map();
  const showTab = (id, focus) => {
    if (!panels.has(id)) id = parts[0][0];
    siteTab = id;
    for (const [k] of parts) {
      const on = k === id;
      buttons.get(k).setAttribute('aria-selected', on ? 'true' : 'false');
      buttons.get(k).tabIndex = on ? 0 : -1;
      panels.get(k).hidden = !on;
    }
    if (focus) buttons.get(id).focus();
  };
  const bar = h('div', { class: 'tabs ep-tabs', role: 'tablist', 'aria-label': 'Site settings sections',
    onkeydown: (ev) => {
      const i = parts.findIndex(([k]) => k === siteTab);
      const to = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? parts.length - 1 : null;
      if (to === null) return;
      ev.preventDefault();
      showTab(parts[(to + parts.length) % parts.length][0], true);
    } },
  parts.map(([k, label]) => {
    const b = h('button', { type: 'button', role: 'tab', id: `ss-t-${k}`, 'aria-controls': `ss-tab-${k}`, onclick: () => showTab(k) }, label);
    buttons.set(k, b);
    return b;
  }));
  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', null, 'Site settings'),
      h('p', { class: 'muted' }, 'These apply to the whole site and every podcaster on it.')),
    bar,
    parts.map(([k, , el]) => {
      const panel = h('div', { id: `ss-tab-${k}`, class: 'tabpanel', role: 'tabpanel', 'aria-labelledby': `ss-t-${k}`, hidden: true }, el);
      panels.set(k, panel);
      return panel;
    }));
  showTab(siteTab);
  return page;
}

// ───────────── storage used ─────────────

function usagePanel(u) {
  const t = u.total;
  const tiles = h('div', { class: 'stat-tiles' },
    [['Storage used, whole site', fmtBytes(t.bytes)], ['Files', fmtNum(t.files)], ['Shows', fmtNum(t.shows)], ['Accounts', fmtNum(t.accounts)]]
      .map(([label, v]) => h('div', { class: 'stat-tile' }, h('span', { class: 'stat-value' }, v), h('span', { class: 'stat-label' }, label))));
  const share = (b) => (t.bytes ? `${Math.round((100 * b) / t.bytes)}%` : '—');
  const rows = [];
  for (const a of u.accounts) {
    rows.push(h('tr', { class: 'usage-account' },
      h('td', null, h('b', null, a.name || a.email), a.name ? h('div', { class: 'hint' }, a.email) : null),
      h('td', { class: 'num' }, fmtNum(a.shows)),
      h('td', { class: 'num' }, fmtNum(a.files)),
      h('td', { class: 'num nowrap' }, a.bytes ? fmtBytes(a.bytes) : '—'),
      h('td', { class: 'num' }, a.bytes ? share(a.bytes) : '—')));
    for (const sh of u.shows.filter((x) => x.ownerId === a.id)) {
      rows.push(h('tr', { class: 'usage-show' },
        h('td', null, h('a', { href: `#/show/${sh.id}` }, sh.title)),
        h('td', null),
        h('td', { class: 'num' }, fmtNum(sh.files)),
        h('td', { class: 'num nowrap' }, sh.bytes ? fmtBytes(sh.bytes) : '—'),
        h('td', { class: 'num' }, sh.bytes ? share(sh.bytes) : '—')));
    }
  }
  return h('section', { class: 'panel' },
    h('h2', null, 'Storage used'),
    h('p', { class: 'muted' }, 'Episode audio, artwork, transcripts and chapter files stored for each show, wherever they’re kept. A show counts toward its owner’s account.'),
    tiles,
    h('div', { class: 'table-wrap', style: 'margin-top:16px' }, h('table', { class: 'usage' },
      h('thead', null, h('tr', null, h('th', null, 'Account and shows'), h('th', { class: 'num' }, 'Shows'), h('th', { class: 'num' }, 'Files'), h('th', { class: 'num' }, 'Storage used'), h('th', { class: 'num' }, 'Share'))),
      h('tbody', null, rows))));
}

// ───────────── backups ─────────────

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = (hr) => new Date(2000, 0, 1, hr).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function backupsPanel(b) {
  const panel = h('section', { class: 'panel', id: 'backups' });
  const reload = async () => {
    const fresh = await api('GET', '/api/admin/backups');
    panel.replaceWith(backupsPanel(fresh));
  };

  // ── Download now
  const dlErr = formError();
  const encrypt = h('input', { type: 'checkbox', checked: b.passphraseSet, disabled: !b.passphraseSet });
  const dlBtn = h('button', {
    type: 'button',
    class: 'primary',
    disabled: !b.pgDump,
    onclick: async () => {
      dlErr.hidden = true;
      dlBtn.disabled = true;
      const label = dlBtn.textContent;
      dlBtn.textContent = 'Creating backup…';
      try {
        const res = await fetch(`/api/admin/backups/download${encrypt.checked ? '?encrypt=1' : ''}`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Backup failed (${res.status})`);
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'podsovereign-backup.sql.gz';
        const url = URL.createObjectURL(await res.blob());
        const a = h('a', { href: url, download: name });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        toast('Backup downloaded');
        reload();
      } catch (e) {
        showError(dlErr, e);
      }
      dlBtn.textContent = label;
      dlBtn.disabled = false;
    },
  }, 'Download a backup now');

  // ── Schedule
  const sch = b.schedule;
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const freq = h('select', null, h('option', { value: 'off' }, 'Off'), h('option', { value: 'daily' }, 'Every day'), h('option', { value: 'weekly' }, 'Once a week'));
  freq.value = sch.frequency;
  const weekday = h('select', null, WEEKDAYS.map((d, i) => h('option', { value: i }, d)));
  weekday.value = String(sch.weekday);
  const hour = h('select', null, Array.from({ length: 24 }, (_, i) => h('option', { value: i }, hourLabel(i))));
  hour.value = String(sch.hour);
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const tzValue = sch.frequency === 'off' && sch.timezone === 'UTC' ? browserTz : sch.timezone;
  const tz = h('select', null, [...new Set(['UTC', tzValue, browserTz, ...zones])].map((z) => h('option', { value: z }, z.replace(/_/g, ' '))));
  tz.value = tzValue;
  const weekdayField = field('Day', weekday);
  const whenFields = h('div', { class: 'fields-grid' }, weekdayField, field('Time', hour), field('Time zone', tz));
  const syncFreq = () => {
    whenFields.hidden = freq.value === 'off';
    weekdayField.hidden = freq.value !== 'weekly';
  };
  freq.addEventListener('change', syncFreq);
  syncFreq();

  // ── Email
  const em = b.email;
  const emailOn = h('input', { type: 'checkbox', role: 'switch', checked: em.enabled });
  const emailTo = h('input', { type: 'email', value: em.to ?? '', placeholder: em.admins.join(', ') || 'admin@example.com' });
  const emailBox = h('div', null,
    field('Send to', emailTo, 'Leave blank to send to every administrator. Backups over 18 MB are too big for email; use a storage provider for those.'),
    em.mailConfigured ? null : h('p', { class: 'warn-note' }, 'Email isn’t set up yet. Add it under “Email for verification codes” above.'));
  const syncEmail = () => { emailBox.hidden = !emailOn.checked; };
  emailOn.addEventListener('change', syncEmail);
  syncEmail();

  // ── Storage provider
  const st = b.storage;
  const storageOn = h('input', { type: 'checkbox', role: 'switch', checked: !!st.provider });
  let chosen = st.provider ?? 'r2';
  let values = { ...st.settings };
  let secretValue = '';
  const providerSel = h('select', {
    onchange: () => {
      chosen = providerSel.value;
      values = chosen === st.provider ? { ...st.settings } : {};
      secretValue = '';
      testResult.replaceChildren();
      drawStorage();
    },
  }, b.providers.map((p) => h('option', { value: p.id }, p.tested ? p.name : `${p.name} (not yet tested)`)));
  providerSel.value = chosen;
  const folder = h('input', { type: 'text', value: st.folder, autocomplete: 'off', spellcheck: 'false' });
  const keep = h('input', { type: 'text', inputmode: 'numeric', value: b.keep });
  const storageFields = h('div');
  const testResult = h('div');
  const storageBody = () => ({ provider: chosen, settings: values, secret: secretValue || undefined, folder: folder.value });
  const drawStorage = () => {
    const p = b.providers.find((x) => x.id === chosen);
    storageFields.replaceChildren(...[
      p.tested ? null : h('p', { class: 'hint' }, 'Built to the provider’s documentation but not yet tried with a real account. If it doesn’t work, please report it on GitHub.'),
      h('div', { class: 'fields-grid' }, providerInputs(p, values, { secretSaved: chosen === st.provider && st.secretSet, onSecret: (v) => { secretValue = v; } })),
      h('p', { class: 'hint' }, h('a', { href: p.docsUrl, target: '_blank', rel: 'noopener' }, `${p.name} setup guide`)),
    ].filter(Boolean));
  };
  drawStorage();
  const testBtn = h('button', {
    type: 'button',
    onclick: async () => {
      testBtn.disabled = true;
      testBtn.textContent = 'Testing…';
      testResult.replaceChildren(h('p', { class: 'hint' }, 'Uploading a small test file…'));
      try {
        const t = await api('POST', '/api/admin/backups/test-bucket', { storage: storageBody() });
        testResult.replaceChildren(h('ul', { class: 'test-steps' }, t.steps.map((x) =>
          h('li', null, h('span', { class: `light ${x.ok ? 'on' : 'bad'}` }, x.step), h('p', { class: 'hint' }, x.detail)))));
      } catch (e) {
        testResult.replaceChildren(h('p', { class: 'error' }, e.message));
      }
      testBtn.textContent = 'Test connection';
      testBtn.disabled = false;
    },
  }, 'Test connection');
  const storageBox = h('div', null,
    h('p', { class: 'hint' }, 'Use a private bucket, separate from your media, with its own access key. Backups are never made public, even where media files are.'),
    h('div', { class: 'fields-grid' }, field('Storage provider', providerSel)),
    storageFields,
    h('div', { class: 'fields-grid' }, field('Folder', folder), field('Backups to keep', keep, 'Older ones in the folder are deleted.')),
    h('div', { class: 'row' }, testBtn, h('span', { class: 'hint' }, 'Tests the settings above without saving them.')),
    testResult);
  const syncStorage = () => { storageBox.hidden = !storageOn.checked; };
  storageOn.addEventListener('change', syncStorage);
  syncStorage();

  // ── Passphrase
  const pass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: b.passphraseSet ? 'Saved. Leave blank to keep it.' : 'At least 12 characters' });

  const err = formError();
  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      const body = {
        frequency: freq.value,
        hour: Number(hour.value),
        weekday: Number(weekday.value),
        timezone: tz.value,
        email: emailOn.checked,
        emailTo: emailTo.value,
        keep: Number(keep.value),
      };
      if (storageOn.checked) body.storage = storageBody();
      else if (st.provider) body.storage = null;
      if (pass.value) body.passphrase = pass.value;
      busy(form, async () => {
        try {
          await api('PUT', '/api/admin/backups', body);
          toast('Backup settings saved');
          reload();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('h3', null, 'Automatic backups'),
  h('p', { class: 'hint' }, 'Sends a copy of the database off this server on a schedule.'),
  h('div', { class: 'fields-grid' }, field('How often', freq)),
  whenFields,
  h('label', { class: 'switch', style: 'margin:16px 0 8px' }, emailOn, 'Email backups'),
  emailBox,
  h('label', { class: 'switch', style: 'margin:16px 0 8px' }, storageOn, 'Upload backups to a storage provider'),
  storageBox,
  h('h3', { style: 'margin-top:24px' }, 'Encryption'),
  h('p', { class: 'hint' }, 'Recommended. With a passphrase, emailed and uploaded backups are encrypted, and downloads can be. Store it somewhere safe: without it, an encrypted backup can’t be restored.'),
  h('div', { class: 'fields-grid' }, field('Passphrase', pass)),
  b.passphraseSet ? h('p', { class: 'hint' }, h('a', {
    href: '#',
    onclick: async (e) => {
      e.preventDefault();
      if (!confirm('Remove the passphrase? Future backups won’t be encrypted.')) return;
      await api('PUT', '/api/admin/backups', { passphrase: '' });
      toast('Passphrase removed');
      reload();
    },
  }, 'Remove the passphrase')) : null,
  err,
  h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, 'Save backup settings')));

  // ── Back up now (to the saved destinations)
  const runMsg = h('p', { class: 'hint', role: 'status' });
  const canSend = (em.enabled && em.mailConfigured) || st.ready;
  const runBtn = h('button', {
    type: 'button',
    disabled: !canSend || !b.pgDump,
    onclick: async () => {
      runBtn.disabled = true;
      runMsg.className = 'hint';
      runMsg.textContent = 'Backing up…';
      try {
        const r = await api('POST', '/api/admin/backups/run');
        toast(r.run.status === 'done' ? 'Backup sent' : 'Backup failed');
        panel.replaceWith(backupsPanel(r));
      } catch (e) {
        runMsg.className = 'error';
        runMsg.textContent = e.message;
        runBtn.disabled = false;
      }
    },
  }, 'Send a backup now');

  // ── History
  const trig = { download: 'Downloaded', manual: 'Sent now', scheduled: 'Scheduled' };
  const where = (run) => {
    if (run.status === 'running') return 'In progress…';
    if (run.trigger === 'download') return run.status === 'done' ? 'Your browser' : run.error;
    const parts = (run.results ?? []).map((x) => (x.ok ? `${x.name ?? (x.to === 'email' ? 'Email' : 'Storage')}: sent` : x.detail));
    return parts.length ? parts.join('; ') : run.error ?? '';
  };
  const history = b.runs.length
    ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'How'), h('th', null, 'Size'), h('th', null, 'Result'))),
      h('tbody', null, b.runs.map((run) => h('tr', null,
        h('td', null, fmtDate(run.createdAt, true)),
        h('td', null, trig[run.trigger] ?? run.trigger, run.encrypted ? h('span', { class: 'pill' }, 'encrypted') : null),
        h('td', null, run.bytes ? fmtBytes(run.bytes) : '—'),
        h('td', null, h('span', { class: `light ${run.status === 'done' ? 'on' : run.status === 'failed' ? 'bad' : 'warn'}` }, where(run))))))))
    : h('p', { class: 'hint' }, 'No backups yet.');

  const nextLine = sch.frequency !== 'off' && sch.nextAt
    ? h('p', { class: 'hint', style: 'margin-top:8px' }, h('span', { class: 'light on' }, `Next automatic backup: ${fmtDate(sch.nextAt, true)}`))
    : null;

  panel.replaceChildren(...[
    h('h2', null, 'Backups'),
    h('p', { class: 'muted' }, 'A backup is a copy of the database: shows, episodes, tags, accounts and settings. Media files aren’t included; they stay in your media storage.'),
    b.pgDump ? null : h('p', { class: 'warn-note' }, 'The backup tool (pg_dump) isn’t installed in this app. Run update.sh to rebuild it.'),
    h('div', { class: 'row', style: 'margin:12px 0 4px' }, dlBtn,
      h('label', { class: 'check' }, encrypt, b.passphraseSet ? 'Encrypt with the backup passphrase' : 'Encrypt (set a passphrase below first)')),
    dlErr,
    nextLine,
    h('hr', { class: 'sep' }),
    form,
    h('hr', { class: 'sep' }),
    h('div', { class: 'row' }, runBtn, h('span', { class: 'hint' }, canSend ? 'Sends one to the saved destinations right away.' : 'Save a destination first.')),
    runMsg,
    h('h3', { class: 'table-title', style: 'padding-left:0' }, 'Recent backups'),
    history,
    h('p', { class: 'hint', style: 'margin-top:12px' }, 'To restore, see “Backups and restore” in the README. Saved passwords and API keys in a backup are encrypted with data/secret.key, so keep a copy of that file too.'),
  ].filter(Boolean));
  return panel;
}

// ───────────── Auphonic key ─────────────

function audioSitePanel() {
  const panel = h('section', { class: 'panel' }, h('h2', null, 'Audio processing'), h('p', { class: 'hint' }, 'Checking…'));
  api('GET', '/api/admin/site/audio').then((a) => {
    panel.replaceChildren(
      h('h2', null, 'Audio processing'),
      h('p', { class: 'muted' }, 'Shows can clean up and level new uploads on this server with ffmpeg, so audio never leaves your machine. Turn it on per show under the show’s Settings → Audio processing.'),
      h('p', null, a.ffmpeg.ok ? h('span', { class: 'light on' }, `ffmpeg ${a.ffmpeg.version ?? ''} is installed`) : h('span', { class: 'light bad' }, 'ffmpeg isn’t installed')),
      ...(a.ffmpeg.ok ? [] : [h('p', { class: 'hint' }, 'Run Update now to get an image that includes ffmpeg.')]),
      ...(a.ffmpeg.ok ? [h('p', null, a.ffmpeg.aiNoise ? h('span', { class: 'light on' }, 'AI noise removal is available') : h('span', { class: 'light bad' }, 'AI noise removal isn’t available in this ffmpeg'))] : []),
      h('p', { class: 'hint' }, a.queued ? `${a.queued} ${a.queued === 1 ? 'job is' : 'jobs are'} waiting or running. They run one at a time.` : 'No jobs waiting.'),
      h('p', { class: 'hint' }, 'A 4-core, 8 GB server handles this comfortably. An hour of audio takes a minute or two.'),
      transcriptionSitePanel());
  }).catch((e) => panel.replaceChildren(h('h2', null, 'Audio processing'), h('p', { class: 'error' }, e.message)));
  return panel;
}

function transcriptionSitePanel() {
  const box = h('div', { class: 'site-transcripts', style: 'margin-top:24px' }, h('h3', { class: 'sub' }, 'Transcripts (whisper)'), h('p', { class: 'hint' }, 'Checking…'));
  let timer = null;
  const mb = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)} GB` : `${n} MB`);
  async function act(method, path, body) {
    try {
      draw(await api(method, path, body));
    } catch (e) {
      toast(e.message);
    }
  }
  function draw(t) {
    clearTimeout(timer);
    const w = t.whisper;
    const downloading = t.downloads.filter((d) => !d.done && !d.error);
    const rows = t.models.map((m) => {
      const d = t.downloads.find((x) => x.model === m.id);
      const active = d && !d.done && !d.error;
      const inUse = t.settings.model === m.id;
      return h('tr', null,
        h('td', null, h('strong', null, m.label), h('div', { class: 'hint' }, `${m.note}. ${mb(m.mb)}, about ${m.ramGb} GB of RAM.`), d?.error ? h('div', { class: 'error' }, d.error) : null),
        h('td', null, m.installedBytes ? (inUse ? h('span', { class: 'light on' }, 'In use') : 'Downloaded') : active ? `Downloading ${d.total ? Math.round((d.bytes / d.total) * 100) : 0}%` : 'Not downloaded'),
        h('td', { class: 'actions-cell' },
          m.installedBytes && !inUse ? h('button', { type: 'button', onclick: () => act('PUT', '/api/admin/site/transcription', { model: m.id }) }, 'Use this') : null,
          !m.installedBytes && !active ? h('button', { type: 'button', onclick: () => act('POST', '/api/admin/site/transcription/download', { model: m.id }) }, 'Download') : null,
          m.installedBytes && !inUse ? h('button', { type: 'button', class: 'quiet', onclick: () => { if (confirm(`Delete the ${m.label} model file?`)) act('DELETE', `/api/admin/site/transcription/models/${m.id}`); } }, 'Delete') : null));
    });
    const threads = h('input', { type: 'number', min: 1, max: 64, value: t.settings.threads ?? '', placeholder: 'auto', style: 'max-width:8em' });
    box.replaceChildren(
      h('h3', { class: 'sub' }, 'Transcripts (whisper)'),
      h('p', { class: 'muted' }, 'whisper turns speech into text on this server. Download a model, then turn on transcripts per show (Settings → Audio processing) or make one from an episode’s Transcripts section. Models come from Hugging Face; that’s the only thing this downloads.'),
      h('p', null, w.ok ? h('span', { class: 'light on' }, 'whisper is installed') : h('span', { class: 'light bad' }, 'whisper isn’t installed')),
      ...(w.ok ? [] : [h('p', { class: 'hint' }, 'Run Update now to get an image that includes whisper.')]),
      h('p', { class: 'hint' }, `This server has ${w.cpus} CPU cores and about ${w.memGb} GB of RAM. Small takes roughly 2 to 3 times the length of the audio on 4 cores; Base is about twice as fast. Jobs run one at a time, taking turns with audio processing.`),
      h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Model'), h('th', null, 'Status'), h('th', null))), h('tbody', null, rows))),
      h('div', { class: 'fields-grid' }, field('Threads', threads, `How many CPU cores whisper uses. Empty picks automatically (${Math.min(w.cpus, 8)} here).`)),
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => act('PUT', '/api/admin/site/transcription', { threads: threads.value === '' ? null : Number(threads.value) }) }, 'Save threads')),
      h('p', { class: 'hint' }, t.queued ? `${t.queued} transcript ${t.queued === 1 ? 'job is' : 'jobs are'} waiting or running.` : 'No transcript jobs waiting.'));
    if (downloading.length || t.queued) timer = setTimeout(() => { if (box.isConnected) api('GET', '/api/admin/site/transcription').then(draw).catch(() => {}); }, 2000);
  }
  api('GET', '/api/admin/site/transcription').then(draw).catch((e) => box.replaceChildren(h('h3', { class: 'sub' }, 'Transcripts (whisper)'), h('p', { class: 'error' }, e.message)));
  return box;
}

function auphonicSitePanel(s) {
  const err = formError();
  const msg = h('p', { class: 'hint', role: 'status' });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: s.auphonic.keySet ? 'Saved. Leave blank to keep it.' : 'Your Auphonic API key' });
  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (!key.value.trim()) return showError(err, 'Paste the key first');
      busy(form, async () => {
        try {
          const t = await api('POST', '/api/admin/site/test-auphonic', { key: key.value });
          await api('PUT', '/api/admin/site', { auphonicKey: key.value });
          toast(`Auphonic connected (${t.account})`);
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('div', { class: 'fields-grid' }, field('Auphonic API key', key)),
  err,
  h('div', { class: 'actions' },
    h('button', { class: 'primary', type: 'submit' }, 'Check and save key'),
    s.auphonic.keySet ? h('button', {
      type: 'button',
      onclick: async () => {
        msg.className = 'hint';
        msg.textContent = 'Checking…';
        try {
          const t = await api('POST', '/api/admin/site/test-auphonic', {});
          msg.textContent = `Connected to Auphonic as ${t.account}.`;
        } catch (e) {
          msg.className = 'error';
          msg.textContent = e.message;
        }
      },
    }, 'Check saved key') : null,
    s.auphonic.keySet ? h('button', {
      type: 'button',
      class: 'quiet',
      onclick: async () => {
        if (!confirm('Remove the Auphonic key? Shows will stop processing new uploads.')) return;
        await api('PUT', '/api/admin/site', { auphonicKey: null });
        toast('Auphonic key removed');
        render();
      },
    }, 'Remove') : null),
  msg);
  return h('section', { class: 'panel' },
    h('h2', null, 'Auphonic'),
    h('p', { class: 'muted' }, 'Process episode audio with your Auphonic presets and get transcripts back. Turn it on for each show under its Settings. Auphonic tells this site when a file is ready, so the site address must be reachable from the internet (your Cloudflare Tunnel does this).'),
    h('p', { class: 'hint', style: 'margin-bottom:12px' }, s.auphonic.keySet
      ? h('span', { class: 'light on' }, 'Key saved')
      : ['Find your API key in your Auphonic account settings (', h('a', { href: 'https://auphonic.com/accounts/settings/#api-key', target: '_blank', rel: 'noopener' }, 'auphonic.com'), ').']),
    form);
}

// One-time catch-up: Podlove chapters for episodes whose chapters were saved before they were added to the feed.
function updatePanel() {
  const panel = h('section', { class: 'panel' });
  const body = h('div');
  panel.append(h('h2', null, 'Software updates'), body);
  let timer = null;
  let sawRestart = false;
  cleanup.push(() => clearTimeout(timer));

  let lastCheck = null;
  const draw = (r) => {
    lastCheck = r.check ?? lastCheck;
    const { state: st } = r;
    const c = lastCheck;
    if (!c) return;
    const err = formError();
    const busyNow = st.state === 'queued' || st.state === 'running';
    const lines = [];
    lines.push(h('p', { class: 'hint' }, 'Running version ', h('strong', null, c.known ? c.current.slice(0, 7) : c.current),
      c.latest && c.latest !== c.current.slice(0, 7) ? [' · latest ', h('strong', null, c.latest)] : null));
    if (c.updateAvailable) {
      lines.push(h('p', { style: 'margin-top:8px' }, h('strong', null, `${c.behindBy} new change${c.behindBy === 1 ? '' : 's'} available`)));
      if (c.changes.length) lines.push(h('ul', { class: 'hint' }, c.changes.map((t) => h('li', null, t))));
    } else if (!c.error && c.known) lines.push(h('p', { class: 'hint' }, h('span', { class: 'light on' }, 'Up to date')));
    else if (!c.known) lines.push(h('p', { class: 'hint' }, 'This copy wasn’t installed with the update script, so it can’t tell whether it is current. “Update now” rebuilds it from the latest version.'));
    if (c.error) lines.push(h('p', { class: 'warn-note' }, c.error));

    const state = busyNow
      ? h('p', { class: 'hint', role: 'status' }, st.message ?? 'Updating…')
      : st.state === 'success' ? h('p', { class: 'hint', role: 'status' }, `${st.message}${st.revisionAfter && st.revisionBefore !== st.revisionAfter ? ` (${st.revisionBefore} → ${st.revisionAfter})` : ''}`)
      : st.state === 'failed' ? h('p', { class: 'error' }, st.message)
      : null;
    const notes = [];
    if (!st.available) notes.push(h('p', { class: 'warn-note' }, 'One-click updates aren’t available here. On the server, run ', h('code', null, 'sudo ./update.sh'), '.'));
    else if (!st.watcherAlive && !busyNow) notes.push(h('p', { class: 'warn-note' }, 'The updater service on the server isn’t running. On the server, run ', h('code', null, 'sudo ./install-updater.sh'), ' once (older installs: in /opt/feedhost).'));

    const check = h('button', { type: 'button', disabled: busyNow, onclick: () => busy(check, async () => {
      err.hidden = true;
      try {
        draw(await api('POST', '/api/admin/update/check'));
        toast('Checked for updates');
      } catch (e) {
        showError(err, e);
      }
    }) }, 'Check for updates');
    const apply = h('button', { type: 'button', class: 'primary', disabled: busyNow || !st.available || !st.watcherAlive, onclick: async () => {
      if (!confirm('Update now? The database is backed up first, then the app restarts. The dashboard is unavailable for a minute or two.')) return;
      err.hidden = true;
      try {
        sawRestart = false;
        draw(await api('POST', '/api/admin/update/apply'));
      } catch (e) {
        showError(err, e);
      }
    } }, st.state === 'running' ? 'Updating…' : st.state === 'queued' ? 'Waiting to start…' : 'Update now');

    body.replaceChildren(...lines, ...(state ? [state] : []), ...notes, err, h('div', { class: 'actions' }, apply, check));
    clearTimeout(timer);
    if (busyNow) timer = setTimeout(poll, 3000);
  };

  async function poll() {
    try {
      const r = await api('GET', '/api/admin/update');
      if (sawRestart && r.state.state !== 'running' && r.state.state !== 'queued') {
        sawRestart = false;
        if (r.state.state === 'success' && !confirm('The update finished. Reload this page to use the new version?')) return draw(r);
        if (r.state.state === 'success') return location.reload();
      }
      draw(r);
    } catch {
      // The app is restarting: keep trying.
      sawRestart = true;
      body.querySelector('[role=status]')?.replaceChildren('The app is restarting…');
      timer = setTimeout(poll, 3000);
    }
  }
  api('GET', '/api/admin/update').then(draw).catch((e) => body.replaceChildren(h('p', { class: 'error' }, e.message)));
  return panel;
}

function pscCatchupPanel() {
  const panel = h('section', { class: 'panel' });
  const title = h('h2', null, 'Podlove chapters for existing episodes');
  const intro = h('p', { class: 'muted' }, 'Saved chapters are now also added to each episode in the feed as Podlove Simple Chapters, for apps that read those. Episodes whose chapters were saved earlier don’t have them yet. This adds them to every such episode, one time. Nothing else about the episodes changes, and running it again does nothing for episodes that already have them.');
  const body = h('div');
  panel.append(title, intro, body);
  let timer = null;
  cleanup.push(() => clearTimeout(timer));
  const draw = (r) => {
    const st = r.state;
    const err = formError();
    const start = h('button', { class: 'primary', type: 'button', disabled: r.pending === 0 || st.running, onclick: async () => {
      err.hidden = true;
      try {
        draw(await api('POST', '/api/admin/psc-catchup'));
      } catch (e) {
        showError(err, e);
      }
    } }, st.running ? 'Working…' : r.pending ? `Add Podlove chapters to ${r.pending} episode${r.pending === 1 ? '' : 's'}` : 'Nothing to add');
    const lines = [];
    if (st.running) lines.push(h('p', { class: 'hint', role: 'status' }, `Working: ${st.done} of ${st.total} episodes checked, ${st.added} updated…`));
    else if (st.finishedAt) lines.push(h('p', { class: 'hint', role: 'status' }, `Done: ${st.added} updated${st.skipped ? `, ${st.skipped} skipped (no chapters file stored on this site, or every chapter hidden)` : ''}${st.failed ? `, ${st.failed} couldn’t be read` : ''}.`));
    for (const pr of st.problems) lines.push(h('p', { class: 'error' }, pr));
    body.replaceChildren(
      h('p', { class: 'hint', style: 'margin-bottom:12px' }, r.pending === 0 && !st.running ? h('span', { class: 'light on' }, 'All episodes with chapters are up to date') : `${r.pending} episode${r.pending === 1 ? '' : 's'} with chapters still need it.`),
      err, h('div', { class: 'actions' }, start), ...lines);
    clearTimeout(timer);
    if (st.running) timer = setTimeout(() => api('GET', '/api/admin/psc-catchup').then(draw).catch(() => {}), 1500);
  };
  api('GET', '/api/admin/psc-catchup').then(draw).catch((e) => body.replaceChildren(h('p', { class: 'error' }, e.message)));
  return panel;
}

function podchaptersSitePanel(s) {
  const err = formError();
  const msg = h('p', { class: 'hint', role: 'status' });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: s.podchapters.keySet ? 'Saved. Leave blank to keep it.' : 'pck_…' });
  const account = (t) => `${t.plan ?? 'your plan'}, ${t.credits} credits left${t.canMakeChapters ? '' : '. This plan can’t make AI chapters'}`;
  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (!key.value.trim()) return showError(err, 'Paste the key first');
      busy(form, async () => {
        try {
          const t = await api('POST', '/api/admin/site/test-podchapters', { key: key.value });
          await api('PUT', '/api/admin/site', { podchaptersKey: key.value });
          toast(`PodChapters connected (${account(t.account)})`);
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('div', { class: 'fields-grid' }, field('PodChapters API key', key)),
  err,
  h('div', { class: 'actions' },
    h('button', { class: 'primary', type: 'submit' }, 'Check and save key'),
    s.podchapters.keySet ? h('button', {
      type: 'button',
      onclick: async () => {
        msg.className = 'hint';
        msg.textContent = 'Checking…';
        try {
          const t = await api('POST', '/api/admin/site/test-podchapters', {});
          msg.textContent = `Connected to PodChapters: ${account(t.account)}.`;
        } catch (e) {
          msg.className = 'error';
          msg.textContent = e.message;
        }
      },
    }, 'Check saved key') : null,
    s.podchapters.keySet ? h('button', {
      type: 'button',
      class: 'quiet',
      onclick: async () => {
        if (!confirm('Remove the PodChapters key? The chapter button will go away.')) return;
        await api('PUT', '/api/admin/site', { podchaptersKey: null });
        toast('PodChapters key removed');
        render();
      },
    }, 'Remove') : null),
  msg);
  return h('section', { class: 'panel' },
    h('h2', null, 'PodChapters'),
    h('p', { class: 'muted' }, 'AI chapters made on request, from an episode’s transcript. Needs a PodChapters plan with AI chapters; each episode costs 0.04 credits per minute of audio.'),
    h('p', { class: 'hint', style: 'margin-bottom:12px' }, s.podchapters.keySet
      ? h('span', { class: 'light on' }, 'Key saved')
      : ['Create a key in PodChapters under Settings → API & MCP (', h('a', { href: 'https://podchapters.com/app/settings/api-keys', target: '_blank', rel: 'noopener' }, 'podchapters.com'), ').']),
    form);
}

function geminiSitePanel(s) {
  const err = formError();
  const msg = h('p', { class: 'hint', role: 'status' });
  const key = h('input', { type: 'password', autocomplete: 'off', placeholder: s.gemini.keySet ? 'Saved. Leave blank to keep it.' : 'AIza…' });
  const model = h('input', { type: 'text', value: s.gemini.model, autocomplete: 'off' });
  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (!key.value.trim() && !s.gemini.keySet) return showError(err, 'Paste the key first');
      busy(form, async () => {
        try {
          await api('POST', '/api/admin/site/test-gemini', { key: key.value, model: model.value });
          await api('PUT', '/api/admin/site', { ...(key.value.trim() ? { geminiKey: key.value } : {}), geminiModel: model.value });
          toast('Gemini connected');
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('div', { class: 'fields-grid' }, field('Gemini API key', key), field('Model', model, 'A Flash-class model is fast and costs cents per episode.')),
  err,
  h('div', { class: 'actions' },
    h('button', { class: 'primary', type: 'submit' }, 'Check and save'),
    s.gemini.keySet ? h('button', {
      type: 'button',
      class: 'quiet',
      onclick: async () => {
        if (!confirm('Remove the Gemini key? Gemini will stop being offered for chapters.')) return;
        await api('PUT', '/api/admin/site', { geminiKey: null });
        toast('Gemini key removed');
        render();
      },
    }, 'Remove key') : null),
  msg);
  return h('section', { class: 'panel' },
    h('h2', null, 'Gemini'),
    h('p', { class: 'muted' }, 'Makes chapters from an episode’s transcript when you ask. The transcript is sent to Google; check the data-use terms for your API plan.'),
    h('p', { class: 'hint', style: 'margin-bottom:12px' }, s.gemini.keySet
      ? h('span', { class: 'light on' }, 'Key saved')
      : ['Create a key in Google AI Studio (', h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener' }, 'aistudio.google.com'), ').']),
    form);
}

// ───────────── Cloudflare cache clearing ─────────────

function cloudflarePanel(s) {
  const c = s.cloudflare;
  const err = formError();
  const msg = h('p', { class: 'hint', role: 'status' });
  const zone = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, value: c.zoneId, placeholder: '32 letters and numbers', maxlength: 32 });
  const token = h('input', { type: 'password', autocomplete: 'off', placeholder: c.tokenSet ? 'Saved. Leave blank to keep it.' : 'API token with Cache Purge permission' });
  const result = (t) => `Connected to ${t.zone}.${t.coversMedia ? '' : ` Your media address (${t.mediaHost}) isn’t in this domain, so its files can’t be cleared with it.`}`;
  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (!zone.value.trim() || (!token.value.trim() && !c.tokenSet)) return showError(err, 'Enter the zone ID and API token');
      busy(form, async () => {
        try {
          const t = await api('POST', '/api/admin/site/test-cloudflare', { zoneId: zone.value, token: token.value });
          await api('PUT', '/api/admin/site', { cfZoneId: zone.value, ...(token.value.trim() ? { cfApiToken: token.value } : {}) });
          toast('Cloudflare cache clearing saved');
          msg.className = t.coversMedia ? 'hint' : 'error';
          msg.textContent = result(t);
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('div', { class: 'fields-grid' },
    field('Zone ID', zone, 'On the Overview page of the domain your media is served from, in the Cloudflare dashboard.'),
    field('API token', token, 'Create one under My Profile → API Tokens with the permission Zone → Cache Purge → Purge, for that domain.')),
  err,
  h('div', { class: 'actions' },
    h('button', { class: 'primary', type: 'submit' }, 'Check and save'),
    c.tokenSet ? h('button', {
      type: 'button',
      onclick: async () => {
        msg.className = 'hint';
        msg.textContent = 'Checking…';
        try {
          const t = await api('POST', '/api/admin/site/test-cloudflare', {});
          msg.className = t.coversMedia ? 'hint' : 'error';
          msg.textContent = result(t);
        } catch (e) {
          msg.className = 'error';
          msg.textContent = e.message;
        }
      },
    }, 'Check saved settings') : null,
    c.tokenSet ? h('button', {
      type: 'button',
      class: 'quiet',
      onclick: async () => {
        if (!confirm('Stop clearing replaced files from Cloudflare’s cache?')) return;
        await api('PUT', '/api/admin/site', { cfZoneId: null, cfApiToken: null });
        toast('Cloudflare cache clearing removed');
        render();
      },
    }, 'Remove') : null),
  msg);
  return h('section', { class: 'panel' },
    h('h2', null, 'Cloudflare cache'),
    h('p', { class: 'muted' }, 'Processed audio and transcripts keep the upload’s exact name (ru053.mp3). When a new version replaces one, for example after Reprocess or writing chapters into the MP3, this clears the old copy from Cloudflare’s cache so listeners get the new file.'),
    h('p', { class: 'hint', style: 'margin-bottom:12px' },
      !c.tokenSet ? 'Not set up: a replaced file can keep playing the old version until Cloudflare’s cache expires.'
        : c.lastError ? h('span', { class: 'light bad' }, `Last clearing failed ${fmtDate(c.lastClearedAt, true)}: ${c.lastError}`)
          : c.lastClearedAt ? h('span', { class: 'light on' }, `Set up. Last cleared ${fmtDate(c.lastClearedAt, true)}.`)
            : h('span', { class: 'light on' }, 'Set up. Nothing replaced yet.')),
    form);
}

// ───────────── OP3 token ─────────────

function op3Panel(s) {
  const err = formError();
  const msg = h('p', { class: 'hint', role: 'status' });
  const token = h('input', { type: 'password', autocomplete: 'off', placeholder: s.op3.tokenSet ? 'Saved. Leave blank to keep it.' : 'Paste your OP3 bearer token' });
  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      if (!token.value.trim()) return showError(err, 'Paste the token first');
      busy(form, async () => {
        try {
          await api('POST', '/api/admin/site/test-op3', { token: token.value });
          await api('PUT', '/api/admin/site', { op3Token: token.value });
          toast('OP3 token saved');
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  h('div', { class: 'fields-grid' }, field('OP3 API token', token)),
  err,
  h('div', { class: 'actions' },
    h('button', { class: 'primary', type: 'submit' }, 'Check and save token'),
    s.op3.tokenSet ? h('button', {
      type: 'button',
      onclick: async () => {
        msg.className = 'hint';
        msg.textContent = 'Checking…';
        try {
          await api('POST', '/api/admin/site/test-op3', {});
          msg.textContent = 'OP3 accepts the saved token.';
        } catch (e) {
          msg.className = 'error';
          msg.textContent = e.message;
        }
      },
    }, 'Check saved token') : null,
    s.op3.tokenSet ? h('button', {
      type: 'button',
      class: 'quiet',
      onclick: async () => {
        if (!confirm('Remove the OP3 token? The OP3 Stats tabs will stop showing numbers.')) return;
        await api('PUT', '/api/admin/site', { op3Token: null });
        toast('OP3 token removed');
        render();
      },
    }, 'Remove') : null),
  msg);

  return h('section', { class: 'panel' },
    h('h2', null, 'OP3 stats'),
    h('p', { class: 'muted' }, 'Shows that use the OP3 stats prefix get an OP3 Stats tab with downloads, episodes and apps. One token covers every show on this site.'),
    h('p', { class: 'hint', style: 'margin-bottom:12px' }, s.op3.tokenSet
      ? h('span', { class: 'light on' }, 'Token saved')
      : ['Create a token at ', h('a', { href: 'https://op3.dev/api/keys', target: '_blank', rel: 'noopener' }, 'op3.dev/api/keys'), ', then paste it here.']),
    form);
}

// ───────────── ownership verification + email ─────────────

function verifyPanel(s) {
  const req = h('input', {
    type: 'checkbox',
    role: 'switch',
    checked: s.requireVerification,
    onchange: async () => {
      req.disabled = true;
      try {
        await api('PUT', '/api/admin/site', { requireVerification: req.checked });
        toast(req.checked ? 'Imports now need ownership verification' : 'Verification turned off');
      } catch (e) {
        toast(e.message);
        req.checked = !req.checked;
      }
      req.disabled = false;
    },
  });

  const m = s.smtp;
  const mail = s.mail;
  let provider = mail.provider;
  const err = formError();
  const from = h('input', { type: 'text', value: mail.from, placeholder: `${siteName()} <podcasts@example.com>` });

  // Resend
  const resendKey = h('input', { type: 'password', autocomplete: 'off', placeholder: mail.resendKeySet ? 'Saved. Leave blank to keep it.' : 're_…' });
  const resendBox = h('div', null,
    h('p', { class: 'hint' }, 'Create an API key with Sending access at ',
      h('a', { href: 'https://resend.com/api-keys', target: '_blank', rel: 'noopener' }, 'resend.com/api-keys'),
      ', and verify your domain at ',
      h('a', { href: 'https://resend.com/domains', target: '_blank', rel: 'noopener' }, 'resend.com/domains'),
      '. The From address must be on that domain.'),
    h('div', { class: 'fields-grid' }, field('Resend API key', resendKey)));

  // SMTP
  const hostIn = h('input', { type: 'text', value: m.host, placeholder: 'smtp.example.com', autocomplete: 'off' });
  const sec = h('select', null, h('option', { value: 'starttls' }, 'STARTTLS (usually port 587)'), h('option', { value: 'tls' }, 'TLS (usually port 465)'), h('option', { value: 'none' }, 'None (not recommended)'));
  sec.value = m.security;
  const port = h('input', { type: 'text', inputmode: 'numeric', value: m.port ?? '', placeholder: sec.value === 'tls' ? '465' : '587' });
  sec.addEventListener('change', () => { port.placeholder = sec.value === 'tls' ? '465' : '587'; });
  const user = h('input', { type: 'text', value: m.user, autocomplete: 'off' });
  const pass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: m.passwordSet ? 'Saved. Leave blank to keep it.' : '' });
  const smtpBox = h('div', { class: 'fields-grid' },
    field('Mail server', hostIn), field('Security', sec), field('Port', port), field('Username', user), field('Password', pass));

  const boxes = h('div');
  const drawBox = () => boxes.replaceChildren(provider === 'resend' ? resendBox : smtpBox);
  const choice = (value, label, blurb) => {
    const r = h('input', { type: 'radio', name: 'mail-provider', value, checked: provider === value, onchange: () => { provider = value; err.hidden = true; drawBox(); } });
    return h('label', { class: `provider ${provider === value ? 'chosen' : ''}` }, r, h('span', null, h('b', null, label), h('span', { class: 'hint' }, blurb)));
  };
  const choices = h('div', { class: 'providers', role: 'radiogroup', 'aria-label': 'How email is sent' },
    choice('resend', 'Resend', 'Send through Resend’s API with an API key.'),
    choice('smtp', 'SMTP server', 'Your email provider’s SMTP server (Postmark, SES, Gmail, your host…).'));
  choices.addEventListener('change', () => choices.querySelectorAll('.provider').forEach((el) => el.classList.toggle('chosen', el.querySelector('input').checked)));
  drawBox();

  const form = h('form', {
    onsubmit: (ev) => {
      ev.preventDefault();
      err.hidden = true;
      busy(form, async () => {
        try {
          await api('PUT', '/api/admin/site', provider === 'resend'
            ? { resend: { apiKey: resendKey.value || undefined, from: from.value } }
            : { smtp: { host: hostIn.value, port: port.value, security: sec.value, user: user.value, password: pass.value || undefined, from: from.value } });
          toast('Email settings saved');
          render();
        } catch (e) {
          showError(err, e);
        }
      });
    },
  },
  choices,
  boxes,
  h('div', { class: 'fields-grid' }, field('From', from, 'The sender shown to podcasters, e.g. Studio Name <podcasts@example.com>.')),
  err,
  h('div', { class: 'actions' },
    h('button', { class: 'primary', type: 'submit' }, 'Save email settings'),
    mail.configured ? h('button', {
      type: 'button',
      class: 'quiet',
      onclick: async () => {
        if (!confirm('Remove the email settings? Podcasters will only be able to verify with the feed tag.')) return;
        await api('PUT', '/api/admin/site', { resend: null, smtp: null });
        toast('Email settings removed');
        render();
      },
    }, 'Remove') : null));

  const testTo = h('input', { type: 'email', placeholder: state.me.email, 'aria-label': 'Send the test to' });
  const testMsg = h('p', { class: 'hint', role: 'status' });
  const testBtn = h('button', {
    type: 'button',
    disabled: !mail.configured,
    onclick: async () => {
      testBtn.disabled = true;
      testMsg.className = 'hint';
      testMsg.textContent = 'Sending…';
      try {
        const r = await api('POST', '/api/admin/site/test-email', { to: testTo.value || undefined });
        testMsg.textContent = `Sent to ${r.sentTo}. Check that inbox (and its spam folder).`;
      } catch (e) {
        testMsg.className = 'error';
        testMsg.textContent = e.message;
      }
      testBtn.disabled = false;
    },
  }, 'Send test email');

  return h('section', { class: 'panel' },
    h('h2', null, 'Ownership verification'),
    h('p', { class: 'muted' }, 'Before a show is imported, the person importing it proves they own it: by adding a tag to the feed at their current host, or with a code emailed to the owner address in the feed. Admins can skip it for shows they manage.'),
    h('label', { class: 'switch', style: 'margin:12px 0 20px' }, req, 'Require verification for every import'),
    h('h3', null, 'Email for verification codes'),
    h('p', { class: 'hint', style: 'margin-bottom:12px' }, mail.configured
      ? h('span', { class: 'light on' }, `Email is set up (${mail.provider === 'resend' ? 'Resend' : 'SMTP'})`)
      : 'Optional. Without it, podcasters verify with the feed tag.'),
    form,
    h('div', { class: 'row', style: 'margin-top:16px' }, h('div', { style: 'flex:0 1 280px' }, testTo), testBtn),
    testMsg);
}

// ───────────── media storage ─────────────

/** Form fields for a storage provider, writing into `values` (the secret goes to onSecret). */
function providerInputs(p, values, { secretSaved, onSecret }) {
  return p.fields.map((f) => {
    if (f.type === 'checkbox') {
      const cb = h('input', { type: 'checkbox', checked: values[f.key] ?? f.default ?? false, onchange: () => { values[f.key] = cb.checked; } });
      return h('div', { class: 'field wide' }, h('label', { class: 'check' }, cb, h('span', null, f.label)), f.hint ? h('p', { class: 'hint' }, f.hint) : null);
    }
    if (f.type === 'secret') {
      const inp = h('input', { type: 'password', autocomplete: 'off', placeholder: secretSaved ? 'Saved. Leave blank to keep it.' : '', oninput: (e) => onSecret(e.target.value) });
      return field(f.label, inp, f.hint);
    }
    if (f.type === 'select') {
      const v = values[f.key] ?? f.default ?? '';
      const known = f.options.some((o) => o.value === v);
      const other = h('input', { type: 'text', value: known ? '' : v, placeholder: 'Type the hostname', hidden: known || !f.allowOther, 'aria-label': `${f.label} (other)`, oninput: (e) => { values[f.key] = e.target.value; } });
      const sel = h('select', {
        onchange: () => {
          if (sel.value === '__other') { other.hidden = false; values[f.key] = other.value; other.focus(); } else { other.hidden = true; values[f.key] = sel.value; }
        },
      }, f.options.map((o) => h('option', { value: o.value }, o.label)), f.allowOther ? h('option', { value: '__other' }, 'Other…') : null);
      sel.value = known ? v : f.allowOther ? '__other' : f.options[0].value;
      if (!values[f.key]) values[f.key] = sel.value === '__other' ? '' : sel.value;
      const wrap = field(f.label, sel, f.hint);
      wrap.append(other);
      return wrap;
    }
    if (values[f.key] === undefined && typeof f.default === 'string') values[f.key] = f.default;
    const inp = h('input', { type: 'text', value: values[f.key] ?? '', placeholder: f.placeholder ?? '', autocomplete: 'off', spellcheck: 'false', oninput: (e) => { values[f.key] = e.target.value; } });
    return field(f.label, inp, f.hint);
  });
}

function cleanupSitePanel() {
  const panel = h('section', { class: 'panel' }, h('h2', null, 'Free up space'), h('p', { class: 'hint' }, 'Loading…'));
  const size = (b) => fmtBytes(b);
  function draw(r, note) {
    const sel = h('select', null,
      h('option', { value: '' }, 'Never (keep them)'),
      [7, 30, 90, 180, 365].map((d) => h('option', { value: String(d) }, `After ${d} days`)));
    if (r.days && ![7, 30, 90, 180, 365].includes(r.days)) sel.append(h('option', { value: String(r.days) }, `After ${r.days} days`));
    sel.value = r.days ? String(r.days) : '';
    const pv = r.preview;
    const err = formError();
    panel.replaceChildren(
      h('h2', null, 'Free up space'),
      h('p', { class: 'muted' }, 'When audio is processed, the original upload is kept so an episode can be reprocessed. You can delete originals automatically after a while. The audio in your feeds, artwork, transcripts and chapters are never touched, and a show can override this under its Settings → Audio processing.'),
      h('div', { class: 'fields-grid' }, field('Delete originals of processed episodes', sel, 'Off by default. Once deleted, those episodes can’t be reprocessed or reverted; upload the audio again to process it.')),
      h('div', { class: 'actions' }, h('button', {
        class: 'primary',
        type: 'button',
        onclick: async () => {
          err.hidden = true;
          try {
            draw(await api('PUT', '/api/admin/site/cleanup', { days: sel.value === '' ? null : Number(sel.value) }), 'Saved');
          } catch (e) {
            showError(err, e);
          }
        },
      }, 'Save')),
      err,
      h('h3', { class: 'sub' }, 'What can go now'),
      h('ul', null,
        h('li', null, r.days ? `Originals past ${r.days} days: ${pv.due.files} ${pv.due.files === 1 ? 'file' : 'files'}, ${size(pv.due.bytes)}` : 'Originals past the limit: turn the setting on to see them'),
        h('li', null, `All kept originals of processed episodes: ${pv.kept.files} ${pv.kept.files === 1 ? 'file' : 'files'}, ${size(pv.kept.bytes)}`),
        h('li', null, `Uploads never used in an episode: ${pv.unused.files} ${pv.unused.files === 1 ? 'file' : 'files'}, ${size(pv.unused.bytes)} (removed automatically after 2 days)`)),
      h('p', { class: 'hint' }, 'The check runs every hour.'),
      ...(r.days && pv.due.files ? [h('div', { class: 'actions' }, h('button', {
        type: 'button',
        onclick: async () => {
          if (!confirm(`Delete ${pv.due.files} original ${pv.due.files === 1 ? 'file' : 'files'} (${size(pv.due.bytes)}) now? This can’t be undone.`)) return;
          try {
            const res = await api('POST', '/api/admin/site/cleanup/run');
            draw(res, `Deleted ${res.freed.files} ${res.freed.files === 1 ? 'file' : 'files'}, freeing ${size(res.freed.bytes)}`);
          } catch (e) {
            toast(e.message);
          }
        },
      }, 'Delete them now'))] : []));
    if (note) toast(note);
  }
  api('GET', '/api/admin/site/cleanup').then((r) => draw(r)).catch((e) => panel.replaceChildren(h('h2', null, 'Free up space'), h('p', { class: 'error' }, e.message)));
  return panel;
}

function storagePanel(storage) {
  const panel = h('section', { class: 'panel' });
  const providers = [{ id: 'local', name: 'This server', blurb: 'Files are stored on this server’s disk and served from the site address.', fields: [] }, ...storage.providers];
  const cur = storage.current;
  let chosen = cur.provider;
  const values = { ...cur.settings };
  let secretValue = '';
  const err = formError();
  const results = h('div');

  const move = storage.move;
  const moving = move && (move.status === 'queued' || move.status === 'running');
  const nameOf = (id) => providers.find((p) => p.id === id)?.name ?? id;

  const status = h('div', { class: 'storage-now' },
    h('span', { class: `light ${cur.provider === 'local' ? '' : 'on'}` },
      cur.provider === 'local' ? 'Stored on this server' : `Stored with ${nameOf(cur.provider)}`),
    h('span', { class: 'hint' }, `${storage.media.files} files, ${fmtBytes(storage.media.bytes)}. Served from ${cur.publicBase}`));

  const moveBox = h('div');
  const drawMove = (m) => {
    if (!m) return moveBox.replaceChildren();
    if (m.status === 'queued' || m.status === 'running') {
      const pct = m.total ? Math.round((100 * (m.moved + m.failed)) / m.total) : 2;
      moveBox.replaceChildren(h('div', { class: 'move' },
        h('p', null, h('span', { class: 'light warn' }, `Moving media to ${nameOf(m.to)}: ${m.moved} of ${m.total || '…'} files (${fmtBytes(m.bytes)})`)),
        h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': 'Move progress' }, h('span', { style: `width:${pct}%` })),
        h('p', { class: 'hint' }, 'Shows keep working from the current storage until every file has moved. Imports are paused meanwhile.')));
    } else if (m.status === 'failed') {
      moveBox.replaceChildren(h('p', { class: 'warn-note' }, `The last move to ${nameOf(m.to)} stopped: ${m.error} Your shows are still served from the current storage; fix the problem and save again to retry.`));
    } else moveBox.replaceChildren();
  };
  drawMove(move);
  if (moving) {
    const t = setInterval(async () => {
      try {
        const s2 = await api('GET', '/api/admin/storage');
        drawMove(s2.move);
        if (s2.move && !['queued', 'running'].includes(s2.move.status)) {
          clearInterval(t);
          await refreshSetup();
          toast(s2.move.status === 'done' ? `Media moved to ${nameOf(s2.move.to)}` : 'The move stopped');
          render();
        }
      } catch { /* keep polling */ }
    }, 2000);
    cleanup.push(() => clearInterval(t));
  }

  const picker = h('div', { class: 'providers', role: 'radiogroup', 'aria-label': 'Where media is stored' });
  const fieldsBox = h('div');

  const drawPicker = () => picker.replaceChildren(...providers.map((p) => {
    const input = h('input', {
      type: 'radio', name: 'provider', value: p.id, checked: p.id === chosen, disabled: moving,
      onchange: () => {
        chosen = p.id;
        if (chosen !== cur.provider) { for (const k of Object.keys(values)) delete values[k]; } else Object.assign(values, cur.settings);
        secretValue = '';
        results.replaceChildren();
        err.hidden = true;
        drawPicker();
        drawFields();
      },
    });
    return h('label', { class: `provider ${p.id === chosen ? 'chosen' : ''}` }, input,
      h('span', null, h('b', null, p.name, p.id === cur.provider ? h('span', { class: 'hint' }, ' (current)') : null,
        p.id !== 'local' && p.tested === false ? h('span', { class: 'pill untested', title: 'Built to the provider’s documentation but not yet tried with a real account. Report problems on GitHub.' }, 'Not yet tested') : null),
      h('span', { class: 'hint' }, p.blurb)));
  }));

  const drawFields = () => {
    const p = providers.find((x) => x.id === chosen);
    if (!p || p.id === 'local') {
      fieldsBox.replaceChildren(h('p', { class: 'hint' }, 'To put a pull-through CDN in front of this server, set the media address under Web address.'));
      return;
    }
    const inputs = providerInputs(p, values, { secretSaved: cur.provider === p.id && cur.secretSet, onSecret: (v) => { secretValue = v; } });
    const pub = h('input', { type: 'url', value: values.publicUrl ?? '', placeholder: p.publicUrlPlaceholder, oninput: (e) => { values.publicUrl = e.target.value; } });
    fieldsBox.replaceChildren(
      h('p', { class: 'hint' }, h('a', { href: p.docsUrl, target: '_blank', rel: 'noopener' }, `${p.name} setup guide`)),
      h('div', { class: 'fields-grid' }, inputs),
      field('Public address', pub, p.publicUrlHint));
  };

  const body = () => ({ provider: chosen, settings: values, secret: secretValue || undefined });
  const showSteps = (test) => {
    results.replaceChildren(h('ul', { class: 'test-steps' }, test.steps.map((st) =>
      h('li', null, h('span', { class: `light ${st.ok ? 'on' : 'bad'}` }, st.step), h('p', { class: 'hint' }, st.detail)))));
  };

  const testBtn = h('button', {
    type: 'button',
    disabled: moving,
    onclick: async () => {
      err.hidden = true;
      testBtn.disabled = true;
      testBtn.textContent = 'Testing…';
      results.replaceChildren(h('p', { class: 'hint' }, 'Uploading a small test file…'));
      try {
        const test = await api('POST', '/api/admin/storage/test', body());
        showSteps(test);
        toast(test.ok ? 'Connection works' : 'Connection test failed');
      } catch (e) {
        results.replaceChildren();
        showError(err, e);
      }
      testBtn.disabled = false;
      testBtn.textContent = 'Test connection';
    },
  }, 'Test connection');

  const saveBtn = h('button', {
    type: 'button',
    class: 'primary',
    disabled: moving,
    onclick: async () => {
      err.hidden = true;
      const changingPlace = chosen !== cur.provider;
      if (changingPlace && storage.media.files &&
        !confirm(`Move ${storage.media.files} files (${fmtBytes(storage.media.bytes)}) to ${nameOf(chosen)}?\n\n` +
          'Shows keep working from the current storage during the move, and switch over once every file has been copied. Imports pause until it finishes.' +
          (cur.provider === 'local' ? '\n\nCopies on this server are deleted after the move succeeds.' : ''))) return;
      saveBtn.disabled = true;
      try {
        const res = await fetch('/api/admin/storage', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body()) });
        const data = await res.json();
        if (!res.ok) {
          if (data.test) showSteps(data.test);
          throw new Error(data.error);
        }
        await refreshSetup();
        toast(data.move ? `Moving media to ${nameOf(chosen)}` : 'Storage settings saved');
        render();
      } catch (e) {
        showError(err, e);
        saveBtn.disabled = false;
      }
    },
  }, 'Save storage settings');

  drawPicker();
  drawFields();
  panel.append(
    h('h2', null, 'Media storage'),
    h('p', { class: 'muted' }, 'Where episode audio, video, artwork, transcripts and chapter files are kept. A storage provider serves downloads from its own network instead of this server’s connection.'),
    status,
    moveBox,
    picker,
    fieldsBox,
    results,
    err,
    h('div', { class: 'actions' }, testBtn, saveBtn),
    h('p', { class: 'hint', style: 'margin-top:12px' }, 'Saving runs the same test first and changes nothing if it fails.'));
  return panel;
}

boot().catch((e) => {
  $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-box' },
    h('h1', null, 'The dashboard can’t start'), h('p', { class: 'muted' }, e.message))));
});
