/* Birds admin — vanilla JS, no build step. Every bit of server data is put in
   the page with textContent / attributes, never innerHTML. */
(() => {
  'use strict';

  const app = document.getElementById('app');
  const top = document.querySelector('.top');
  const statusText = document.querySelector('[data-status]');
  const toasts = document.querySelector('.toasts');

  const state = {
    overview: null,
    birds: null,
    birdsStyle: null,
    filter: 'all',
    search: '',
    polling: null,
    knownJobs: new Map(),
  };

  /* ------------------------------------------------------------ helpers -- */

  /** h('div.class#id', {attrs}, ...children) */
  function h(spec, attrs, ...children) {
    const [tag, ...rest] = spec.split(/(?=[.#])/);
    const el = document.createElement(tag || 'div');
    for (const r of rest) {
      if (r[0] === '.') el.classList.add(r.slice(1));
      else if (r[0] === '#') el.id = r.slice(1);
    }
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
      children.unshift(attrs);
      attrs = null;
    }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      // CSSOM, not the style attribute: the admin's CSP forbids inline style attributes.
      else if (k === 'style') el.style.cssText = v;
      else if (k === 'checked') el.checked = Boolean(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: {
        'X-Birds-Admin': '1',
        ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && url !== '/api/login') {
      showLogin();
      throw new Error('Please sign in.');
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function toast(message, kind) {
    const t = h('div.toast', {role: kind === 'error' ? 'alert' : 'status'}, message);
    if (kind === 'error') t.classList.add('error');
    toasts.append(t);
    setTimeout(() => t.remove(), kind === 'error' ? 8000 : 4500);
  }

  async function act(button, fn, done) {
    if (button) button.disabled = true;
    try {
      const out = await fn();
      if (done) toast(done);
      return out;
    } catch (err) {
      toast(err.message, 'error');
      return undefined;
    } finally {
      if (button) button.disabled = false;
    }
  }

  const fmtDate = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
    if (diff < 86400) return `${Math.round(diff / 3600)} h ago`;
    if (diff < 86400 * 7) return `${Math.round(diff / 86400)} d ago`;
    return d.toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'});
  };
  const statusLabel = {
    ready: 'Live', missing: 'No image', queued: 'Queued', generating: 'Generating',
    processing: 'Processing', failed: 'Failed', rejected: 'Rejected',
  };
  const pill = (status) => h(`span.pill.${status}`, statusLabel[status] || status);
  const styleName = (key) => state.overview?.styles.find((s) => s.key === key)?.name || key;
  const art = (src, alt) => (src ? h('img', {src, alt: alt || '', loading: 'lazy', decoding: 'async'}) : h('div.none', 'No image yet'));

  /* ------------------------------------------------------------- router -- */

  function route() {
    const hash = location.hash.replace(/^#\/?/, '') || 'birds';
    const [section, a, b] = hash.split('/').map(decodeURIComponent);
    for (const link of document.querySelectorAll('.tabs a')) {
      link.toggleAttribute('aria-current', false);
      if (link.dataset.tab === (section === 'bird' ? 'birds' : section)) link.setAttribute('aria-current', 'page');
    }
    if (section === 'bird' && a) return showBird(a, b);
    if (section === 'styles') return showStyles(a);
    if (section === 'settings') return showSettings();
    return showBirds();
  }

  function render(...nodes) {
    app.replaceChildren(...nodes);
    app.focus({preventScroll: true});
  }

  /* -------------------------------------------------------------- login -- */

  function showLogin() {
    top.hidden = true;
    stopPolling();
    const err = h('p.error', {role: 'alert'});
    const pw = h('input', {type: 'password', id: 'pw', autocomplete: 'current-password', required: true});
    const form = h('form.panel.login',
      {
        onsubmit: async (e) => {
          e.preventDefault();
          err.textContent = '';
          try {
            await api('POST', '/api/login', {password: pw.value});
            start();
          } catch (ex) {
            err.textContent = ex.message;
            pw.select();
          }
        },
      },
      h('h1', document.querySelector('.brand svg').cloneNode(true), 'Birds admin'),
      h('p.muted', 'Sign in with the admin password from the worker’s .env file.'),
      h('div.field', h('label', {for: 'pw'}, 'Password'), pw),
      err,
      h('button.btn', {type: 'submit'}, 'Sign in'),
    );
    render(form);
    pw.focus();
  }

  /* ----------------------------------------------------------- overview -- */

  async function loadOverview() {
    state.overview = await api('GET', '/api/overview');
    const o = state.overview;
    const bits = [`Site style: ${styleName(o.siteStyle)}`, `Model: ${o.model}`, `Last sync ${fmtDate(o.lastSync)}`];
    if (o.dryRun) bits.push('Generation off (dry run)');
    statusText.textContent = bits.join(' · ');
    trackJobs(o.jobs);
    return o;
  }

  /* --------------------------------------------------------------- jobs -- */

  function trackJobs(jobs) {
    let anyRunning = false;
    for (const j of jobs) {
      const prev = state.knownJobs.get(j.id);
      if (j.status === 'running') anyRunning = true;
      if (prev && prev.status === 'running' && j.status !== 'running') {
        if (j.status === 'done') toast(j.type === 'draft' ? `${j.label.replace(/^Draft: /, 'Draft ready: ')}` : 'Sync finished.');
        else toast(`${j.label} failed: ${j.error}`, 'error');
        onJobFinished(j);
      }
      state.knownJobs.set(j.id, j);
    }
    if (anyRunning) startPolling();
    else stopPolling();
  }

  function startPolling() {
    if (state.polling) return;
    state.polling = setInterval(async () => {
      try {
        const {jobs} = await api('GET', '/api/jobs');
        trackJobs(jobs);
      } catch { /* shown elsewhere */ }
    }, 3000);
  }
  function stopPolling() {
    clearInterval(state.polling);
    state.polling = null;
  }

  function onJobFinished(job) {
    const hash = location.hash;
    if (job.type === 'sync') {
      state.birds = null;
      loadOverview().catch(() => {});
      if (hash.startsWith('#/birds') || hash === '' || hash === '#/') route();
      return;
    }
    state.birds = null;
    if (hash === `#/bird/${encodeURIComponent(job.speciesKey)}/${encodeURIComponent(job.styleKey)}` ||
        (hash === `#/bird/${encodeURIComponent(job.speciesKey)}` && job.styleKey === state.overview?.siteStyle)) {
      route();
    } else if (hash.startsWith('#/birds') || hash === '' || hash === '#/') {
      route();
    }
  }

  /* -------------------------------------------------------------- birds -- */

  async function showBirds() {
    const o = state.overview || (await loadOverview());
    const style = state.birdsStyle || o.siteStyle;
    if (!state.birds || state.birds.styleKey !== style) {
      render(h('p.muted', 'Loading birds…'));
      state.birds = await api('GET', `/api/birds?style=${encodeURIComponent(style)}`);
    }
    const birds = state.birds.birds;

    const filters = [
      ['all', 'All', () => true],
      ['recent', 'Heard recently', (b) => b.inRecent],
      ['missing', 'No image', (b) => b.status !== 'ready'],
      ['drafts', 'Has drafts', (b) => b.draftCount > 0 || b.generating],
      ['failed', 'Failed', (b) => b.status === 'failed'],
    ];
    const grid = h('div.grid');
    const counter = h('span.muted.small');

    function draw() {
      const test = filters.find((f) => f[0] === state.filter)?.[2] || (() => true);
      const q = state.search.trim().toLowerCase();
      const shown = birds.filter((b) => test(b) && (!q || b.commonName.toLowerCase().includes(q) || (b.scientificName || '').toLowerCase().includes(q)));
      counter.textContent = `${shown.length} of ${birds.length}`;
      grid.replaceChildren(
        ...shown.map((b) =>
          h('a.card', {href: `#/bird/${encodeURIComponent(b.speciesKey)}/${encodeURIComponent(style)}`},
            h('div.art.checker', art(b.thumbnailUrl, '')),
            h('div.meta',
              h('div.name', b.commonName),
              h('div.sci', b.scientificName || ' '),
              h('div.badges',
                pill(b.status),
                b.inRecent && h('span.pill.recent', 'Heard'),
                b.generating && h('span.pill.draft', 'Generating…'),
                b.draftCount > 0 && h('span.pill.draft', `${b.draftCount} draft${b.draftCount > 1 ? 's' : ''}`),
              ),
            ),
          )
        )
      );
      if (!shown.length) grid.replaceChildren(h('p.empty', birds.length ? 'No birds match.' : 'No birds yet — run a sync, or add one.'));
    }

    const chips = h('div.chips', filters.map(([key, label]) =>
      h('button.chip', {
        type: 'button',
        'aria-pressed': String(state.filter === key),
        onclick: (e) => {
          state.filter = key;
          for (const c of chips.children) c.setAttribute('aria-pressed', String(c === e.currentTarget));
          draw();
        },
      }, label)
    ));

    const styleSelect = h('select', {
      'aria-label': 'Style',
      onchange: (e) => { state.birdsStyle = e.target.value; state.birds = null; showBirds(); },
    }, o.styles.map((s) => h('option', {value: s.key, selected: s.key === style}, `${s.name}${s.isSiteStyle ? ' (website)' : ''}`)));

    render(
      h('div.title',
        h('div', h('h1', 'Birds'), h('p.muted', `${birds.filter((b) => b.status === 'ready').length} with a live image in ${styleName(style)}.`)),
        h('button.btn', {type: 'button', onclick: addBirdDialog}, 'Add a bird'),
      ),
      h('div.toolbar',
        h('input', {
          type: 'search', placeholder: 'Search birds', value: state.search, 'aria-label': 'Search birds',
          oninput: (e) => { state.search = e.target.value; draw(); },
        }),
        styleSelect,
        chips,
        counter,
      ),
      grid,
    );
    draw();
  }

  function addBirdDialog() {
    const name = h('input', {type: 'text', id: 'nb-name', required: true, placeholder: 'e.g. Varied Thrush'});
    const sci = h('input', {type: 'text', id: 'nb-sci', placeholder: 'e.g. Ixoreus naevius'});
    const style = state.birdsStyle || state.overview.siteStyle;
    const dlg = h('dialog',
      h('form', {
        method: 'dialog',
        onsubmit: async (e) => {
          e.preventDefault();
          const btn = e.submitter;
          const out = await act(btn, () => api('POST', '/api/birds/new/drafts', {
            style, commonName: name.value.trim(), scientificName: sci.value.trim() || undefined,
          }));
          if (out) {
            dlg.close();
            trackJobs([out.job]);
            state.birds = null;
            location.hash = `#/bird/${encodeURIComponent(out.speciesKey)}/${encodeURIComponent(style)}`;
          }
        },
      },
        h('h2', 'Add a bird'),
        h('p.muted.small', `Generates a draft in ${styleName(style)}. It won’t appear on the websites until you publish it, and it will only show up there once BirdNET-Pi hears it.`),
        h('div.field', h('label', {for: 'nb-name'}, 'Common name'), name),
        h('div.field', h('label', {for: 'nb-sci'}, 'Scientific name (optional, helps accuracy)'), sci),
        h('div.row.end',
          h('button.btn.ghost', {type: 'button', onclick: () => dlg.close()}, 'Cancel'),
          h('button.btn', {type: 'submit'}, 'Generate draft'),
        ),
      ),
    );
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    name.focus();
  }

  /* --------------------------------------------------------- bird detail -- */

  async function showBird(speciesKey, styleKey) {
    const o = state.overview || (await loadOverview());
    const style = styleKey || o.siteStyle;
    render(h('p.muted', 'Loading…'));
    const [d, list] = await Promise.all([
      api('GET', `/api/birds/${encodeURIComponent(speciesKey)}?style=${encodeURIComponent(style)}`),
      state.birds?.styleKey === style ? state.birds : api('GET', `/api/birds?style=${encodeURIComponent(style)}`),
    ]);
    state.birds = list;
    if (d.generating) trackJobs([d.generating]);
    const r = d.record;
    const q = `?style=${encodeURIComponent(style)}`;
    const base = `/api/birds/${encodeURIComponent(speciesKey)}`;

    /* header */
    const header = h('div.title',
      h('div',
        h('div.crumbs', h('a', {href: '#/birds'}, '← All birds')),
        h('h1', d.species.commonName),
        d.species.scientificName && h('div.sci', d.species.scientificName),
        h('div.facts',
          pill(r?.status || 'missing'),
          h('span.pill', styleName(style)),
          d.recent && h('span.pill.recent', `Heard ${d.recent.detectionCount}× recently`),
          d.sighting && h('span.pill', `Last heard ${fmtDate(d.sighting.lastSeenAt)}`),
          r?.model && h('span.pill', r.model),
        ),
      ),
      h('div.row',
        h('label.small', {for: 'style-pick', style: 'margin:0'}, 'Style'),
        h('select#style-pick', {
          style: 'width:auto',
          onchange: (e) => { location.hash = `#/bird/${encodeURIComponent(speciesKey)}/${encodeURIComponent(e.target.value)}`; },
        }, o.styles.map((s) => h('option', {value: s.key, selected: s.key === style}, `${s.name}${s.isSiteStyle ? ' (website)' : ''}`))),
      ),
    );

    /* images: live + drafts */
    // Which model to draft with: the default from Settings, or try another.
    const modelPick = h('select', {'aria-label': 'Model for this draft', style: 'width:auto'},
      h('option', {value: ''}, `${o.model} (default)`));
    loadModels().then((list) => {
      for (const m of list.models || []) {
        if (m.id !== o.model) modelPick.append(h('option', {value: m.id}, m.id));
      }
    }).catch(() => {});
    const genBtn = h('button.btn', {
      type: 'button',
      disabled: Boolean(d.generating) || o.dryRun,
      onclick: async (e) => {
        const out = await act(e.currentTarget, () => api('POST', `${base}/drafts`, {style, model: modelPick.value || undefined}));
        if (out) { trackJobs([out.job]); showBird(speciesKey, style); }
      },
    }, d.generating ? 'Generating…' : r?.status === 'ready' ? 'Generate a new draft' : 'Generate draft');

    const shots = [];
    shots.push(h('div.shot.live',
      h('div.art.checker', art(r?.imageUrl, `${d.species.commonName}, live image`)),
      h('div.cap',
        h('div.row', h('strong', 'Live on the websites'), r?.assetVersion ? h('span.muted', `v${r.assetVersion}`) : null),
        r?.status === 'failed' && h('div.small', {style: 'color:var(--danger)'}, r.errorMessage),
        !r?.imageUrl && h('div.muted.small', 'The websites draw a simple built-in silhouette until a draft is published.'),
      ),
    ));
    if (d.generating) {
      shots.push(h('div.shot', h('div.generating', h('div.spinner'), h('div', 'Generating a draft…'), h('div.small', 'Usually 20–60 seconds. You can leave this page.'))));
    }
    for (const dr of d.drafts) {
      shots.push(h('div.shot',
        h('div.art.checker', art(dr.imageUrl, `Draft of ${d.species.commonName}`)),
        h('div.cap',
          h('div.row', h('span.pill.draft', 'Draft'), h('span.muted', fmtDate(dr.createdAt))),
          h('div.muted.small', `${dr.model} · prompt v${dr.promptVersion}`),
          h('div.row',
            h('button.btn.small', {
              type: 'button',
              onclick: async (e) => {
                const ok = await act(e.currentTarget, () => api('POST', `${base}/drafts/${dr.id}/publish${q}`), 'Published — the websites now use this image.');
                if (ok) { state.birds = null; showBird(speciesKey, style); }
              },
            }, 'Publish'),
            h('button.btn.small.danger', {
              type: 'button',
              onclick: async (e) => {
                if (!confirm('Discard this draft? It can’t be recovered.')) return;
                const ok = await act(e.currentTarget, () => api('DELETE', `${base}/drafts/${dr.id}${q}`), 'Draft discarded.');
                if (ok) { state.birds = null; showBird(speciesKey, style); }
              },
            }, 'Discard'),
          ),
          h('details', h('summary', 'Prompt used'), h('pre', dr.prompt), h('a.small', {href: dr.sourceUrl, target: '_blank', rel: 'noopener'}, 'Raw image from the model')),
        ),
      ));
    }
    const images = h('section.panel',
      h('div.panel-head',
        h('h2', 'Images'),
        h('div.row', o.dryRun && h('span.muted.small', 'Generation is off (dry run).'), modelPick, genBtn),
      ),
      h('p.muted.small', 'A draft is never shown on the websites until you publish it. Each generation is one paid image.'),
      h('div.compare', shots),
    );

    /* placement */
    const placement = r?.status === 'ready' ? placementPanel(d, base, q, style) : null;

    /* notes + prompt */
    const notes = h('textarea', {id: 'notes', rows: 4, placeholder: 'e.g. Show the black eye ring and the yellow legs clearly.'}, d.notes);
    const promptPre = h('pre.prompt', d.prompt);
    const promptPanel = h('section.panel',
      h('div.panel-head', h('h2', 'Prompt'), h('a.small', {href: `#/styles/${encodeURIComponent(style)}`}, `Edit the ${styleName(style)} template →`)),
      h('div.field',
        h('label', {for: 'notes'}, 'Notes for this bird'),
        h('p.muted.small', 'Added to the prompt for this bird in every style.'),
        notes,
      ),
      h('div.row',
        h('button.btn.small', {
          type: 'button',
          onclick: async (e) => {
            const ok = await act(e.currentTarget, () => api('PUT', `${base}/notes`, {notes: notes.value}), 'Notes saved.');
            if (ok) {
              const p = await api('POST', '/api/prompt-preview', {style, speciesKey});
              promptPre.textContent = p.prompt;
            }
          },
        }, 'Save notes'),
      ),
      h('details', {style: 'margin-top:.8rem'}, h('summary', 'Full prompt the next draft will use'), promptPre),
    );

    /* versions */
    const versions = d.versions.length
      ? h('section.panel',
        h('h2', 'Published versions'),
        h('p.muted.small', 'Every published image is kept. Make an older one live again if a new one didn’t work out.'),
        h('div.versions', d.versions.map((v) =>
          h(`div.version${v.assetVersion === r?.assetVersion ? '.live' : ''}`,
            h('div.checker', h('img', {src: v.thumbnailUrl, alt: `Version ${v.assetVersion}`, loading: 'lazy'})),
            h('div.cap',
              h('strong', `v${v.assetVersion}`),
              h('span.muted', fmtDate(v.createdAt)),
              v.model && h('span.muted', v.model),
              v.assetVersion === r?.assetVersion
                ? h('span.pill.ready', 'Live')
                : h('button.btn.small.ghost', {
                  type: 'button',
                  onclick: async (e) => {
                    const ok = await act(e.currentTarget, () => api('POST', `${base}/versions/${v.assetVersion}/live${q}`), `Version ${v.assetVersion} is live.`);
                    if (ok) { state.birds = null; showBird(speciesKey, style); }
                  },
                }, 'Make live'),
            ),
          )
        )),
      )
      : null;

    const other = d.otherStyles.length
      ? h('section.panel',
        h('h2', 'In other styles'),
        h('div.versions', d.otherStyles.map((s) =>
          h('a.version', {href: `#/bird/${encodeURIComponent(speciesKey)}/${encodeURIComponent(s.styleKey)}`, style: 'color:inherit;text-decoration:none'},
            h('div.checker', h('img', {src: s.thumbnailUrl, alt: styleName(s.styleKey), loading: 'lazy'})),
            h('div.cap', h('strong', styleName(s.styleKey)), h('span.muted', `v${s.assetVersion}`)),
          )
        )),
      )
      : null;

    render(header, images, placement, h('div.cols', promptPanel, h('div', versions, other)));
  }

  function placementPanel(d, base, q, style) {
    const r = d.record;
    const o = state.overview;
    let scale = r.relativeScale ?? 1;
    let baseline = r.baseline ?? 0.9;
    const savedBaseline = baseline;
    let detected = null; // feet line found by "Find the feet", if used
    const sourceNote = h('span.muted.small', r.baselineSource === 'manual' ? ' · set by hand' : r.baselineSource === 'auto' ? ' · detected' : '');

    const line = h('div.baseline-line');
    const box = h('div.baseline-box.checker', h('img', {src: r.imageUrl, alt: ''}), line);
    const scaleOut = h('output', {for: 'scale'});
    const baseOut = h('output', {for: 'baseline'});
    const scaleIn = h('input', {type: 'range', id: 'scale', min: '0.3', max: '2', step: '0.01', value: String(scale)});
    const baseIn = h('input', {type: 'range', id: 'baseline', min: '0.5', max: '1', step: '0.002', value: String(baseline)});
    const profile = h('select#profile', o.profiles.map((p) => h('option', {value: p, selected: p === r.animationProfile}, p)));
    const facing = h('select#facing',
      h('option', {value: 'right', selected: (r.defaultFacing || 'right') === 'right'}, 'Right'),
      h('option', {value: 'left', selected: r.defaultFacing === 'left'}, 'Left'),
    );

    // Comparison stage: this bird next to another live bird, both on the ground.
    const others = (state.birds?.styleKey === style ? state.birds.birds : [])
      .filter((b) => b.status === 'ready' && b.speciesKey !== r.speciesKey && b.imageUrl);
    const preferred = ['american-robin', 'american-crow', 'song-sparrow', 'dark-eyed-junco'];
    let compareKey = (preferred.map((k) => others.find((b) => b.speciesKey === k)).find(Boolean) || others[0])?.speciesKey;
    const compareSel = others.length
      ? h('select', {
        'aria-label': 'Compare with',
        style: 'width:auto',
        onchange: (e) => { compareKey = e.target.value; draw(); },
      }, others.map((b) => h('option', {value: b.speciesKey, selected: b.speciesKey === compareKey}, b.commonName)))
      : null;
    const stage = h('div.stage', h('div.ground'));

    function placed(img, s, bl, x, label) {
      // px per relativeScale unit: roomy on desktop, still fits two birds on a phone
      const unit = Math.min(150, (stage.clientWidth || 600) / 3.2);
      const size = unit * s;
      const groundY = 230 - 34;
      const el = h('div.bird', {style: `width:${size}px;height:${size}px;left:${x - size / 2}px;top:${groundY - bl * size}px`}, h('img', {src: img, alt: ''}));
      const tag = h('div.tag', {style: `left:${x}px`}, label);
      return [el, tag];
    }
    function draw() {
      scaleOut.textContent = `${scale.toFixed(2)}×`;
      baseOut.textContent = `${Math.round(baseline * 100)}%`;
      line.style.top = `${baseline * 100}%`;
      const w = stage.clientWidth || 600;
      const nodes = [h('div.ground')];
      const cmp = others.find((b) => b.speciesKey === compareKey);
      if (cmp) nodes.push(...placed(cmp.imageUrl, cmp.relativeScale ?? 1, cmp.baseline ?? 0.9, w * 0.32, cmp.commonName));
      nodes.push(...placed(r.imageUrl, scale, baseline, cmp ? w * 0.66 : w / 2, d.species.commonName));
      stage.replaceChildren(...nodes);
    }
    scaleIn.addEventListener('input', () => { scale = Number(scaleIn.value); draw(); });
    baseIn.addEventListener('input', () => { baseline = Number(baseIn.value); sourceNote.textContent = ' · set by hand'; draw(); });
    const findFeet = h('button.btn.small.ghost', {
      type: 'button',
      onclick: async (e) => {
        const out = await act(e.currentTarget, () => api('GET', `${base}/feet${q}`));
        if (!out) return;
        detected = out.baseline;
        baseline = detected;
        baseIn.value = String(detected);
        sourceNote.textContent = ' · detected (not saved yet)';
        draw();
      },
    }, 'Find the feet');
    requestAnimationFrame(draw);
    window.addEventListener('resize', draw, {once: true});

    const save = h('button.btn', {
      type: 'button',
      onclick: async (e) => {
        const body = {relativeScale: scale, animationProfile: profile.value, defaultFacing: facing.value};
        // Only send the ground line if it moved; "detected" stays auto so a
        // later bulk re-detect may still refine it, a hand-set one is kept.
        if (detected !== null && Math.abs(baseline - detected) < 0.0005) body.baseline = 'auto';
        else if (Math.abs(baseline - savedBaseline) >= 0.0005) body.baseline = baseline;
        const ok = await act(e.currentTarget, () => api('PATCH', `${base}${q}`, body), 'Saved — the websites pick this up on their next load.');
        if (ok) state.birds = null;
      },
    }, 'Save placement');

    return h('section.panel',
      h('div.panel-head', h('h2', 'Size & placement'), compareSel && h('div.row', h('span.muted.small', 'Compare with'), compareSel)),
      h('div.placement',
        h('div',
          box,
          h('p.muted.small', {style: 'margin-top:.4rem'}, 'The dashed line is where the feet should touch the ground.'),
        ),
        h('div',
          h('div.field', h('label', {for: 'scale'}, 'Size ', scaleOut), scaleIn, h('div.muted.small', '1× is an average songbird. Owls and gulls are about 1.3×, wrens about 0.6×.')),
          h('div.field',
            h('div.row', {style: 'justify-content:space-between'}, h('label', {for: 'baseline', style: 'margin:0'}, 'Ground line ', baseOut, sourceNote), findFeet),
            baseIn),
          h('div.row',
            h('div.field.grow', h('label', {for: 'profile'}, 'Motion'), profile),
            h('div.field.grow', h('label', {for: 'facing'}, 'Faces'), facing),
          ),
          h('div.row.end', save),
        ),
      ),
      stage,
    );
  }

  /* ----------------------------------------------------------- settings -- */

  async function loadModels(refresh) {
    if (!refresh && state.models && Date.now() - state.models.fetched < 5 * 60 * 1000) return state.models;
    const list = await api('GET', `/api/models${refresh ? '?refresh=1' : ''}`);
    state.models = {...list, fetched: Date.now()};
    return state.models;
  }

  function groundPanel() {
    const force = h('input', {type: 'checkbox', id: 'rb-force'});
    const result = h('p.small', {'aria-live': 'polite'});
    const run = h('button.btn', {
      type: 'button',
      onclick: async (e) => {
        const out = await act(e.currentTarget, () => api('POST', '/api/rebaseline', {force: force.checked}));
        if (!out) return;
        state.birds = null;
        result.textContent = `Checked ${out.checked} live birds: ${out.changed} ground line${out.changed === 1 ? '' : 's'} moved` +
          (out.keptManual ? `, ${out.keptManual} you set by hand kept as they are.` : '.');
      },
    }, 'Re-detect ground lines');
    return h('section.panel',
      h('h2', 'Ground lines'),
      h('p.muted.small', 'Finds where each live bird’s feet touch the ground, ignoring tails that hang below the feet and old painted shadows. Free — it reads the existing images, nothing is regenerated. New birds get this automatically.'),
      h('div.row',
        h('label.small', {for: 'rb-force', style: 'display:flex;gap:.4rem;align-items:center;margin:0;font-weight:500'}, force, 'Also redo ground lines I set by hand'),
        h('span.grow'),
        run,
      ),
      result,
    );
  }

  async function showSettings() {
    render(h('p.muted', 'Loading…'));
    const [s, models] = await Promise.all([api('GET', '/api/settings'), loadModels().catch((err) => ({models: [], error: err.message}))]);

    const OTHER = '__other__';
    const known = models.models || [];
    const select = h('select#model', {'aria-describedby': 'model-help'});
    const custom = h('input', {type: 'text', id: 'model-custom', placeholder: 'e.g. gpt-image-3', autocomplete: 'off', spellcheck: 'false'});
    const customWrap = h('div.field', h('label', {for: 'model-custom'}, 'Model id'), custom);
    function fillModels(list) {
      const ids = list.map((m) => m.id);
      if (!ids.includes(s.imageModel)) ids.unshift(s.imageModel);
      select.replaceChildren(
        ...ids.map((id) => h('option', {value: id, selected: id === s.imageModel}, id === s.envModel ? `${id}  (.env default)` : id)),
        h('option', {value: OTHER}, 'Other — type a model id…'),
      );
    }
    fillModels(known);
    const syncCustom = () => { customWrap.hidden = select.value !== OTHER; };
    select.addEventListener('change', syncCustom);
    syncCustom();

    const quality = h('select#quality', s.qualities.map((q) => h('option', {value: q, selected: q === s.imageQuality}, q)));
    const listNote = h('p.muted.small', {id: 'model-help'},
      models.error
        ? models.error
        : `${known.length} image model${known.length === 1 ? '' : 's'} available to your OpenAI key, newest first. New models appear here automatically.`);

    const save = h('button.btn', {
      type: 'button',
      onclick: async (e) => {
        const model = select.value === OTHER ? custom.value.trim() : select.value;
        if (!model) { toast('Choose or type a model.', 'error'); return; }
        const ok = await act(e.currentTarget, () => api('PUT', '/api/settings', {imageModel: model, imageQuality: quality.value}),
          `Saved. New drafts and new species now use ${model}.`);
        if (ok) { await loadOverview(); showSettings(); }
      },
    }, 'Save');
    const reset = (s.modelFromAdmin || s.qualityFromAdmin) && h('button.btn.ghost', {
      type: 'button',
      onclick: async (e) => {
        const ok = await act(e.currentTarget, () => api('PUT', '/api/settings', {imageModel: null, imageQuality: null}),
          `Back to the .env defaults (${s.envModel}, ${s.envQuality}).`);
        if (ok) { await loadOverview(); showSettings(); }
      },
    }, 'Use .env defaults');
    const refresh = h('button.btn.small.ghost', {
      type: 'button',
      onclick: async (e) => {
        const list = await act(e.currentTarget, () => loadModels(true));
        if (list) {
          fillModels(list.models || []);
          syncCustom();
          listNote.textContent = list.error || `${(list.models || []).length} image models available to your OpenAI key, newest first.`;
        }
      },
    }, 'Refresh list');

    render(
      h('div.title', h('div', h('h1', 'Settings'), h('p.muted', 'Changes here take effect immediately — no restart, no .env edit.'))),
      h('section.panel',
        h('div.panel-head', h('h2', 'Image model'), refresh),
        h('p.muted.small',
          `Currently ${s.imageModel} at ${s.imageQuality} quality`,
          s.modelFromAdmin || s.qualityFromAdmin ? ' (set here).' : ' (from .env).',
          ' Used for new drafts and for new species the hourly sync generates. Published birds keep their images.'),
        h('div.row',
          h('div.field.grow', h('label', {for: 'model'}, 'Model'), select),
          h('div.field', {style: 'min-width:9rem'}, h('label', {for: 'quality'}, 'Quality'), quality),
        ),
        customWrap,
        listNote,
        h('div.hint',
          'Tip: try a model on one bird before switching — the bird page lets you pick a model for a single draft, so you can compare it with the live image. ',
          h('code', 'xhigh'), ' and ', h('code', 'max'), ' quality only work with GPT Image 2.5 and later, and cost more per image.'),
        h('div.row.end', reset, save),
      ),
      groundPanel(),
      h('section.panel',
        h('h2', 'From the worker’s .env'),
        h('dl.kv',
          h('dt', 'Provider'), h('dd', s.provider),
          h('dt', 'API key'), h('dd', s.apiKeySet ? 'Set' : 'Not set — generation uses the mock provider'),
          h('dt', 'Dry run'), h('dd', s.dryRun ? 'On — nothing is generated' : 'Off'),
          h('dt', 'New species per day'), h('dd', String(s.maxNewPerDay)),
          h('dt', 'Default model'), h('dd', `${s.envModel} (${s.envQuality})`),
        ),
      ),
    );
  }

  /* ------------------------------------------------------------- styles -- */

  async function showStyles(key) {
    const o = await loadOverview();
    const current = key || o.siteStyle;
    render(h('p.muted', 'Loading…'));
    const {style} = await api('GET', `/api/styles/${encodeURIComponent(current)}`);
    const birds = state.birds?.birds || (await api('GET', `/api/birds?style=${encodeURIComponent(current)}`)).birds;

    const list = h('ul.style-list', o.styles.map((s) =>
      h('li', h('a', {href: `#/styles/${encodeURIComponent(s.key)}`, 'aria-current': String(s.key === current)},
        h('strong', s.name), s.isSiteStyle ? h('span.pill.ready', {style: 'margin-left:.4rem'}, 'Website') : null,
        h('span.k', `${s.key} · v${s.activeVersion} · ${s.versionCount} version${s.versionCount === 1 ? '' : 's'}`),
      ))
    ));

    const name = h('input', {type: 'text', id: 'st-name', value: style.name});
    const desc = h('input', {type: 'text', id: 'st-desc', value: style.description || ''});
    const body = h('textarea.code', {id: 'st-body', spellcheck: 'false'}, style.template);
    const note = h('input', {type: 'text', id: 'st-note', placeholder: 'What changed? (optional)'});
    const previewSpecies = h('select', {'aria-label': 'Preview for'},
      birds.map((b) => h('option', {value: b.speciesKey, selected: b.speciesKey === 'herring-gull'}, b.commonName)));
    const preview = h('pre.prompt');
    const dirty = h('span.muted.small');

    async function updatePreview() {
      try {
        const p = await api('POST', '/api/prompt-preview', {style: current, body: body.value, speciesKey: previewSpecies.value || undefined});
        preview.textContent = p.prompt;
      } catch (err) {
        preview.textContent = err.message;
      }
    }
    let t;
    body.addEventListener('input', () => {
      dirty.textContent = body.value.trim() !== style.template.trim() ? 'Unsaved changes' : '';
      clearTimeout(t);
      t = setTimeout(updatePreview, 400);
    });
    previewSpecies.addEventListener('change', updatePreview);
    updatePreview();

    const editor = h('section.panel',
      h('div.panel-head',
        h('h2', style.name, style.isSiteStyle ? h('span.pill.ready', 'Used on the websites') : null),
        h('div.row',
          !style.isSiteStyle && h('button.btn.small.ghost', {
            type: 'button',
            onclick: async (e) => {
              if (!confirm(`Show ${style.name} birds on the websites? Birds without an image in this style will use the built-in silhouette until you generate one.`)) return;
              const ok = await act(e.currentTarget, () => api('POST', `/api/styles/${encodeURIComponent(current)}/site`), `${style.name} is now the website style.`);
              if (ok) { state.birds = null; state.birdsStyle = null; showStyles(current); }
            },
          }, 'Use on the websites'),
          !style.isSiteStyle && h('button.btn.small.danger', {
            type: 'button',
            onclick: async (e) => {
              if (!confirm(`Delete the ${style.name} style and its prompt history? Images already generated in it stay on disk.`)) return;
              const ok = await act(e.currentTarget, () => api('DELETE', `/api/styles/${encodeURIComponent(current)}`), 'Style deleted.');
              if (ok) location.hash = '#/styles';
            },
          }, 'Delete'),
        ),
      ),
      h('div.row',
        h('div.field.grow', h('label', {for: 'st-name'}, 'Name'), name),
        h('div.field.grow', h('label', {for: 'st-desc'}, 'Description'), desc),
      ),
      h('div.hint',
        'Use ', h('code', '{{species}}'), ' for “Herring Gull (Larus argentatus)”, or ', h('code', '{{commonName}}'), ' and ', h('code', '{{scientificName}}'),
        '. Each bird’s notes, then the magenta background instructions, are added after the template automatically — the background part can’t be edited, because the cut-out step depends on it.',
      ),
      h('div.field', h('label', {for: 'st-body'}, `Template (editing v${style.activeVersion})`), body),
      h('div.row',
        h('div.grow', note),
        dirty,
        h('button.btn', {
          type: 'button',
          onclick: async (e) => {
            const ok = await act(e.currentTarget, () => api('PUT', `/api/styles/${encodeURIComponent(current)}`, {
              body: body.value, note: note.value, name: name.value, description: desc.value,
            }), 'Saved. New drafts in this style use it; published birds stay as they are.');
            if (ok) showStyles(current);
          },
        }, 'Save as new version'),
      ),
      h('div', {style: 'margin-top:1rem'},
        h('div.row', {style: 'margin-bottom:.5rem'}, h('h3', {style: 'margin:0'}, 'Full prompt preview for'), previewSpecies),
        preview,
      ),
    );

    const history = h('section.panel',
      h('h2', 'Version history'),
      h('ul.history', [...style.versions].reverse().map((v) =>
        h(`li${v.version === style.activeVersion ? '.active' : ''}`,
          h('div.row',
            h('strong', `v${v.version}`),
            h('span.muted.small', fmtDate(v.createdAt)),
            v.note && h('span.small', v.note),
            h('span.grow'),
            v.version === style.activeVersion
              ? h('span.pill.ready', 'Active')
              : h('button.btn.small.ghost', {
                type: 'button',
                onclick: async (e) => {
                  const ok = await act(e.currentTarget, () => api('POST', `/api/styles/${encodeURIComponent(current)}/versions/${v.version}/activate`), `v${v.version} is active again.`);
                  if (ok) showStyles(current);
                },
              }, 'Use this version'),
          ),
          h('details', h('summary.small', 'Show template'), h('pre', v.body)),
        )
      )),
    );

    const newKey = h('input', {type: 'text', id: 'ns-key', placeholder: 'watercolour', pattern: '[a-z0-9-]+', required: true});
    const newName = h('input', {type: 'text', id: 'ns-name', placeholder: 'Watercolour field guide'});
    const copyFrom = h('select#ns-copy', o.styles.map((s) => h('option', {value: s.key, selected: s.key === current}, s.name)));
    const create = h('section.panel',
      h('h2', 'New style'),
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          const ok = await act(e.submitter, () => api('POST', '/api/styles', {key: newKey.value.trim(), name: newName.value.trim(), copyFrom: copyFrom.value}), 'Style created.');
          if (ok) location.hash = `#/styles/${encodeURIComponent(newKey.value.trim())}`;
        },
      },
        h('div.field', h('label', {for: 'ns-key'}, 'Key (used in image paths)'), newKey),
        h('div.field', h('label', {for: 'ns-name'}, 'Name'), newName),
        h('div.field', h('label', {for: 'ns-copy'}, 'Start from'), copyFrom),
        h('button.btn.small', {type: 'submit'}, 'Create style'),
      ),
    );

    render(
      h('div.title', h('div', h('h1', 'Styles & prompts'), h('p.muted', 'Each style is its own set of bird images. The websites show one style; you can generate birds in any of them.'))),
      h('div.split', h('div', h('section.panel', list), create), h('div', editor, history)),
    );
  }

  /* --------------------------------------------------------------- boot -- */

  document.querySelector('[data-action="sync"]').addEventListener('click', async (e) => {
    const out = await act(e.currentTarget, () => api('POST', '/api/sync'), 'Sync started — this fetches the latest detections and may generate up to the daily limit of new birds.');
    if (out) trackJobs([out.job]);
  });
  document.querySelector('[data-action="logout"]').addEventListener('click', async () => {
    await api('POST', '/api/logout').catch(() => {});
    showLogin();
  });
  window.addEventListener('hashchange', () => { if (!top.hidden) route().catch((err) => toast(err.message, 'error')); });

  async function start() {
    top.hidden = false;
    try {
      await loadOverview();
      await route();
    } catch (err) {
      if (err.message !== 'Please sign in.') toast(err.message, 'error');
    }
  }

  (async () => {
    try {
      const s = await api('GET', '/api/session');
      if (s.authenticated) start();
      else showLogin();
    } catch {
      showLogin();
    }
  })();
})();
