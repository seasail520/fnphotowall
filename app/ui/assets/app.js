/* =========================================================
   瀑布相册 · fnPhotowall 前端逻辑
   ========================================================= */
(function () {
  'use strict';

  /* ---------------- 基础 ---------------- */
  const baseEl = document.querySelector('base');
  const BASE = (baseEl ? new URL(baseEl.href, location.href).pathname
                       : location.pathname).replace(/\/+$/, '');

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rand = () => Math.floor(Math.random() * 1e9);

  function api(path) {
    return fetch(BASE + path, { headers: { 'Accept': 'application/json' } })
      .then(r => r.json().then(j => {
        if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      }));
  }
  function withTimeout(promise, ms, msg) {
    return Promise.race([
      promise,
      new Promise((_, rej) => setTimeout(() => rej(new Error(msg || '请求超时')), ms))
    ]);
  }
  function post(path, body) {
    return fetch(BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(r => r.json().then(j => {
      if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
      return j;
    }));
  }
  const fileUrl = p => BASE + '/api/file?path=' + encodeURIComponent(p);
  const thumbUrl = (p, w, v) => BASE + '/api/thumb?path=' + encodeURIComponent(p) + '&w=' + (w || 480) + '&v=' + (v || 0);

  function fmtSize(n) {
    if (!n && n !== 0) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n, i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + u[i];
  }
  function fmtDuration(s) {
    if (!s) return '';
    s = Math.round(s);
    const m = Math.floor(s / 60);
    const ss = String(s % 60).padStart(2, '0');
    return m + ':' + ss;
  }

  /* ---------------- Toast / Modal ---------------- */
  const toastEl = $('#toast');
  let toastTimer = 0;
  function toast(msg, isError) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('is-error', !!isError);
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), 2200);
  }

  const modalEl = $('#modal');
  let modalResolve = null;
  const ICON_WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 9v5"/><circle cx="12" cy="17" r=".7" fill="currentColor"/>' +
    '<path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';
  const ICON_MOVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 7.5h16"/><path d="M9.5 7.5V5.2h5v2.3"/><path d="M6.4 7.5 7.3 20h9.4l.9-12.5"/>' +
    '<path d="M10.5 11v5.5"/><path d="M13.5 11v5.5"/></svg>';

  // tone: 'danger' 危险操作（默认，红色）| 'move' 可撤销的移动（蓝色）
  function confirmBox(title, html, okText, tone) {
    const move = tone === 'move';
    $('#modalTitle').textContent = title;
    $('#modalText').innerHTML = html;
    const ok = $('#modalOk');
    ok.textContent = okText || '确认';
    ok.className = 'btn ' + (move ? 'primary' : 'danger');
    $('#modalIcon').innerHTML = move ? ICON_MOVE : ICON_WARN;
    modalEl.classList.toggle('is-move', move);
    modalEl.classList.add('is-open');
    modalEl.setAttribute('aria-hidden', 'false');
    return new Promise(resolve => { modalResolve = resolve; });
  }
  function closeModal(result) {
    modalEl.classList.remove('is-open');
    modalEl.setAttribute('aria-hidden', 'true');
    if (modalResolve) { modalResolve(result); modalResolve = null; }
  }
  $('#modalCancel').addEventListener('click', () => closeModal(false));
  $('#modalOk').addEventListener('click', () => closeModal(true));
  modalEl.addEventListener('click', e => { if (e.target === modalEl) closeModal(false); });

  /* ---------------- 瀑布流布局 ---------------- */
  class Masonry {
    constructor(el, opts) {
      this.el = el;
      this.opts = Object.assign({ minCol: 280, maxCols: 6, gap: 12 }, opts || {});
      this.cards = [];
      // 手机端固定列数（由「主页显示数量」设置 / 双指捏合调节），0 表示按宽度自适应
      this.fixedCols = 0;
      this.el.classList.add('measuring');
      this._timer = 0;
      window.addEventListener('resize', () => this.schedule(), { passive: true });
      if (window.ResizeObserver) {
        this._ro = new ResizeObserver(() => this.schedule());
        this._ro.observe(el);
      }
      requestAnimationFrame(() => this.el.classList.remove('measuring'));
    }
    get gap() {
      const w = window.innerWidth || 1440;
      return w <= 720 ? 9 : this.opts.gap;
    }
    columns(width) {
      const w = window.innerWidth || width;
      const gap = this.gap;
      // 窄屏（手机）：固定 2/3/4 列，由设置或双指捏合决定
      if (w <= 720 && this.fixedCols) {
        return clamp(this.fixedCols, 2, 4);
      }
      let base = this.opts.minCol;
      if (w <= 480) base = 152;
      else if (w <= 720) base = 176;
      else if (w <= 1080) base = 238;
      let cols = clamp(Math.floor((width + gap) / (base + gap)) || 1, 1, this.opts.maxCols);
      // 平板/电脑（含横屏）：档位在自适应基准上缩放，适中保持原来的基准列数
      if (w > 720 && this.fixedCols) {
        const level = clamp(this.fixedCols, 2, 4);
        if (level !== 3) cols = Math.round(cols * (level === 2 ? 0.72 : 1.35));
        return clamp(cols, 2, this.opts.maxCols);
      }
      return cols;
    }
    clear() {
      this.cards = [];
      this.gen = (this.gen || 0) + 1;   // 让还在分帧追加的旧渲染立刻失效
      this.el.innerHTML = '';
      this.el.style.height = '0px';
    }
    add(card) { this.cards.push(card); }
    schedule() {
      if (this._timer) return;
      this._timer = requestAnimationFrame(() => { this._timer = 0; this.layout(); });
      // 兜底：iframe 未显示时 rAF 不跑，150ms 后强制排一次
      setTimeout(() => { if (this._timer) { this._timer = 0; this.layout(); } }, 150);
    }
    layout() {
      const W = this.el.clientWidth;
      if (!W) {
        // 容器还没布局好（例如 iframe 刚创建、父窗口隐藏），稍后重试
        if (this.cards.length && !this._retry) {
          this._retry = setTimeout(() => { this._retry = 0; this.layout(); }, 200);
        }
        return;
      }
      this._retry = 0;
      if (!this.cards.length) { this.el.style.height = '0px'; return; }
      const cols = this.columns(W);
      const colW = (W - this.gap * (cols - 1)) / cols;
      const heights = new Array(cols).fill(0);
      const order = [];
      for (let i = 0; i < this.cards.length; i++) {
        let k = 0;
        for (let j = 1; j < cols; j++) if (heights[j] < heights[k] - 0.5) k = j;
        const r = clamp(this.cards[i].ratio || 1.3333, 0.45, 2.2);
        const h = Math.round(colW / r);
        const c = this.cards[i];
        c.x = Math.round(k * (colW + this.gap));
        c.y = Math.round(heights[k]);
        c.w = colW;
        c.h = h;
        order.push(c);
        heights[k] += h + this.gap;
      }
      for (let i = 0; i < order.length; i++) {
        const c = order[i];
        c.el.style.width = c.w + 'px';
        c.el.style.height = c.h + 'px';
        c.el.style.transform = 'translate3d(' + c.x + 'px,' + c.y + 'px,0)';
      }
      this.el.style.height = Math.max(0, Math.max.apply(null, heights) - this.gap) + 'px';
    }
  }

  /* ---------------- 卡片 ---------------- */
  const HEART = '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><path d="M12 20s-7-4.35-7-9.5A4.5 4.5 0 0 1 12 7.5 4.5 4.5 0 0 1 19 10.5c0 5.15-7 9.5-7 9.5z"/></svg>';
  const PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg>';

  function makeCard(item, small, priority) {
    const el = document.createElement('div');
    el.className = 'card' + (item.kind === 'video' ? ' ph-video' : '');
    el.dataset.path = item.path;

    const img = document.createElement('img');
    img.className = 'thumb';
    img.loading = priority ? 'eager' : 'lazy';
    img.decoding = 'async';
    if (priority && 'fetchPriority' in img) img.fetchPriority = 'high';
    img.alt = item.name || '';
    el.appendChild(img);

    if (item.kind === 'video') {
      const pb = document.createElement('div');
      pb.className = 'play-badge';
      pb.innerHTML = PLAY;
      el.appendChild(pb);
      const badge = document.createElement('div');
      badge.className = 'card-badge';
      badge.textContent = item.duration ? fmtDuration(item.duration) : '视频';
      el.appendChild(badge);
    }
    if (item.fav) {
      const h = document.createElement('div');
      h.className = 'card-heart';
      h.innerHTML = HEART;
      el.appendChild(h);
    }
    const cap = document.createElement('div');
    cap.className = 'card-cap';
    cap.innerHTML = (item.fav ? '<span class="cap-fav">♥</span>' : '') +
      '<span class="cap-name"></span>';
    cap.querySelector('.cap-name').textContent = item.name;
    el.appendChild(cap);

    const ratio = (item.w && item.h) ? item.w / item.h : 0;
    const card = { el, ratio: ratio || (item.kind === 'video' ? 1.6 : 1.33), item, img };

    img.addEventListener('load', () => {
      img.classList.add('loaded');
      el.classList.add('is-loaded');
      if (!ratio && img.naturalWidth && img.naturalHeight) {
        card.ratio = img.naturalWidth / img.naturalHeight;
        if (card.grid) card.grid.schedule();
      }
    }, { once: true });
    img.addEventListener('error', () => {
      img.classList.add('loaded');
      el.classList.add('is-loaded');
      img.style.opacity = '1';
      el.style.background = 'linear-gradient(150deg,#1b1e26,#101219)';
      if (!ratio) { card.ratio = item.kind === 'video' ? 1.6 : 1.33; if (card.grid) card.grid.schedule(); }
      if (item.kind === 'video') img.removeAttribute('src');
    });

    img.src = thumbUrl(item.path, small ? 320 : 480, item.mtime);
    return card;
  }

  function applyCardHeart(el, fav) {
    let heart = el.querySelector('.card-heart');
    const cap = el.querySelector('.card-cap');
    let capFav = el.querySelector('.cap-fav');
    if (fav && !heart) {
      heart = document.createElement('div');
      heart.className = 'card-heart';
      heart.innerHTML = HEART;
      el.appendChild(heart);
    } else if (!fav && heart) {
      heart.remove();
    }
    // 建卡时不是收藏，标题栏就没有 ♥ 节点；收藏后要补出来，否则只有角标变了
    if (fav && !capFav && cap) {
      capFav = document.createElement('span');
      capFav.className = 'cap-fav';
      capFav.textContent = '♥';
      cap.insertBefore(capFav, cap.firstChild);
    }
    if (capFav) capFav.style.display = fav ? '' : 'none';
  }

  // 只走已渲染卡片的数组，不再对整个文档做 .card 查询
  function refreshCardHeart(path, fav) {
    ['photo', 'video', 'folder'].forEach(k => {
      const g = grids[k];
      if (!g || !g.cards) return;
      g.cards.forEach(c => {
        if (c.item && c.item.path === path && c.el) applyCardHeart(c.el, fav);
      });
    });
  }

  /* ---------------- 状态 ---------------- */
  let viewerHistory = false;  // 大图是否已压入历史条目（用于拦截系统返回键）
  let ignorePop = 0;          // 主动 back() 时忽略随之而来的 popstate
  const sel = { on: false, items: new Map() };   // 多选状态：path -> {name, kind, isDir}
  const state = {
    view: 'photo',
    feeds: {
      photo: { kind: 'image', items: [], offset: 0, total: 0, loading: false, done: false, seed: rand() },
      video: { kind: 'video', items: [], offset: 0, total: 0, loading: false, done: false, seed: rand() }
    },
    folder: { path: '', stack: [''], index: 0, data: null, loading: false, seq: 0 },
    viewer: { items: [], index: 0, open: false, sheet: false, from: 'photo' }
  };

  // 地址栏搜索：结果只覆盖文件夹视图的内容区，不影响导航与其它视图
  const searchEl = {
    box: $('#searchBox'),
    input: $('#searchInput'),
    close: $('#searchClose'),
    view: $('#searchView'),
    list: $('#searchList'),
    summary: $('#searchSummary'),
    empty: $('#searchEmpty'),
    folderView: $('#view-folder')
  };
  const search = { q: '', files: [], folders: [], seq: 0, timer: 0, base: '' };

  const grids = {
    photo: new Masonry($('#grid-photo'), { minCol: 288, gap: 12, maxCols: 10 }),
    video: new Masonry($('#grid-video'), { minCol: 288, gap: 12, maxCols: 10 }),
    folder: new Masonry($('#grid-folder-files'), { minCol: 168, gap: 10, maxCols: 8 })
  };

  /* ---------------- 切换视图 ---------------- */
  const dockItems = $$('.dock-item[data-view]');

  /* ---------------- 主题 ---------------- */
  const THEME_KEY = 'fnphotowall.theme';
  function getTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t === 'light' || t === 'dark') return t;
    } catch (e) {}
    return 'dark';
  }
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#f2f3f6' : '#0a0b0e');
    $$('#themeOptions button').forEach(b => b.classList.toggle('is-on', b.dataset.theme === t));
  }
  function setTheme(t) {
    try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
    applyTheme(t);
    relayoutAll();
  }
  // 各视图的滚动位置：切走时记下，切回来恢复，避免每次都跳回顶部
  const viewScroll = { photo: 0, video: 0 };
  const folderScroll = { path: null, y: 0 };
  let scrollFixTimer = 0;

  const currentScroll = () => window.scrollY || window.pageYOffset || 0;

  function setView(view, opts) {
    if (sel.on) exitSelect();          // 切换视图时退出多选，避免选区跨视图残留
    if (view !== 'folder' && search.q) clearSearch();   // 搜索只在文件夹视图里有意义

    const prev = state.view;
    const sameView = prev === view;
    if (!sameView) {
      if (prev === 'folder') {
        folderScroll.path = state.folder.path;
        folderScroll.y = currentScroll();
      } else {
        viewScroll[prev] = currentScroll();
      }
    }

    state.view = view;
    dockItems.forEach(b => b.classList.toggle('is-active', b.dataset.view === view));
    $$('.view').forEach(v => v.classList.toggle('is-active', v.dataset.view === view));
    document.body.dataset.view = view;

    // 目标位置：同一个视图保持不变；文件夹视图只在路径没变时恢复
    let target = 0;
    if (!sameView) {
      if (view === 'folder') {
        target = (folderScroll.path === state.folder.path) ? folderScroll.y : 0;
      } else {
        target = viewScroll[view] || 0;
      }
    }
    window.scrollTo({ top: target, behavior: 'auto' });

    requestAnimationFrame(() => {
      if (view === 'photo' || view === 'video') grids[view].layout();
      else grids.folder.layout();
    });
    nextFrame(() => {
      if (grids[view]) grids[view].layout();
      if (target > 0) {
        // 布局高度落定后再校一次：图片高度算完后内容变长，第一次定位可能被截断
        window.scrollTo({ top: target, behavior: 'auto' });
        clearTimeout(scrollFixTimer);
        scrollFixTimer = setTimeout(() => {
          if (state.view === view) window.scrollTo({ top: target, behavior: 'auto' });
        }, 90);
      }
    });
    if (view === 'folder' && !state.folder.data && !(opts && opts.skipLoad)) loadFolder(state.folder.path, false);
    // 视频流按需加载：打开相册时只请求图片，切到视频再拉，缩短首屏等待
    if (view === 'video' && !state.feeds.video.loaded) loadFeed('video', true);
  }
  dockItems.forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.view === state.view) {
        if (state.view === 'folder') loadFolder(state.folder.path, false);
        return;
      }
      setView(btn.dataset.view);
    });
  });

  /* ---------------- 设置面板 ---------------- */
  const settingsEl = $('#settings');

  function renderCacheInfo(cache) {
    if (!cache) return;
    $('#cacheUsed').textContent = cache.bytesText + ' / ' + cache.limitText + ' · ' + cache.count + ' 张';
    $('#cacheDesc').textContent =
      '已缓存 ' + cache.count + ' 张缩略图，占用 ' + cache.bytesText +
      '。上限 ' + cache.limitText + '，超出后自动清理最久未使用的（至少保留 ' + cache.minKeep + ' 张）。';
    const gb = Math.round(cache.limitGb);
    let matched = false;
    $$('#cacheOptions button').forEach(b => {
      const on = Number(b.dataset.gb) === gb;
      matched = matched || on;
      b.classList.toggle('is-on', on);
    });
    // 非预设值（例如配置文件里写了 12GB）时不选中任何一项
    if (!matched) $$('#cacheOptions button').forEach(b => b.classList.remove('is-on'));
  }

  function renderCacheDirs(dirs) {
    const box = $('#cacheDirList');
    if (!box) return;
    box.innerHTML = '';
    const list = dirs || [];
    const cur = list.find(d => d.current);
    $('#cacheDirNow').textContent = cur ? cur.label : '—';
    list.forEach(d => {
      const b = document.createElement('button');
      b.className = 'path-item' + (d.current ? ' is-on' : '');
      b.dataset.path = d.path;
      b.disabled = !d.writable;
      b.innerHTML = '<span class="pi-radio"></span><span class="pi-main"><b></b><i></i></span>' +
                    '<span class="pi-meta"></span>';
      b.querySelector('b').textContent = d.label;
      b.querySelector('i').textContent = d.path;
      b.querySelector('.pi-meta').textContent = d.writable
        ? ('剩余 ' + (d.freeText || '—')) : '不可写';
      b.addEventListener('click', () => switchCacheDir(d));
      box.appendChild(b);
    });
  }

  async function switchCacheDir(d) {
    if (d.current) return;
    const box = $('#cacheDirList');
    $$('.path-item', box).forEach(x => { x.disabled = true; });
    try {
      const r = await post('/api/settings', { cache_dir: d.path });
      renderCacheDirs(r.cacheDirs);
      renderCacheInfo(r.cache);
      toast('缓存位置已切换，缩略图将重新生成');
    } catch (e) {
      toast('切换失败：' + e.message, true);
      refreshSettings();
    }
  }

  /* ---------- 删除文件暂存位置 ---------- */
  function renderTrash(t) {
    if (!t) return;
    const box = $('#trashDirList');
    const now = $('#trashNow');
    if (now) now.textContent = t.isDefault ? '相册自带回收站' : '自定义文件夹';
    if (box) {
      box.innerHTML = '';
      const item = document.createElement('div');
      item.className = 'path-item is-on';
      item.innerHTML = '<span class="pi-radio"></span><span class="pi-main"><b></b><i></i></span><span class="pi-meta"></span>';
      item.querySelector('b').textContent = t.isDefault ? '相册自带回收站' : '自定义文件夹';
      item.querySelector('i').textContent = t.dir || '';
      item.querySelector('.pi-meta').textContent = t.count
        ? (t.count + ' 项 · ' + (t.bytesText || '0 B'))
        : '空';
      box.appendChild(item);
    }
    const reset = $('#trashReset');
    if (reset) reset.disabled = !!t.isDefault;
    const clr = $('#trashClear');
    if (clr) clr.disabled = !t.count;
  }

  async function resetTrashDir() {
    const btn = $('#trashReset');
    if (btn) btn.disabled = true;
    try {
      const r = await post('/api/settings', { trash_dir: '' });
      renderTrash(r.trash);
      toast('已恢复为相册自带回收站');
    } catch (e) {
      toast('切换失败：' + e.message, true);
      refreshSettings();
    }
  }

  async function clearTrashDir() {
    const ok = await confirmBox('清空暂存文件',
      '将永久删除暂存文件夹内的<b>全部文件</b>，删除后无法找回；相册里的照片不受影响。',
      '清空', 'danger');
    if (!ok) return;
    const btn = $('#trashClear');
    if (btn) { btn.disabled = true; btn.textContent = '清空中…'; }
    try {
      const r = await post('/api/trash/clear', {});
      renderTrash(r.trash);
      toast(r.removed ? '已清空 ' + r.removed + ' 项，释放 ' + (r.freedText || '0 B') : '暂存文件夹已经是空的');
    } catch (e) {
      toast('清空失败：' + e.message, true);
      if (btn) btn.disabled = false;
    } finally {
      if (btn) btn.textContent = '清空暂存文件';
    }
  }

  /* ---------- 主页显示数量 ---------- */
  const COLS_KEY = 'fnphotowall.cols';
  const COLS_MIN = 2;
  const COLS_MAX = 4;
  const COLS_TXT = { 2: '较少', 3: '适中', 4: '较多' };
  let serverCols = 0;   // 服务端保存的值，仅在本地没有记录时作为初始值
  // 这个标志要在任何写入 localStorage 之前定下来，否则首屏写一次默认值
  // 就会被当成「用户已经选过」，服务端保存的档位再也读不进来
  let colsFromLocal = false;
  try { colsFromLocal = !!Number(localStorage.getItem(COLS_KEY) || 0); } catch (e) {}

  function clampCols(n) {
    const v = Math.round(Number(n) || 0);
    return v < COLS_MIN ? COLS_MIN : (v > COLS_MAX ? COLS_MAX : v);
  }

  function getCols() {
    let v = 0;
    try { v = Number(localStorage.getItem(COLS_KEY) || 0); } catch (e) {}
    if (!v) v = serverCols || 3;
    return clampCols(v);
  }

  function paintCols(n) {
    const now = $('#colsNow');
    if (now) now.textContent = COLS_TXT[n] || COLS_TXT[3];
    $$('#colsOptions button').forEach(b => {
      b.classList.toggle('is-on', Number(b.dataset.cols) === n);
    });
  }

  // 立即生效：只改内存里的布局参数 + 存本地，不依赖网络
  function applyCols(n, opts) {
    const v = clampCols(n);
    if (opts && opts.user) colsFromLocal = true;
    grids.photo.fixedCols = v;
    grids.video.fixedCols = v;
    paintCols(v);
    try { localStorage.setItem(COLS_KEY, String(v)); } catch (e) {}
    if (!opts || opts.relayout !== false) relayoutAll();
    return v;
  }

  // 设置面板 / 捏合手势共用：本机立刻生效，服务端保存一份（非管理员写不进去也不影响）
  function setCols(n) {
    const v = applyCols(n, { user: true });
    post('/api/settings', { columns: v }).then(r => {
      if (r && r.settings) serverCols = Number(r.settings.columns) || v;
    }).catch(() => {});
    return v;
  }

  /* ---------- 双指捏合调节列数 ---------- */
  // 向内捏合（两指靠近）→ 多一列（图片变小、每屏更多）
  // 向外张开（两指分开）→ 少一列（图片变大、每屏更少）
  function setupPinchCols() {
    let on = false;
    let startDist = 0;
    let fired = false;
    const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    const blocked = () => state.viewer.open || sel.on ||
      settingsEl.classList.contains('is-open') ||
      modalEl.classList.contains('is-open') ||
      searchEl.folderView.classList.contains('is-searching');

    document.body.addEventListener('touchstart', e => {
      if (e.touches.length !== 2) { on = false; return; }
      if (state.view !== 'photo' && state.view !== 'video') { on = false; return; }
      if (blocked()) { on = false; return; }
      on = true;
      fired = false;
      startDist = dist(e.touches);
    }, { passive: true });

    document.body.addEventListener('touchmove', e => {
      if (!on || e.touches.length !== 2) return;
      // 两指手势归我们处理，避免浏览器把页面整体缩放
      if (e.cancelable) e.preventDefault();
      if (fired || !startDist) return;
      const d = dist(e.touches);
      if (!d) return;
      const ratio = d / startDist;
      if (ratio <= 0.75) bump(1);
      else if (ratio >= 1.33) bump(-1);
    }, { passive: false });

    const stop = e => { if (!e.touches || e.touches.length < 2) on = false; };
    document.body.addEventListener('touchend', stop, { passive: true });
    document.body.addEventListener('touchcancel', stop, { passive: true });

    function bump(dir) {
      fired = true;              // 一次手势只调一档
      const cur = getCols();
      const next = clampCols(cur + dir);
      if (next === cur) {
        toast(dir > 0 ? '已经是最多' : '已经是最少');
        return;
      }
      setCols(next);
      toast('显示数量：' + (COLS_TXT[next] || next));
    }
  }

  async function refreshSettings() {
    try {
      const d = await api('/api/settings');
      renderCacheInfo(d.cache);
      renderCacheDirs(d.cacheDirs);
      renderTrash(d.trash);
      const saved = Number((d.settings && d.settings.columns) || 0);
      if (saved) {
        serverCols = clampCols(saved);
        // 本机已经选过就以本机为准，避免多设备互相覆盖
        if (!colsFromLocal) applyCols(serverCols, { relayout: false });
      }
      paintCols(getCols());
    } catch (e) {
      $('#cacheUsed').textContent = '读取失败';
    }
  }

  /* ---------- 预加载缩略图 ---------- */
  let preTimer = 0;
  const fmtNum = n => (n || 0).toLocaleString('zh-CN');

  function renderPreload(st) {
    if (!st) return;
    const running = !!st.running;
    const finished = !running && st.reason === 'done';
    const atLimit = !running && st.reason === 'limit';
    $('#preStatus').textContent = running ? '进行中'
      : finished ? '已完成' : atLimit ? '已达上限'
      : st.reason === 'error' ? '出错' : '未开始';
    const pct = typeof st.percent === 'number' ? st.percent : 0;
    $('#preBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
    const parts = [];
    if (st.total) parts.push('已处理 ' + fmtNum(st.processed) + ' / ' + fmtNum(st.total) + ' 张');
    parts.push('缓存池 ' + fmtNum(st.cached) + ' 张 · ' + st.bytesText + ' / ' + st.limitText);
    if (running && st.queue) parts.push('待生成 ' + fmtNum(st.queue));
    $('#preMeta').textContent = parts.join('  ·  ');
    $('#preStart').disabled = running || !!st.full;
    $('#preStop').disabled = !running;
    $('#preStart').textContent = (finished || atLimit) ? '重新预加载' : '开始预加载';
  }

  async function refreshPreload() {
    try {
      const d = await api('/api/preload');
      renderPreload(d.status);
    } catch (e) { /* 忽略 */ }
  }
  function startPreloadPolling() {
    stopPreloadPolling();
    refreshPreload();
    preTimer = setInterval(refreshPreload, 1500);
  }
  function stopPreloadPolling() {
    if (preTimer) { clearInterval(preTimer); preTimer = 0; }
  }

  $('#preStart').addEventListener('click', async () => {
    $('#preStart').disabled = true;
    try {
      const r = await post('/api/preload', { action: 'start' });
      renderPreload(r.status);
      toast('已开始预加载，缩略图会持续生成到缓存上限');
      startPreloadPolling();
    } catch (e) {
      toast('启动失败：' + e.message, true);
      $('#preStart').disabled = false;
    }
  });
  $('#preStop').addEventListener('click', async () => {
    try {
      const r = await post('/api/preload', { action: 'stop' });
      renderPreload(r.status);
      toast('已暂停预加载');
    } catch (e) {
      toast('暂停失败：' + e.message, true);
    }
  });

  function openSettings() {
    settingsEl.classList.add('is-open');
    settingsEl.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    applyTheme(getTheme());
    refreshSettings();
    startPreloadPolling();
  }
  function closeSettings() {
    settingsEl.classList.remove('is-open');
    settingsEl.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = state.viewer.open ? 'hidden' : '';
    stopPreloadPolling();
  }

  $('#btnSettings').addEventListener('click', openSettings);
  $('#setClose').addEventListener('click', closeSettings);
  settingsEl.addEventListener('click', e => { if (e.target === settingsEl) closeSettings(); });

  $$('#colsOptions button').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = setCols(Number(btn.dataset.cols));
      toast('显示数量：' + (COLS_TXT[n] || n));
    });
  });

  $('#trashPick').addEventListener('click', () => pickFolder('trash'));
  $('#trashReset').addEventListener('click', resetTrashDir);
  $('#trashClear').addEventListener('click', clearTrashDir);

  $$('#cacheOptions button').forEach(btn => {
    btn.addEventListener('click', async () => {
      const gb = Number(btn.dataset.gb);
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const r = await post('/api/settings', { cache_limit_gb: gb });
        renderCacheInfo(r.cache);
        if (r.cacheDirs) renderCacheDirs(r.cacheDirs);
        toast('缓存上限已设为 ' + gb + ' GB');
      } catch (e) {
        toast('设置失败：' + e.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  });

  $('#cachePrune').addEventListener('click', async () => {
    const btn = $('#cachePrune');
    btn.disabled = true;
    btn.textContent = '清理中…';
    try {
      const r = await post('/api/cache', { prune: true });
      renderCacheInfo(r.stats);
      toast(r.prune && r.prune.removed ? '已清理 ' + r.prune.removed + ' 张缩略图' : '没有需要清理的缩略图');
    } catch (e) {
      toast('清理失败：' + e.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即清理无用缩略图';
    }
  });

  $$('#themeOptions button').forEach(btn => {
    btn.addEventListener('click', () => setTheme(btn.dataset.theme));
  });

  /* ---------------- 首屏统计 ---------------- */
  function updateSubtitle() {
    const p = state.feeds.photo.total;
    const v = state.feeds.video.total;
    const total = p + v;
    if (!total) {
      $('#subtitle').textContent = '相册是空的，去授权一个文件夹吧';
      return;
    }
    const bits = [];
    if (p) bits.push(p + ' 张照片');
    if (v) bits.push(v + ' 个视频');
    $('#subtitle').textContent = bits.join(' · ');
  }

  async function loadCounts(refresh) {
    try {
      const rf = refresh ? '&refresh=1' : '';
      const [p, v] = await Promise.all([
        api('/api/media?kind=image&seed=1&offset=0&limit=1' + rf),
        api('/api/media?kind=video&seed=1&offset=0&limit=1' + rf)
      ]);
      state.feeds.photo.total = p.total;
      state.feeds.video.total = v.total;
      updateSubtitle();
    } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 瀑布流数据 ---------------- */
  const PAGE = 60;         // 每页 60 张：更小的一页更快返回，首屏秒开，靠服务端预生成保证下滑不断档
  const CHUNK = 30;        // 分帧插入 DOM，避免一次性卡顿
  const LOOKAHEAD_PX = 1400; // 距离底部还有 1.4 屏时就开始加载下一页
  const EAGER = 12;        // 首屏前 12 张优先加载

  /**
   * 帧回调：优先 rAF，但用 setTimeout 兜底。
   * 飞牛桌面里应用跑在 iframe 中，窗口还没显示时 rAF 不会触发，
   * 只用 rAF 会导致首次进入空白、刷新后才正常。
   */
  function nextFrame(fn) {
    let done = false;
    const run = () => { if (done) return; done = true; fn(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    setTimeout(run, 120);
  }

  function relayoutAll() {
    ['photo', 'video', 'folder'].forEach(k => grids[k].schedule());
  }

  /** 分批把卡片插入瀑布流，保持主线程可交互 */
  /* ---------------- 多选删除 ---------------- */

  function enterSelect() {
    if (sel.on) return;
    sel.on = true;
    document.body.classList.add('is-selecting');
    $('#selBar').hidden = false;
    syncSelBar();
  }

  function exitSelect() {
    sel.on = false;
    sel.items.clear();
    document.body.classList.remove('is-selecting');
    $('#selBar').hidden = true;
    $$('.card.is-sel, .folder-tile.is-sel').forEach(el => el.classList.remove('is-sel'));
  }

  function syncSelBar() {
    $('#selCount').textContent = '已选 ' + sel.items.size + ' 项';
  }

  function toggleSelect(meta, el) {
    if (sel.items.has(meta.path)) {
      sel.items.delete(meta.path);
      el.classList.remove('is-sel');
    } else {
      sel.items.set(meta.path, meta);
      el.classList.add('is-sel');
    }
    syncSelBar();
    if (!sel.items.size) exitSelect();
  }

  /** 长按 450ms 触发 pw:longpress；返回状态供 click 判断要不要吞掉这次点击 */
  function bindLongPress(el) {
    let timer = null, sx = 0, sy = 0, longFired = false, moved = false;
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };

    el.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      moved = false;
      longFired = false;
      sx = e.clientX; sy = e.clientY;
      cancel();
      timer = setTimeout(() => {
        timer = null;
        longFired = true;
        el.dispatchEvent(new CustomEvent('pw:longpress'));
        if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) {} }
      }, 450);
    });

    el.addEventListener('pointermove', e => {
      if (!timer) return;
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        moved = true;
        cancel();
      }
    });
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);

    return {
      consumed: () => { const v = longFired; longFired = false; return v; },
      moved: () => moved
    };
  }

  // 删文件夹时前端只知道删了 1 个条目，内部照片数得问服务端要
  async function refreshCounts() {
    for (const k of ['photo', 'video']) {
      const f = state.feeds[k];
      try {
        const d = await api('/api/media?kind=' + f.kind + '&seed=' + (f.seed || 0) + '&offset=0&limit=1');
        f.total = d.total;
      } catch (e) { /* 计数不准不影响使用，忽略 */ }
    }
    updateSubtitle();
  }

  async function deleteSelected() {
    const items = Array.from(sel.items.values());
    if (!items.length) return;
    const dirs = items.filter(i => i.isDir).length;
    const ok = await confirmBox('移入回收站',
      '<b>' + items.length + '</b> 项将被移入<b>应用回收站</b>' +
      (dirs ? '（含 <b>' + dirs + '</b> 个文件夹及其全部内容）' : '') +
      '。<br>文件只是换了位置，可在「设置 → 删除文件暂存位置」指向的文件夹里找回。',
      '移入回收站', 'move');
    if (!ok) return;

    const btn = $('#selDelete');
    btn.disabled = true;
    try {
      const r = await post('/api/delete', { paths: items.map(i => i.path), confirm: true });
      const results = r.results || [];
      const failed = results.filter(x => !x.ok);
      const failedPaths = new Set(failed.map(x => x.path));
      exitSelect();
      // 只移除真正成功的项：失败的文件还在原处，从列表里抹掉会让人以为删掉了
      items.forEach(it => { if (!failedPaths.has(it.path)) removeItemEverywhere(it.path); });
      if (items.some(it => it.isDir)) await refreshCounts();
      if (state.view === 'folder') await loadFolder(state.folder.path, false);
      if (failed.length) {
        toast('已移入回收站 ' + (items.length - failed.length) + ' 项，' + failed.length + ' 项失败：' + failed[0].error, true);
      } else {
        toast('已移入回收站 ' + items.length + ' 项');
      }
    } catch (e) {
      toast('移入回收站失败：' + e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  $('#selCancel').addEventListener('click', exitSelect);
  $('#selDelete').addEventListener('click', deleteSelected);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && sel.on) exitSelect();
  });

  function appendCards(kind, items, startIndex, small) {
    return new Promise(resolve => {
      const grid = grids[kind];
      const gen = grid.gen || 0;
      let i = 0;
      const step = () => {
        if (gen !== (grid.gen || 0)) { resolve(); return; }   // 已被 clear，放弃旧批次
        const frag = document.createDocumentFragment();
        const end = Math.min(i + CHUNK, items.length);
        for (; i < end; i++) {
          const item = items[i];
          const idx = startIndex + i;              // 必须按值捕获，否则所有卡片都会指向同一张
          const card = makeCard(item, small, i < EAGER && !small);
          card.grid = grid;
          card.item = item;
          card.index = idx;
          const meta = { path: item.path, name: item.name, kind: item.kind, isDir: false };
          const lp = bindLongPress(card.el);
          card.el.addEventListener('pw:longpress', () => {
            if (!sel.on) enterSelect();
            if (!sel.items.has(meta.path)) toggleSelect(meta, card.el);
          });
          card.el.addEventListener('click', () => {
            if (lp.consumed()) return;             // 长按已进入多选，吞掉这次点击
            if (sel.on) { toggleSelect(meta, card.el); return; }
            // 删除后列表会变短，缓存的 idx 会指错图；按 path 现查
            const list = currentItems(kind);
            const real = list.findIndex(x => x.path === meta.path);
            openViewer(kind, real < 0 ? 0 : real);
          });
          grid.add(card);
          frag.appendChild(card.el);
        }
        grid.el.appendChild(frag);
        grid.layout();
        if (i < items.length) nextFrame(step);
        else resolve();
      };
      step();
    });
  }

  async function loadFeed(kind, reset, refresh) {
    const f = state.feeds[kind];
    const grid = grids[kind];
    if (f.loading) {
      if (reset) f.pendingReset = true;    // 正在加载时点刷新，等这轮结束后重来
      return;
    }
    if (reset) {
      f.items = [];
      f.offset = 0;
      f.done = false;
      f.ready = false;
      f.seed = rand();
      grid.clear();
      $('#empty-' + kind).hidden = true;
    }
    if (f.done) return;

    f.loading = true;
    $('#sent-' + kind).classList.add('is-loading');
    try {
      const q = '/api/media?kind=' + f.kind + '&seed=' + f.seed + '&offset=' + f.offset +
                '&limit=' + PAGE + (refresh ? '&refresh=1' : '');
      const data = await api(q);
      f.total = data.total;
      f.loaded = true;
      const startIndex = f.items.length;
      // 先把数据放进列表（大图浏览依赖这个顺序），再分帧渲染
      data.items.forEach((item, i) => {
        item._idx = startIndex + i;
        f.items.push(item);
      });
      f.offset += data.items.length;
      if (f.offset >= f.total || !data.items.length) f.done = true;
      if (!f.total) { $('#empty-' + kind).hidden = false; syncAuthUI(); }
      updateSubtitle();
      await appendCards(kind, data.items, startIndex, false);
      f.ready = true;
    } catch (e) {
      toast('加载失败：' + e.message, true);
    } finally {
      f.loading = false;
      $('#sent-' + kind).classList.remove('is-loading');
      if (f.pendingReset) {
        f.pendingReset = false;
        loadFeed(kind, true, refresh);
      }
    }
  }

  function setupInfinite(kind) {
    const sentinel = $('#sent-' + kind);
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (!en.isIntersecting || state.view !== kind) return;
        // 首屏还没排完版时哨兵贴在顶部，别急着加载第二页
        if (!state.feeds[kind].ready) return;
        const grid = grids[kind];
        if (!grid.el.clientWidth || !parseFloat(grid.el.style.height || '0')) return;
        const r = sentinel.getBoundingClientRect();
        // 还没接近底部就不预取，避免首屏渲染完就猛拉几十页
        if (r.top < window.innerHeight + LOOKAHEAD_PX) loadFeed(kind, false);
      });
    }, { rootMargin: '1400px 0px' });
    io.observe(sentinel);
  }

  /* ---------------- 文件夹视图 ---------------- */
  const FOLDER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.1c.6 0 1.2.24 1.6.7l.9 1.05c.4.46 1 .75 1.6.75h5.8A2.5 2.5 0 0 1 21 10v6.5A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/></svg>';

  function renderPathbar(data) {
    const bar = $('#pathbar');
    bar.innerHTML = '';
    const drive = document.createElement('span');
    drive.className = 'drive';
    drive.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><circle cx="7" cy="7.5" r=".8" fill="currentColor"/></svg>';
    bar.appendChild(drive);

    const crumbs = data.crumbs || [];
    if (!crumbs.length) {
      const s = document.createElement('span');
      s.className = 'crumb is-last';
      s.textContent = '相册';
      bar.appendChild(s);
      return;
    }
    crumbs.forEach((c, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '›';
        bar.appendChild(sep);
      }
      const b = document.createElement('button');
      b.className = 'crumb' + (i === crumbs.length - 1 ? ' is-last' : '');
      b.textContent = c.name;
      b.addEventListener('click', () => {
        if (c.path !== state.folder.path) loadFolder(c.path, true);
      });
      bar.appendChild(b);
    });
    requestAnimationFrame(() => { bar.scrollLeft = bar.scrollWidth; });
  }

  /* ---------------- 文件夹排序 ---------------- */
  const SORT_STORE = 'pw-folder-sort';
  const SORT_LABEL = { name: '文件名', size: '大小', mtime: '修改时间' };
  const sortState = (() => {
    try {
      const o = JSON.parse(localStorage.getItem(SORT_STORE) || '{}');
      if (o && ['name', 'size', 'mtime'].indexOf(o.key) >= 0) {
        return { key: o.key, desc: !!o.desc };
      }
    } catch (e) { /* 忽略损坏的本地存储 */ }
    return { key: 'name', desc: false };
  })();

  function saveSort() {
    try { localStorage.setItem(SORT_STORE, JSON.stringify(sortState)); } catch (e) {}
  }

  /** 名称比较：中文按拼音、数字按数值（IMG_2 排在 IMG_10 前面） */
  function byName(a, b) {
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  }

  function folderComparator(key, desc) {
    return (a, b) => {
      let r = 0;
      if (key === 'size') {
        // 文件夹没有字节数，用内含项目数量代替，保证仍可比较
        const av = a.size != null ? a.size : (a.count || 0);
        const bv = b.size != null ? b.size : (b.count || 0);
        r = av - bv;
      } else if (key === 'mtime') {
        r = (a.mtime || 0) - (b.mtime || 0);
      }
      if (r === 0) r = byName(a, b);   // 同值（或按名称）时用名称兜底，保证顺序稳定
      return desc ? -r : r;
    };
  }

  function applyFolderSort(data) {
    if (!data) return data;
    const cmp = folderComparator(sortState.key, sortState.desc);
    if (Array.isArray(data.folders)) data.folders.sort(cmp);
    if (Array.isArray(data.files)) data.files.sort(cmp);
    return data;
  }

  /* ---------------- 文件夹搜索 ---------------- */
  function searchOpen(open) {
    searchEl.box.classList.toggle('is-open', open);
    if (open) setTimeout(() => searchEl.input.focus(), 40);
  }

  function clearSearch(keepOpen) {
    search.seq++;
    search.q = '';
    search.files = [];
    search.folders = [];
    searchEl.input.value = '';
    searchEl.close.hidden = true;
    searchEl.list.innerHTML = '';
    searchEl.view.hidden = true;
    searchEl.folderView.classList.remove('is-searching');
    if (!keepOpen) searchOpen(false);
  }

  function searchHighlight(name, q) {
    const safe = escapeHtml(name);
    if (!q) return safe;
    const at = name.toLowerCase().indexOf(q.toLowerCase());
    if (at < 0) return safe;
    return escapeHtml(name.slice(0, at)) + '<em>' +
           escapeHtml(name.slice(at, at + q.length)) + '</em>' +
           escapeHtml(name.slice(at + q.length));
  }

  function searchRelPath(p) {
    const base = (search.base || state.folder.path || '').replace(/[\\\/]+$/, '');
    if (!base) return p;
    return p.toLowerCase().indexOf(base.toLowerCase()) === 0
      ? p.slice(base.length).replace(/^[\\\/]+/, '')
      : p;
  }

  function searchRow(item, isDir) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'search-item';
    const nameHtml = searchHighlight(item.name, search.q);
    const sub = (isDir ? (item.rel || '') : searchRelPath(item.path)).replace(/\\/g, '/');
    const subHtml = sub && sub !== item.name
      ? '<span class="search-path">' + escapeHtml(sub) + '</span>'
      : '';
    const icon = isDir
      ? '<span class="search-dir-icon">' + FOLDER_SVG + '</span>'
      : '<img class="search-thumb" loading="lazy" alt="" src="' +
        thumbUrl(item.path, 160, item.mtime) + '">';
    row.innerHTML = icon +
      '<span class="search-meta">' +
        '<span class="search-name">' + nameHtml + '</span>' + subHtml +
      '</span>';
    if (isDir) {
      row.addEventListener('click', () => {
        clearSearch();
        loadFolder(item.path, true);
      });
    } else {
      row.addEventListener('click', () => {
        const idx = search.files.findIndex(x => x.path === item.path);
        openViewer('search', idx < 0 ? 0 : idx);
      });
    }
    row.dataset.path = item.path;
    return row;
  }

  function renderSearchResults(d) {
    const files = d.files || [];
    const folders = d.folders || [];
    const total = d.total || 0;
    const baseName = String(d.base || '').split(/[\\\/]/).filter(Boolean).pop() || '';
    searchEl.list.innerHTML = '';
    searchEl.empty.hidden = total > 0;
    searchEl.summary.innerHTML = total
      ? (baseName ? '在 <b>' + escapeHtml(baseName) + '</b> 中找到 ' : '找到 ') +
        '<b>' + total + '</b> 项' +
        (d.truncated ? '，仅显示前 ' + (files.length + folders.length) + ' 项' : '')
      : '';
    const frag = document.createDocumentFragment();
    folders.forEach(f => frag.appendChild(searchRow(f, true)));
    files.forEach(f => frag.appendChild(searchRow(f, false)));
    searchEl.list.appendChild(frag);
  }

  async function doSearch() {
    const q = searchEl.input.value.trim();
    const token = ++search.seq;
    search.q = q;
    searchEl.close.hidden = !q;
    if (!q) { clearSearch(true); return; }

    searchEl.folderView.classList.add('is-searching');
    searchEl.view.hidden = false;
    searchEl.empty.hidden = true;
    searchEl.list.innerHTML = '';
    searchEl.summary.textContent = '搜索中…';
    try {
      const d = await withTimeout(
        api('/api/search?q=' + encodeURIComponent(q) +
            '&path=' + encodeURIComponent(state.folder.path || '') +
            '&limit=200'),
        20000, '搜索超时，请缩小范围后重试');
      if (token !== search.seq) return;
      search.files = d.files || [];
      search.folders = d.folders || [];
      search.base = d.base || '';
      renderSearchResults(d);
    } catch (e) {
      if (token !== search.seq) return;
      search.files = [];
      search.folders = [];
      searchEl.summary.textContent = '';
      searchEl.empty.hidden = false;
      toast('搜索失败：' + e.message, true);
    }
  }

  searchEl.input.addEventListener('input', () => {
    searchEl.close.hidden = !searchEl.input.value.trim();
    clearTimeout(search.timer);
    search.timer = setTimeout(doSearch, 320);
  });

  searchEl.input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(search.timer);
      doSearch();
    } else if (e.key === 'Escape') {
      clearSearch();
    }
  });

  searchEl.close.addEventListener('click', e => {
    e.stopPropagation();
    clearSearch(true);
    searchEl.input.focus();
  });

  // 手机端默认只显示图标，点一下展开成整条输入框
  searchEl.box.addEventListener('click', () => {
    if (!searchEl.box.classList.contains('is-open')) searchOpen(true);
  });

  searchEl.input.addEventListener('blur', () => {
    setTimeout(() => {
      if (!searchEl.input.value.trim()) searchOpen(false);
    }, 180);
  });

  async function loadFolder(path, push, refresh) {
    if (search.q) clearSearch();       // 任何目录跳转都会退出搜索状态
    const st = state.folder;
    // 每次加载递增序号：并发/快速连点时，只有最新一次的结果会落地，旧的直接丢弃
    const token = ++st.seq;
    st.loading = true;
    st.path = path || '';                 // 先更新目标路径，失败/慢请求期间视图也不至于“不知道要去哪”
    try {
      const data = await withTimeout(
        api('/api/folder?path=' + encodeURIComponent(path || '') +
            (refresh ? '&refresh=1' : '')),
        8000, '打开文件夹超时');
      if (token !== st.seq) return;      // 已有更新的加载，放弃本次结果
      st.data = data;
      applyFolderSort(data);             // 按当前排序设置整理子文件夹与文件
      if (push) {
        st.stack = st.stack.slice(0, st.index + 1);
        if (st.stack[st.index] !== st.path) {
          st.stack.push(st.path);
          st.index = st.stack.length - 1;
        }
      }
      renderPathbar(data);
      renderFolders(data);
      renderFolderFiles(data);
      syncNavButtons();
      $('#copyPath').disabled = !st.path;
      // 手动导航（进入子目录、前进后退）回到顶部；视图切换由 setView 负责恢复位置
      if (push) window.scrollTo({ top: 0, behavior: 'auto' });
    } catch (e) {
      if (token === st.seq) toast('打开文件夹失败：' + e.message, true);
    } finally {
      if (token === st.seq) st.loading = false;
    }
  }

  function syncNavButtons() {
    const st = state.folder;
    $('#navBack').disabled = st.index <= 0;
    $('#navFwd').disabled = st.index >= st.stack.length - 1;
    $('#navUp').disabled = !st.path;
  }

  function renderFolders(data) {
    const grid = $('#folderGrid');
    grid.innerHTML = '';
    const folders = data.folders || [];
    $('#folderSection').hidden = !folders.length;

    folders.forEach((f, i) => {
      const tile = document.createElement('button');
      tile.className = 'folder-tile';
      const tone = f.favorites ? 'gold' : (i % 3 === 1 ? 'mint' : '');
      const cover = f.cover
        ? '<img src="' + BASE + f.cover + '" alt="" loading="lazy" onload="this.classList.add(\'loaded\')">'
        : '<div class="folder-empty-cover">' + FOLDER_SVG + '</div>';
      tile.innerHTML =
        '<div class="folder-cover">' +
          '<div class="folder-tab ' + tone + '"></div>' +
          cover +
        '</div>' +
        '<div class="folder-info">' +
          '<div class="folder-name">' + (f.favorites ? '<span class="star">★</span>' : '') +
            '<span class="fname"></span></div>' +
          '<div class="folder-sub">' + (f.count ? f.count + ' 项' : '空文件夹') + '</div>' +
        '</div>' +
        '<div class="folder-arrow"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg></div>';
      tile.querySelector('.fname').textContent = f.name;
      // 「我的收藏」是虚拟入口，不参与多选删除
      if (f.favorites) {
        tile.addEventListener('click', () => loadFolder(f.path, true));
      } else {
        const meta = { path: f.path, name: f.name, kind: 'dir', isDir: true };
        const lp = bindLongPress(tile);
        tile.addEventListener('pw:longpress', () => {
          if (!sel.on) enterSelect();
          if (!sel.items.has(meta.path)) toggleSelect(meta, tile);
        });
        tile.addEventListener('click', () => {
          if (lp.consumed()) return;
          if (sel.on) { toggleSelect(meta, tile); return; }
          loadFolder(f.path, true);
        });
      }
      grid.appendChild(tile);
    });
  }

  function renderFolderFiles(data) {
    const grid = grids.folder;
    grid.clear();
    const files = data.files || [];
    $('#filesHead').hidden = !files.length;
    $('#filesCount').textContent = files.length ? files.length + ' 个文件' : '';
    $('#empty-folder').hidden = !!(data.folders && data.folders.length) || !!files.length;
    if (files.length) appendCards('folder', files, 0, true);
  }

  /* 排序菜单：切换后本地重排，无需重新请求 */
  const sortPop = $('#sortPop');
  const sortBtn = $('#folderSort');

  function renderSortUI() {
    $$('#sortPop .sort-item[data-sort]').forEach(b => {
      b.classList.toggle('is-on', b.dataset.sort === sortState.key);
    });
    $('#sortDirLabel').textContent = sortState.desc ? '降序' : '升序';
    $('#sortDirIcon').textContent = sortState.desc ? '↓' : '↑';
    sortBtn.title = '排序方式：' + SORT_LABEL[sortState.key] + (sortState.desc ? ' 降序' : ' 升序');
  }

  function closeSortPop() {
    sortPop.hidden = true;
    sortBtn.setAttribute('aria-expanded', 'false');
  }

  function resortCurrentFolder() {
    const d = state.folder.data;
    if (!d) return;
    applyFolderSort(d);
    renderFolders(d);
    renderFolderFiles(d);
  }

  sortBtn.addEventListener('click', e => {
    e.stopPropagation();
    const open = sortPop.hidden;
    sortPop.hidden = !open;
    sortBtn.setAttribute('aria-expanded', String(open));
    if (open) renderSortUI();
  });

  sortPop.addEventListener('click', e => {
    const opt = e.target.closest('[data-sort]');
    if (opt) {
      sortState.key = opt.dataset.sort;
      saveSort(); renderSortUI(); resortCurrentFolder();
      return;
    }
    if (e.target.closest('[data-sort-dir]')) {
      sortState.desc = !sortState.desc;
      saveSort(); renderSortUI(); resortCurrentFolder();
    }
  });

  document.addEventListener('click', e => {
    if (!sortPop.hidden && !e.target.closest('.sort-wrap')) closeSortPop();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !sortPop.hidden) { closeSortPop(); e.stopPropagation(); }
  }, true);

  renderSortUI();

  $('#navBack').addEventListener('click', () => {
    const st = state.folder;
    if (st.index > 0) { st.index--; loadFolder(st.stack[st.index], false); }
  });
  $('#navFwd').addEventListener('click', () => {
    const st = state.folder;
    if (st.index < st.stack.length - 1) { st.index++; loadFolder(st.stack[st.index], false); }
  });
  $('#navUp').addEventListener('click', () => {
    const st = state.folder;
    if (!st.path) return;
    const crumbs = (st.data && st.data.crumbs) || [];
    const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2].path : '';
    loadFolder(parent, true);
  });
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 回退 */ }
    // HTTP 环境下没有 clipboard API，用隐藏 textarea + execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  $('#copyPath').addEventListener('click', async () => {
    const p = state.folder.path || (state.folder.data && state.folder.data.path) || '';
    if (!p) {
      toast('当前是根目录，进入具体文件夹后再复制', true);
      return;
    }
    const ok = await copyText(p);
    toast(ok ? '已复制：' + p : '复制失败，可手动选中地址', !ok);
  });

  $('#folderRefresh').addEventListener('click', () => {
    loadFolder(state.folder.path, false, true);
  });

  /* ---------------- 大图浏览 ---------------- */
  const viewer = $('#viewer');
  const vImage = $('#vImage');
  const vVideo = $('#vVideo');
  const vStage = $('#vStage');
  const vFrame = $('#vFrame');
  let slideToken = 0;         // 滑动切图序号，用于打断过期的动画回调
  let slideBusyUntil = 0;     // 动画进行中，忽略连击
  const sheet = $('#sheet');
  let swapToken = 0;

  // 视频编码不受支持时给个明确提示，而不是一直转圈
  vVideo.addEventListener('error', () => {
    if (!state.viewer.open) return;
    const it = state.viewer.items[state.viewer.index];
    if (!it || it.kind !== 'video') return;
    toast('该视频无法播放：浏览器可能不支持它的编码格式', true);
  });

  const PREVIEW_ZOOM = 8;      // 预览图最大放大倍率
  const FULL_ZOOM = 32;        // 原图最大放大倍率（width 缩放后可以放心到 1:1）
  let fullState = { path: null, loading: false, loaded: false, failed: false, progress: 0 };
  let lastFullPath = null;        // 上一次渲染的图片，用于判断何时释放原图 blob

  function previewWidth() {
    const w = window.innerWidth || 1440;
    if (w <= 720) return 1280;
    if (w <= 1900) return 1920;
    return 2560;
  }

  /** 放大上限：至少 6×，最多 FULL_ZOOM；width 缩放无插值损失，直接放到 1:1 像素比例 */
  function zoomMaxFor() {
    const nat = nativeRatio();
    if (!isFinite(nat) || nat <= 0) return PREVIEW_ZOOM;
    return clamp(nat, 6, FULL_ZOOM);
  }

  /** 当前这张图「1 图像像素 = 1 CSS 像素」所需的缩放倍率 */
  function nativeRatio() {
    const nat = vImage.naturalWidth;
    const disp = baseW || vImage.offsetWidth || 0;
    if (!nat || !disp) return 1;
    return nat / disp;
  }

  function isFullLoaded(item) {
    return !!item && fullState.path === item.path && fullState.loaded;
  }

  /** 只保留「上级文件夹 / 所在文件夹」两级，用于大图左上角 */
  function folderLabels(p) {
    const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
    if (parts.length <= 1) return [];
    parts.pop();                                   // 去掉文件名
    return parts.slice(-3);                        // 只保留最近三级
  }

  /** 去掉文件名，得到所在文件夹的绝对路径 */
  function dirOf(p) {
    const s = String(p || '');
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i > 0 ? s.slice(0, i) : s;
  }

  const FOLDER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.1c.6 0 1.2.24 ' +
    '1.6.7l.9 1.05c.4.46 1 .75 1.6.75h5.8A2.5 2.5 0 0 1 21 10v6.5A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 ' +
    '3 16.5z"/></svg>';

  function updateMeta(item) {
    if (!item) return;
    const v = state.viewer;
    const pv = $('#vPath');
    if (pv) {
      const labels = folderLabels(item.path);
      if (labels.length) {
        pv.hidden = false;
        pv.innerHTML = FOLDER_ICON + '<span></span>';
        pv.querySelector('span').textContent = labels.join('  /  ');
        pv.title = labels.join(' / ');
      } else {
        pv.hidden = true;
      }
    }
    const bits = [];
    if (item.kind === 'video') bits.push('视频');
    if (item.kind === 'image') bits.push(isFullLoaded(item) ? '原图' : '预览');
    if (item.w && item.h) bits.push(item.w + ' × ' + item.h);
    if (item.size) bits.push(fmtSize(item.size));
    bits.push((v.index + 1) + ' / ' + v.items.length);
    $('#vMeta').textContent = bits.join('  ·  ');
  }

  function updateOrigButton(item) {
    const btn = $('#vOrig');
    if (!btn) return;
    if (!item || item.kind !== 'image') { btn.hidden = true; return; }
    btn.hidden = false;
    const same = fullState.path === item.path;
    const loaded = same && fullState.loaded;
    const loading = same && fullState.loading;
    const pct = loading ? (fullState.progress || 0) : 0;
    btn.classList.toggle('is-on', loaded);
    btn.classList.toggle('is-loading', loading);
    btn.querySelector('.dock-label').textContent =
      loaded ? '原图 ✓' : (loading ? (pct > 0 ? Math.round(pct * 100) + '%' : '加载中') : '原图');
    const bar = btn.querySelector('.dock-bar-fill');
    if (bar) bar.style.width = (loading && pct > 0) ? Math.round(pct * 100) + '%' : '0%';
  }

  function updateOneButton() {
    const btn = $('#vOne');
    if (!btn) return;
    const item = state.viewer.items[state.viewer.index];
    const show = state.viewer.open && item && item.kind === 'image';
    btn.hidden = !show;
    if (!show) return;
    const nat = nativeRatio();
    btn.classList.toggle('is-on', zoom.s >= nat * 0.96 && nat > 1.01);
  }

  // 原图以 blob 方式加载，才能读到下载进度；保留最近一个，替换时释放
  const fullBlob = { url: null };
  function revokeFullBlob() {
    if (fullBlob.url) {
      URL.revokeObjectURL(fullBlob.url);
      fullBlob.url = null;
    }
  }

  /** 文件小于 1000KB 且像素不超过 2400 万：直接用原图当预览，省掉一次预览请求 */
  function isDirectOriginal(item) {
    if (!item || item.kind !== 'image') return false;
    const sizeOk = item.size && item.size < 1000 * 1024;
    const px = (item.w || 0) * (item.h || 0);
    return !!sizeOk && px > 0 && px <= 24e6;
  }

  /**
   * 加载原图。
   * silent=true 时不弹提示、不自动放大（用于「放大到超过预览分辨率」时的自动升级）
   */
  function loadOriginal(silent) {
    const item = state.viewer.items[state.viewer.index];
    if (!item || item.kind !== 'image') return Promise.resolve(false);
    if (fullState.path === item.path && (fullState.loading || fullState.loaded)) {
      return Promise.resolve(fullState.loaded);
    }
    if (fullState.path === item.path && fullState.failed && !silent) {
      // 手动重试
    }

    const wasLowZoom = zoom.s <= 1.05;
    fullState = { path: item.path, loading: true, loaded: false, failed: false };
    updateOrigButton(item);
    const token = swapToken;

    const url = fileUrl(item.path) + '&v=' + (item.mtime || 0);

    return new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'blob';

      // 用已下载字节 / 总字节算进度，显示在「原图」按钮下方
      xhr.onprogress = ev => {
        if (token !== swapToken || !fullState.loading) return;
        const total = ev.lengthComputable ? ev.total : (item.size || 0);
        if (total > 0) {
          fullState.progress = Math.min(1, ev.loaded / total);
          updateOrigButton(item);
        }
      };

      const settle = ok => {
        if (token !== swapToken) { resolve(false); return; }
        fullState.loading = false;
        fullState.loaded = ok;
        fullState.failed = !ok;
        if (ok) fullState.progress = 1;
        updateOrigButton(item);
        updateMeta(item);
        resolve(ok);
      };

      xhr.onload = () => {
        if (token !== swapToken) { resolve(false); return; }
        if (xhr.status < 200 || xhr.status >= 300 || !xhr.response) {
          if (!silent) toast('原图加载失败，可重试或检查文件权限', true);
          settle(false);
          return;
        }
        const objUrl = URL.createObjectURL(xhr.response);
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          if (token !== swapToken) { URL.revokeObjectURL(objUrl); resolve(false); return; }
          revokeFullBlob();
          fullBlob.url = objUrl;
          vImage.src = objUrl;
          vImage.classList.add('is-shown');
          updateOneButton();
          settle(true);
          if (!silent) {
            toast('已载入原图 ' + img.naturalWidth + '×' + img.naturalHeight + '，可放大到 1:1');
            // 用户是主动想看细节的：把画面推近一些，让清晰度变化立刻可见
            if (wasLowZoom) {
              setTimeout(() => {
                if (token !== swapToken) return;
                zoom.s = 2;
                zoom.x = 0;
                zoom.y = 0;
                clampZoomPan();
                applyZoom(true);
              }, 80);
            }
          }
        };
        img.onerror = () => {
          URL.revokeObjectURL(objUrl);
          if (!silent) toast('原图解析失败', true);
          settle(false);
        };
        img.src = objUrl;
      };
      xhr.onerror = () => {
        if (!silent) toast('原图加载失败，网络异常', true);
        settle(false);
      };
      xhr.send();
    });
  }

  /** 放大到超过预览像素时，自动换成原图——这样继续放大不会再糊 */
  function maybeAutoUpgrade() {
    if (!state.viewer.open) return;
    const item = state.viewer.items[state.viewer.index];
    if (!item || item.kind !== 'image') return;
    if (fullState.path === item.path && (fullState.loaded || fullState.loading)) return;
    if (fullState.path === item.path && fullState.failed) return;
    const nat = nativeRatio();
    if (zoom.s > nat * 0.97) loadOriginal(true);
  }

  /** 1:1：按图像原始像素显示 */
  async function zoomToNative() {
    const item = state.viewer.items[state.viewer.index];
    if (!item || item.kind !== 'image') return;
    if (!isFullLoaded(item)) {
      const ok = await loadOriginal(true);
      if (!ok) { toast('原图加载失败，无法 1:1 显示', true); return; }
    }
    const nat = nativeRatio();
    zoom.s = clamp(nat, 1, FULL_ZOOM);
    zoom.x = 0;
    zoom.y = 0;
    clampZoomPan();
    applyZoom(true);
    updateOneButton();
  }

  function currentItems(from) {
    if (from === 'folder') {
      const d = state.folder.data;
      return (d && d.files) || [];
    }
    if (from === 'search') return search.files;
    return state.feeds[from].items;
  }

  // 舞台底部留白取工具栏实际占位，图片才能在工具栏上方的区域垂直居中
  function syncViewerDockPad() {
    const dock = document.getElementById('dock');
    if (!dock || !viewer) return;
    const r = dock.getBoundingClientRect();
    // 工具栏隐藏（如多选态）时用兜底值，避免留白塌成 0
    const pad = r.height > 0 && r.top > 0
      ? Math.max(0, window.innerHeight - r.top)
      : 0;
    if (pad > 0) viewer.style.setProperty('--vdock', pad + 'px');
    else viewer.style.removeProperty('--vdock');
  }

  function openViewer(from, index) {
    state.viewer.from = from;
    state.viewer.items = currentItems(from).slice();
    state.viewer.index = index;
    state.viewer.open = true;
    state.viewer.scrollY = window.scrollY || window.pageYOffset || 0;   // 关闭时回到原位
    viewer.classList.add('is-open');
    viewer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    closeSheet(true);
    syncViewerDockPad();
    resetSlide();
    renderViewer();
    pushViewerHistory();       // 给系统返回键留一层缓冲，避免直接退出应用
  }

  function closeViewer(fromPop) {
    if (!state.viewer.open) return;
    const backY = state.viewer.scrollY || 0;
    state.viewer.open = false;
    viewer.classList.remove('is-open');
    viewer.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    closeSheet(true);
    stopVideo();
    resetZoom(false);
    resetSlide();
    revokeFullBlob();
    lastFullPath = null;
    // 关闭遮罩后把页面滚回打开前的位置，避免回到列表顶部
    if (backY > 0) {
      window.scrollTo({ top: backY, behavior: 'auto' });
      requestAnimationFrame(() => window.scrollTo({ top: backY, behavior: 'auto' }));
    }
    if (fromPop === true) viewerHistory = false;   // 历史已被返回键消费
    else dropViewerHistory();                      // 主动关闭：把缓冲的那条弹掉
  }

  /* ---------------- 系统返回键（移动端） ----------------
     打开大图时往历史里压一条记录，手机的系统返回键就不会直接退出应用，
     而是触发 popstate，由下面的处理关闭当前层。 */

  function pushViewerHistory() {
    if (viewerHistory) return;
    try { history.pushState({ pwViewer: 1 }, ''); viewerHistory = true; } catch (e) { /* 不支持则放弃 */ }
  }

  function dropViewerHistory() {
    if (!viewerHistory) return;
    viewerHistory = false;
    ignorePop++;
    try { history.back(); } catch (e) { ignorePop--; }
  }

  // 超清层、详情是大图之上的临时层，没有独立历史条目：
  // 关掉它们后补压一条，保证返回键始终还有一层缓冲。
  function rearmViewerHistory() {
    if (!state.viewer.open) return;
    try { history.pushState({ pwViewer: 1 }, ''); viewerHistory = true; } catch (e) {}
  }

  window.addEventListener('popstate', () => {
    if (ignorePop > 0) { ignorePop--; return; }
    if (state.viewer.open && state.viewer.sheet) { closeSheet(); rearmViewerHistory(); return; }
    if (state.viewer.open) { closeViewer(true); return; }
  });

  /* ---------------- 大图缩放（滚轮 / 捏合 / 双击 / 拖动） ---------------- */
  const zoom = { s: 1, x: 0, y: 0, rs: 1, rx: 0, ry: 0 };
  // 1× 时图片在舞台里的实际显示尺寸。放大改为直接调宽高（不再用 transform scale），
  // 这样浏览器按目标尺寸光栅化，任何倍率都清晰；transform 只承担平移。
  let baseW = 0, baseH = 0;

  function canZoom() {
    if (!state.viewer.open) return false;
    const it = state.viewer.items[state.viewer.index];
    return !!it && it.kind === 'image';
  }
  // 双击/复位的过渡时长；动画期间用 scale 做视觉过渡，结束后把宽高落定，
  // 这样既流畅又能保持最终 1:1 的清晰度
  const ZOOM_ANIM_MS = 220;
  let zoomAnimId = 0;
  let zoomAnimUntil = 0;

  /** 把当前视觉状态固化为目标倍率（动画收尾，也用于无动画的直接落位） */
  function commitZoom(z) {
    if (z <= 1.001) {
      vImage.style.maxWidth = '';
      vImage.style.maxHeight = '';
      vImage.style.width = '';
      vImage.style.height = '';
      vImage.style.transform = '';
    } else {
      vImage.style.maxWidth = 'none';
      vImage.style.maxHeight = 'none';
      vImage.style.width = Math.round(baseW * z) + 'px';
      vImage.style.height = Math.round(baseH * z) + 'px';
      vImage.style.transform = 'translate3d(' + zoom.x + 'px,' + zoom.y + 'px,0)';
    }
    vImage.style.transformOrigin = '';
    // 下一帧再恢复 CSS 的 opacity 过渡：同帧恢复会让刚落定的宽高吃到过渡，滚轮缩放会卡
    requestAnimationFrame(() => { vImage.style.transition = ''; });
    zoom.rs = z; zoom.rx = zoom.x; zoom.ry = zoom.y;
  }

  function applyZoom(animate) {
    const z = zoom.s;
    if (!baseW) {
      baseW = vImage.offsetWidth || 0;
      baseH = vImage.offsetHeight || 0;
    }
    if (!baseW) return;

    const cur = zoom.rs || 1;              // 当前实际渲染倍率
    const rx = zoom.rx || 0;               // 当前实际平移
    const ry = zoom.ry || 0;
    const id = ++zoomAnimId;

    // 无动画，或目标与现状几乎一致：直接落位
    if (!animate || Math.abs(z - cur) < 0.02) {
      vImage.style.transition = 'none';
      commitZoom(z);
      vImage.classList.toggle('is-zoomed', z > 1.01);
      updateOneButton();
      if (z > 1.01) maybeAutoUpgrade();
      return;
    }

    // 起点：把当前视觉尺寸固定成宽高，位移用当前实际值
    vImage.style.transition = 'none';
    vImage.style.maxWidth = 'none';
    vImage.style.maxHeight = 'none';
    vImage.style.width = Math.round(baseW * cur) + 'px';
    vImage.style.height = Math.round(baseH * cur) + 'px';
    vImage.style.transformOrigin = '50% 50%';
    vImage.style.transform = 'translate3d(' + rx + 'px,' + ry + 'px,0)';
    void vImage.offsetWidth;               // 强制回流，浏览器才会认这段起点

    // 终点：位移与 scale 一起过渡，视觉尺寸从 cur 平滑到 z
    vImage.style.transition = 'transform ' + ZOOM_ANIM_MS + 'ms cubic-bezier(.22,.68,.28,1)';
    vImage.style.transform =
      'translate3d(' + zoom.x + 'px,' + zoom.y + 'px,0) scale(' + (z / cur) + ')';
    zoomAnimUntil = performance.now() + ZOOM_ANIM_MS;

    const done = () => {
      if (id !== zoomAnimId) return;       // 已被后续操作接管
      vImage.removeEventListener('transitionend', done);
      commitZoom(z);
    };
    vImage.addEventListener('transitionend', done, { once: true });
    // transitionend 在部分场景不触发（元素被隐藏、标签页切后台），兜底收尾
    setTimeout(() => { if (id === zoomAnimId) done(); }, ZOOM_ANIM_MS + 100);

    vImage.classList.toggle('is-zoomed', z > 1.01);
    updateOneButton();
    if (z > 1.01) maybeAutoUpgrade();
  }

  function resetZoom(animate) {
    zoom.s = 1; zoom.x = 0; zoom.y = 0;
    applyZoom(animate);
  }
  function clampZoomPan() {
    const fw = (vFrame ? vFrame.clientWidth : vStage.clientWidth) || 0;
    const fh = (vFrame ? vFrame.clientHeight : vStage.clientHeight) || 0;
    const maxX = Math.max(0, (baseW * zoom.s - fw) / 2);
    const maxY = Math.max(0, (baseH * zoom.s - fh) / 2);
    zoom.x = clamp(zoom.x, -maxX, maxX);
    zoom.y = clamp(zoom.y, -maxY, maxY);
  }
  function zoomAt(px, py, factor, animate) {
    const next = clamp(zoom.s * factor, 1, zoomMaxFor());
    if (Math.abs(next - zoom.s) < 0.0005) return;
    if (next <= 1.001) {
      zoom.s = 1; zoom.x = 0; zoom.y = 0;
      applyZoom(animate);
      return;
    }
    // 以图片当前视觉中心反推未变换中心，保证光标下的像素不动
    const r = vImage.getBoundingClientRect();
    const bcx = r.left + r.width / 2 - zoom.x;
    const bcy = r.top + r.height / 2 - zoom.y;
    const dx = (px - bcx - zoom.x) / zoom.s;
    const dy = (py - bcy - zoom.y) / zoom.s;
    zoom.s = next;
    zoom.x = px - bcx - dx * zoom.s;
    zoom.y = py - bcy - dy * zoom.s;
    clampZoomPan();
    applyZoom(animate);
  }
  /* 双击分级缩放：
     普通照片 1x ↔ 第一级；
     24MP 及以上照片 1x → 一级 → 二级，再按原路逐级退回。
     双击位置作为缩放锚点，光标下的像素保持不动。 */
  const ZOOM_L1 = 2.6;
  const ZOOM_L2 = 5.2;
  const BIG_PHOTO_PX = 24e6;      // 宽高乘积达到 24MP 才启用第二级

  /** 原图像素总数。索引里带的是图片头解析出的原始尺寸，比当前预览图更准。 */
  function photoPixels() {
    const it = state.viewer.items[state.viewer.index];
    const w = (it && it.w) || vImage.naturalWidth || 0;
    const h = (it && it.h) || vImage.naturalHeight || 0;
    return w * h;
  }

  function zoomLadder() {
    return photoPixels() >= BIG_PHOTO_PX ? [1, ZOOM_L1, ZOOM_L2] : [1, ZOOM_L1];
  }

  /** 缩放到指定倍率，并保持 (px,py) 处的像素不动 */
  function zoomTo(px, py, target, animate) {
    target = clamp(target, 1, zoomMaxFor());
    if (Math.abs(target - zoom.s) < 0.002) return;
    if (target <= 1.001) { resetZoom(animate); return; }
    const r = vImage.getBoundingClientRect();
    const bcx = r.left + r.width / 2 - zoom.x;
    const bcy = r.top + r.height / 2 - zoom.y;
    const dx = (px - bcx - zoom.x) / zoom.s;
    const dy = (py - bcy - zoom.y) / zoom.s;
    zoom.s = target;
    zoom.x = px - bcx - dx * zoom.s;
    zoom.y = py - bcy - dy * zoom.s;
    clampZoomPan();
    applyZoom(animate);
  }

  function zoomToggle(px, py) {
    if (performance.now() < zoomAnimUntil) return;   // 上一段缩放动画还没结束
    const ladder = zoomLadder();
    const maxIdx = ladder.length - 1;
    // 取最接近的档位，用户捏合到中间倍率时也能接着走
    let idx = 0, best = Infinity;
    ladder.forEach((v, i) => {
      const d = Math.abs(zoom.s - v);
      if (d < best) { best = d; idx = i; }
    });
    // 已在最高档：一次双击直接回到原始倍率，不再逐级退回
    if (idx >= maxIdx) { resetZoom(true); return; }
    loadOriginal(true);                    // 双击即取原图，放大后能看清细节
    zoomTo(px, py, ladder[idx + 1], true);
  }

  // 滚轮 / 触控板捏合
  vStage.addEventListener('wheel', e => {
    if (!canZoom()) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0018));
    zoomAt(e.clientX, e.clientY, factor, false);
    if (zoom.s > 1.01) loadOriginal(true);   // 滚轮放大即取原图
  }, { passive: false });

  // 触摸双击已经处理过的短时间内，忽略浏览器合成的 dblclick，
  // 否则同一次手势会执行两次 toggle，放大后立刻又被还原。
  let touchZoomAt = 0;

  // 双击放大 / 复原
  vImage.addEventListener('dblclick', e => {
    if (!canZoom()) return;
    if (Date.now() - touchZoomAt < 600) return;
    e.preventDefault();
    zoomToggle(e.clientX, e.clientY);
  });

  // 鼠标拖动平移（仅放大后）
  let drag = null;
  vImage.addEventListener('mousedown', e => {
    if (!canZoom() || zoom.s <= 1.01) return;
    drag = { x: e.clientX, y: e.clientY, ox: zoom.x, oy: zoom.y };
    vImage.classList.add('is-dragging');
    e.preventDefault();
  });
  window.addEventListener('mousemove', e => {
    if (!drag) return;
    zoom.x = drag.ox + (e.clientX - drag.x);
    zoom.y = drag.oy + (e.clientY - drag.y);
    clampZoomPan();
    applyZoom(false);
  });
  window.addEventListener('mouseup', () => {
    if (!drag) return;
    drag = null;
    vImage.classList.remove('is-dragging');
  });

  // 触屏：双指捏合缩放、单指拖动平移
  let pinch = null;
  let panTouch = null;
  const dist2 = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  vStage.addEventListener('touchstart', e => {
    if (!canZoom()) return;
    if (e.touches.length === 2) {
      const a = e.touches[0], b = e.touches[1];
      pinch = { d: dist2(a, b) };
      panTouch = null;
    } else if (e.touches.length === 1 && zoom.s > 1.01) {
      panTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY, ox: zoom.x, oy: zoom.y };
    }
  }, { passive: true });

  vStage.addEventListener('touchmove', e => {
    if (!canZoom()) return;
    if (pinch && e.touches.length === 2) {
      const a = e.touches[0], b = e.touches[1];
      const d = dist2(a, b);
      if (pinch.d > 0) zoomAt((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, d / pinch.d, false);
      pinch.d = d;
      if (zoom.s > 1.01) loadOriginal(true);   // 捏合放大即取原图
      e.preventDefault();
    } else if (panTouch && e.touches.length === 1) {
      const t = e.touches[0];
      zoom.x = panTouch.ox + (t.clientX - panTouch.x);
      zoom.y = panTouch.oy + (t.clientY - panTouch.y);
      clampZoomPan();
      applyZoom(false);
      e.preventDefault();
    }
  }, { passive: false });

  vStage.addEventListener('touchend', e => {
    if (e.touches.length < 2) pinch = null;
    if (e.touches.length === 0) panTouch = null;
    if (zoom.s > 1 && zoom.s < 1.05) { zoom.s = 1; zoom.x = 0; zoom.y = 0; applyZoom(true); }
  }, { passive: true });

  // 双击 / 双击（触屏）切换缩放：移动端 WebView 不一定派发 dblclick
  let lastTap = 0, lastTapX = 0, lastTapY = 0;
  vStage.addEventListener('touchend', e => {
    if (!e.changedTouches.length || !canZoom()) return;
    const t = e.changedTouches[0];
    const now = Date.now();
    const dx = Math.abs(t.clientX - lastTapX);
    const dy = Math.abs(t.clientY - lastTapY);
    if (now - lastTap < 320 && dx < 40 && dy < 40) {
      lastTap = 0;
      touchZoomAt = Date.now();
      zoomToggle(t.clientX, t.clientY);
    } else {
      lastTap = now;
      lastTapX = t.clientX;
      lastTapY = t.clientY;
    }
  }, { passive: true });

  function stopVideo() {
    try { vVideo.pause(); } catch (e) {}
    vVideo.removeAttribute('src');
    vVideo.load();
  }

  // 记录 1× 时图片的实际显示尺寸，作为放大基准
  function captureBase() {
    if (zoom.s <= 1.001 && vImage.offsetWidth) {
      baseW = vImage.offsetWidth;
      baseH = vImage.offsetHeight;
    }
  }

  function renderViewer() {
    const v = state.viewer;
    const items = v.items;
    if (!items.length) { closeViewer(); return; }
    v.index = clamp(v.index, 0, items.length - 1);
    const item = items[v.index];

    $('#vName').textContent = item.name || '';

    $('#vPrev').disabled = v.index <= 0;
    $('#vNext').disabled = v.index >= items.length - 1;

    updateFavButton(!!item.fav);
    baseW = 0; baseH = 0;               // 换图后基准尺寸要重新量
    resetZoom(false);
    if (lastFullPath && lastFullPath !== item.path) revokeFullBlob();
    lastFullPath = item.path;

    const token = ++swapToken;
    fullState = { path: null, loading: false, loaded: false, failed: false };
    updateMeta(item);          // 必须在重置 fullState 之后，否则会显示上一张的「原图」状态
    if (item.kind === 'video') {
      vImage.classList.remove('is-shown');
      vImage.removeAttribute('src');
      vVideo.classList.add('is-shown');
      vVideo.src = fileUrl(item.path);
      vVideo.poster = thumbUrl(item.path, 960, item.mtime);
      vVideo.load();
    } else {
      stopVideo();
      vVideo.classList.remove('is-shown');
      const prevW = previewWidth();
      if (isDirectOriginal(item)) {
        // 小文件、像素也不高：直接用原图，省掉预览这一次往返
        fullState = { path: item.path, loading: false, loaded: true, failed: false, progress: 1 };
        vImage.classList.remove('is-shown');
        vImage.src = fileUrl(item.path) + '&v=' + (item.mtime || 0);
        vImage.onload = () => {
          if (token !== swapToken) return;
          vImage.classList.add('is-shown');
          captureBase();
          updateOneButton();
        };
      } else {
        // 先上高清预览（1920/2560）秒开；原图等用户点「原图」、双击、滚轮或捏合时才加载
        const preview = thumbUrl(item.path, prevW, item.mtime);
        vImage.classList.remove('is-shown');
        vImage.src = preview;
        vImage.onload = () => {
          if (token !== swapToken) return;
          vImage.classList.add('is-shown');
          captureBase();
          updateOneButton();
        };
        // 原图本身就不比预览大（小图/截图）时，直接视作已加载，避免白跑一次请求
        if (item.w && item.w <= prevW + 8) {
          fullState = { path: item.path, loading: false, loaded: true, failed: false, progress: 1 };
          updateOrigButton(item);
          updateMeta(item);
        }
      }
    }
    updateOrigButton(item);
    updateOneButton();

    // 背景虚化
    $('#viewerBg').style.backgroundImage = item.kind === 'image'
      ? 'url("' + thumbUrl(item.path, 480, item.mtime) + '")'
      : 'url("' + thumbUrl(item.path, 480, item.mtime) + '")';

    if (v.sheet) renderSheet(item);
    preloadNeighbors();
  }

  function preloadNeighbors() {
    const v = state.viewer;
    [v.index + 1, v.index - 1].forEach(i => {
      const it = v.items[i];
      if (!it) return;
      const im = new Image();
      im.src = thumbUrl(it.path, 480, it.mtime);
    });
  }

  function updateFavButton(fav) {
    const btn = $('#vFav');
    btn.classList.toggle('is-on', fav);
    btn.querySelector('span').textContent = fav ? '已收藏' : '收藏';
  }

  /* 切换图片：先横向滑出，换图后从另一侧滑入。
     位移放在 .viewer-frame 上，图片自身的缩放 transform 不受影响。 */
  function slideFrame(x, dur) {
    if (!vFrame) return;
    vFrame.style.transition = dur ? 'transform ' + dur + 'ms cubic-bezier(.22,.61,.36,1)' : 'none';
    vFrame.style.transform = x ? 'translate3d(' + x + 'px,0,0)' : 'translate3d(0,0,0)';
  }

  function resetSlide() {
    if (!vFrame) return;
    slideToken++;
    slideBusyUntil = 0;
    vFrame.style.transition = 'none';
    vFrame.style.transform = 'translate3d(0,0,0)';
    vFrame.style.opacity = '1';
  }

  function go(delta) {
    const v = state.viewer;
    const next = v.index + delta;
    if (next < 0 || next >= v.items.length) { slideFrame(0, 200); return; }
    if (!vFrame) {                               // 兜底：没有动画容器时按原逻辑直接换
      v.index = next;
      renderViewer();
      return;
    }

    const now = Date.now();
    if (now < slideBusyUntil) return;            // 动画期间忽略连击
    slideBusyUntil = now + 340;
    const token = ++slideToken;
    const shift = Math.min((window.innerWidth || 390) * 0.32, 190);

    vFrame.style.transition = 'transform .15s cubic-bezier(.4,0,.85,.5), opacity .15s ease';
    vFrame.style.transform = 'translate3d(' + (delta > 0 ? -shift : shift) + 'px,0,0)';
    vFrame.style.opacity = '0';

    setTimeout(() => {
      if (token !== slideToken) return;
      v.index = next;
      renderViewer();
      vFrame.style.transition = 'none';
      vFrame.style.transform = 'translate3d(' + (delta > 0 ? shift : -shift) + 'px,0,0)';
      vFrame.style.opacity = '0';
      void vFrame.offsetWidth;                   // 强制回流，让下面的过渡真正生效
      vFrame.style.transition = 'transform .2s cubic-bezier(.22,.61,.36,1), opacity .2s ease';
      vFrame.style.transform = 'translate3d(0,0,0)';
      vFrame.style.opacity = '1';
      setTimeout(() => { if (token === slideToken) vFrame.style.transition = ''; }, 230);
    }, 150);
  }

  $('#vPrev').addEventListener('click', () => go(-1));
  $('#vNext').addEventListener('click', () => go(1));
  $('#vClose').addEventListener('click', () => closeViewer());
  vStage.addEventListener('click', e => {
    if (Date.now() - swipeEndAt < 350) return;   // 刚滑完手，别把这次松手当成点击
    const item = state.viewer.items[state.viewer.index];
    if (!item) return;
    const el = item.kind === 'video' ? vVideo : vImage;
    const r = el.getBoundingClientRect();
    const onMedia = r.width > 0 && r.height > 0 &&
      e.clientX >= r.left && e.clientX <= r.right &&
      e.clientY >= r.top && e.clientY <= r.bottom;
    if (!onMedia) closeViewer();                 // 点画面之外的空白处直接退出
  });

  /* 键盘 */
  document.addEventListener('keydown', e => {
    if (settingsEl.classList.contains('is-open')) {
      if (e.key === 'Escape') closeSettings();
      return;
    }
    if (modalEl.classList.contains('is-open')) {
      if (e.key === 'Escape') { closeModal(false); e.preventDefault(); }
      return;                       // 确认框在最上层，别让 ESC 穿透去关大图
    }
    if (!state.viewer.open) return;
    if (e.key === 'Escape') { if (state.viewer.sheet) closeSheet(); else closeViewer(); }
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'i' || e.key === 'I') toggleSheet();
    else if (e.key === '1') zoomToNative();
    else if (e.key === 'u' || e.key === 'U') loadOriginal(false);
    else if (e.key === '0') resetZoom(true);
  });

  /* 触摸滑动：跟手位移，松手按方向切换；放大或双指时交给缩放/拖动 */
  let swipe = null;
  let swipeEndAt = 0;

  vStage.addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || zoom.s > 1.01 || pinch) { swipe = null; return; }
    swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY,
              dx: 0, active: false, t: Date.now() };
  }, { passive: true });

  vStage.addEventListener('touchmove', e => {
    if (!swipe || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - swipe.x;
    const dy = t.clientY - swipe.y;
    if (!swipe.active) {
      if (Math.abs(dx) < 10) return;
      if (Math.abs(dy) > Math.abs(dx) * 1.3) { swipe = null; return; }   // 纵向手势，交回页面
      swipe.active = true;
    }
    if (e.cancelable) e.preventDefault();
    swipe.dx = dx;
    const v = state.viewer;
    const atEdge = (dx > 0 && v.index === 0) || (dx < 0 && v.index === v.items.length - 1);
    slideFrame(atEdge ? dx * 0.3 : dx, 0);      // 到头了给阻尼，手感上知道没有下一张
  }, { passive: false });

  vStage.addEventListener('touchend', e => {
    if (!swipe) return;
    const s = swipe;
    swipe = null;
    if (!s.active) return;
    swipeEndAt = Date.now();
    const w = window.innerWidth || 390;
    const speed = Math.abs(s.dx) / Math.max(1, Date.now() - s.t);
    if (Math.abs(s.dx) > w * 0.2 || (speed > 0.4 && Math.abs(s.dx) > 24)) {
      go(s.dx < 0 ? 1 : -1);
    } else {
      slideFrame(0, 220);                        // 没到阈值，弹回原位
    }
  }, { passive: true });

  /* ---------------- 收藏 ---------------- */
  // 乐观更新：点击立刻翻转状态，请求在后台跑。按 path 串行提交，
  // 连续点击也能落到最后一次意图，避免响应乱序导致状态打架。
  const favQueue = new Map();     // path -> { want, running }

  function setItemFav(path, fav) {
    ['photo', 'video'].forEach(k => {
      state.feeds[k].items.forEach(it => { if (it.path === path) it.fav = fav; });
    });
    if (state.folder.data) {
      (state.folder.data.files || []).forEach(it => { if (it.path === path) it.fav = fav; });
    }
    if (search.files && search.files.length) {
      search.files.forEach(it => { if (it.path === path) it.fav = fav; });
    }
    state.viewer.items.forEach(it => { if (it.path === path) it.fav = fav; });
    const cur = state.viewer.items[state.viewer.index];
    if (cur && cur.path === path && state.viewer.open) updateFavButton(fav);
    refreshCardHeart(path, fav);
  }

  async function flushFav(path) {
    const q = favQueue.get(path);
    if (!q || q.running) return;
    q.running = true;
    const want = q.want;
    try {
      await post('/api/favorite', { path, action: want ? 'add' : 'remove' });
      if (q.want !== want) { q.running = false; flushFav(path); return; }
      favQueue.delete(path);
    } catch (e) {
      if (q.want !== want) { q.running = false; flushFav(path); return; }
      favQueue.delete(path);
      setItemFav(path, !want);            // 失败回滚到点击前的状态
      toast('操作失败：' + e.message, true);
    }
  }

  function toggleFavorite() {
    const item = state.viewer.items[state.viewer.index];
    if (!item) return;
    const want = !item.fav;
    setItemFav(item.path, want);          // 先反馈，再同步
    const q = favQueue.get(item.path) || { want, running: false };
    q.want = want;
    favQueue.set(item.path, q);
    flushFav(item.path);
    toast(want ? '已加入「我的收藏」文件夹' : '已取消收藏');
  }
  $('#vFav').addEventListener('click', toggleFavorite);
  // 功能互换后：「超清」= 应用内加载原图（可放大看像素）；「原图」= 新窗口按原始分辨率打开
  $('#vOne').addEventListener('click', zoomToNative);

  // 「原图」按钮：在预览内加载原始文件（原「超清」入口已并入这里）
  $('#vOrig').addEventListener('click', () => loadOriginal(false));

  // 左上角的文件夹路径：点一下跳到文件夹视图（与详情页的跳转一致）
  $('#vPath').addEventListener('click', () => {
    const item = state.viewer.items[state.viewer.index];
    if (!item) return;
    jumpToFolder(dirOf(item.path));
  });

  /* ---------------- 删除 ---------------- */
  async function deleteCurrent() {
    const item = state.viewer.items[state.viewer.index];
    if (!item) return;
    const ok = await confirmBox(
      '移入回收站',
      '<b>' + escapeHtml(item.name) + '</b><br>文件将移入应用回收站，可在「设置 → 删除文件暂存位置」指向的文件夹里找回。',
      '移入回收站', 'move'
    );
    if (!ok) return;
    const btn = $('#vDel');
    btn.classList.add('is-busy');
    try {
      const r = await post('/api/delete', { path: item.path, confirm: true });
      removeItemEverywhere(item.path);
      toast('已移入应用回收站' + (r.note ? '（' + r.note + '）' : ''));

      const v = state.viewer;
      if (!v.items.length) { closeViewer(); }
      else {
        if (v.index >= v.items.length) v.index = v.items.length - 1;
        renderViewer();
      }
      if (state.view === 'folder') loadFolder(state.folder.path, false);
    } catch (e) {
      toast('移动失败：' + e.message, true);
    } finally {
      btn.classList.remove('is-busy');
    }
  }
  $('#vDel').addEventListener('click', deleteCurrent);

  function removeItemEverywhere(path) {
    // 视图数据
    ['photo', 'video'].forEach(k => {
      const f = state.feeds[k];
      const before = f.items.length;
      f.items = f.items.filter(it => it.path !== path);
      if (f.items.length !== before) {
        f.total = Math.max(0, f.total - 1);
        f.offset = Math.max(0, f.offset - 1);
      }
      const grid = grids[k];
      const keep = grid.cards.filter(c => c.item.path !== path);
      if (keep.length !== grid.cards.length) {
        grid.cards.forEach(c => { if (c.item.path === path) c.el.remove(); });
        grid.cards = keep;
        grid.schedule();
      }
    });
    if (state.folder.data) {
      const files = state.folder.data.files || [];
      const before = files.length;
      state.folder.data.files = files.filter(it => it.path !== path);
      if (state.folder.data.files.length !== before) {
        const grid = grids.folder;
        grid.cards.forEach(c => { if (c.item.path === path) c.el.remove(); });
        grid.cards = grid.cards.filter(c => c.item.path !== path);
        grid.schedule();
        $('#filesCount').textContent = state.folder.data.files.length
          ? state.folder.data.files.length + ' 个文件' : '';
      }
    }
    // 搜索结果：列表数据与已渲染的行都要同步，否则点进去是已删除的图
    if (search.files && search.files.length) {
      search.files = search.files.filter(it => it.path !== path);
      if (searchEl.list) {
        Array.from(searchEl.list.querySelectorAll('.search-item')).forEach(r => {
          if (r.dataset.path === path) r.remove();
        });
      }
    }
    // viewer 列表
    state.viewer.items = state.viewer.items.filter(it => it.path !== path);
    updateSubtitle();
  }

  /* ---------------- 详情 ---------------- */
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  let sheetToken = 0;
  async function renderSheet(item) {
    const body = $('#sheetBody');
    const token = ++sheetToken;
    body.innerHTML = '<div class="detail-empty">读取中…</div>';
    let d;
    try {
      d = await api('/api/detail?path=' + encodeURIComponent(item.path));
    } catch (e) {
      body.innerHTML = '<div class="detail-empty">读取详情失败：' + escapeHtml(e.message) + '</div>';
      return;
    }
    if (token !== sheetToken) return;

    const ex = d.exif || {};
    let html = '<div class="detail-group"><div class="detail-group-title">基本</div>';
    html += '<div class="detail-row"><div class="detail-key">文件名</div><div class="detail-val">' + escapeHtml(d.name) + '</div></div>';
    html += '<div class="detail-row"><div class="detail-key">类型</div><div class="detail-val">' +
      (d.kind === 'video' ? '视频' : d.kind === 'image' ? '图片' : '文件') +
      (d.ext ? ' · ' + d.ext.toUpperCase() : '') + '</div></div>';
    html += '<div class="detail-row"><div class="detail-key">尺寸</div><div class="detail-val">' +
      (d.w && d.h ? d.w + ' × ' + d.h : '—') + '</div></div>';
    html += '<div class="detail-row"><div class="detail-key">占用空间</div><div class="detail-val">' + d.sizeText + '</div></div>';
    html += '</div>';

    html += '<div class="detail-group"><div class="detail-group-title">时间</div>';
    if (ex.shot_at) html += '<div class="detail-row"><div class="detail-key">拍摄时间</div><div class="detail-val">' + escapeHtml(ex.shot_at) + '</div></div>';
    html += '<div class="detail-row"><div class="detail-key">修改时间</div><div class="detail-val">' + escapeHtml(d.mtimeText) + '</div></div>';
    html += '</div>';

    const hasExif = ex.camera || ex.lens || ex.aperture || ex.shutter || ex.iso || ex.focal;
    html += '<div class="detail-group"><div class="detail-group-title">拍摄参数</div>';
    if (hasExif) {
      if (ex.camera) html += '<div class="detail-row"><div class="detail-key">相机</div><div class="detail-val">' + escapeHtml(ex.camera) + '</div></div>';
      if (ex.lens) html += '<div class="detail-row"><div class="detail-key">镜头</div><div class="detail-val">' + escapeHtml(ex.lens) + '</div></div>';
      const cells = [];
      if (ex.aperture) cells.push(['光圈', ex.aperture]);
      if (ex.shutter) cells.push(['快门', ex.shutter]);
      if (ex.iso) cells.push(['ISO', ex.iso.replace(/^ISO\s*/i, '')]);
      if (ex.focal) cells.push(['焦距', ex.focal]);
      if (cells.length) {
        html += '<div class="exif-grid">' + cells.map(c =>
          '<div class="exif-cell"><b>' + escapeHtml(c[1]) + '</b><span>' + c[0] + '</span></div>').join('') + '</div>';
      }
    } else {
      html += '<div class="detail-empty">该文件没有可读取的拍摄参数</div>';
    }
    html += '</div>';

    html += '<div class="detail-group"><div class="detail-group-title">位置</div>';
    html += '<button class="path-box" id="pathLink" title="点击跳转到所在文件夹">' +
      '<svg class="path-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.1c.6 0 1.2.24 1.6.7l.9 1.05c.4.46 1 .75 1.6.75h5.8A2.5 2.5 0 0 1 21 10v6.5A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"/></svg>' +
      '<span class="path-text">' + escapeHtml(d.dir) + '</span>' +
      '<span class="path-go">打开 ›</span></button>';
    html += '</div>';

    body.innerHTML = html;
    const link = $('#pathLink', body);
    if (link) link.addEventListener('click', () => jumpToFolder(d.dir));
  }

  function jumpToFolder(dir) {
    try { closeViewer(); } catch (e) {}
    state.folder.stack = [''];
    state.folder.index = 0;
    state.folder.data = null;
    // 立即切到文件夹视图给反馈（skipLoad 阻止 setView 的兜底去加载根目录），
    // 再异步加载目标目录。loadFolder 内部已用 seq 保证「最后一次跳转生效」，
    // 且 st.path 在请求发出前就更新，慢请求/失败期间也不会显示成根目录。
    setView('folder', { skipLoad: true });
    loadFolder(dir, false);
  }

  function toggleSheet() {
    if (state.viewer.sheet) closeSheet();
    else openSheet();
  }
  function openSheet() {
    const item = state.viewer.items[state.viewer.index];
    if (!item) return;
    state.viewer.sheet = true;
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
    viewer.classList.add('sheet-open');
    renderSheet(item);
  }
  function closeSheet(instant) {
    state.viewer.sheet = false;
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
    viewer.classList.remove('sheet-open');
    sheetToken++;
  }
  $('#vInfo').addEventListener('click', toggleSheet);
  $('#sheetClose').addEventListener('click', () => closeSheet());
  // 下滑手势关闭详情
  let sheetY = null;
  sheet.addEventListener('touchstart', e => { sheetY = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchend', e => {
    if (sheetY === null) return;
    const dy = e.changedTouches[0].clientY - sheetY;
    if (dy > 70) closeSheet();
    sheetY = null;
  }, { passive: true });

  /* ---------------- 顶栏按钮 ---------------- */
  /* 换一批：重新随机 + 顺带刷新目录（服务端 20 秒内只重扫一次） */
  $('#btnShuffle').addEventListener('click', () => {
    if (state.view === 'folder') {
      state.folder.data = null;
      loadFolder(state.folder.path, false, true);
      return;
    }
    loadCounts(true);
    loadFeed(state.view, true, true);
  });

  /* ---------------- 启动 ---------------- */
  /** 从超清页回来时（?restore=绝对路径），直接恢复到那张图的大图预览 */
  async function restoreFromQuery() {
    let target = '';
    try { target = new URLSearchParams(location.search).get('restore') || ''; } catch (e) {}
    if (!target) return false;
    try {
      if (history.replaceState) history.replaceState(null, '', location.pathname);
    } catch (e) {}
    const dir = dirOf(target);
    await loadFolder(dir, true);      // 先加载目标目录，再切视图，避免 setView 去加载根目录
    setView('folder');
    const files = (state.folder.data && state.folder.data.files) || [];
    let i = files.findIndex(f => f.path === target);
    if (i < 0) {
      // 路径里有重复分隔符/大小写差异时，退回用文件名匹配
      const name = target.split(/[\\/]/).pop();
      i = files.findIndex(f => f.name === name);
    }
    if (i >= 0) { openViewer('folder', i); return true; }
    return false;
  }

  /* ---------------- 授权与目录 ---------------- */
  // 应用不再开放独立端口，所有请求都经飞牛统一网关进来。这里只负责把
  // 「有没有登录态、有没有授权目录」反映到界面上，鉴权本身在服务端做。
  const auth = { authed: false, admin: false, rootCount: 0, token: false, checked: false };

  async function loadAuthState() {
    try {
      const r = await fetch(BASE + '/api/auth/status', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      auth.authed = !!j.authed;
      auth.admin = !!j.isAdmin;
      auth.rootCount = j.rootCount || 0;
      auth.token = !!j.apiToken;
    } catch (e) {
      auth.authed = false;
    }
    auth.checked = true;
    syncAuthUI();
    return auth;
  }

  function syncAuthUI() {
    const btn = $('#authPick');
    const title = $('#emptyTitle');
    const hint = $('#emptyHint');
    if (!btn) return;
    const noRoot = auth.rootCount === 0;
    btn.hidden = !(noRoot && auth.authed && auth.admin);
    if (!noRoot) return;
    if (!auth.authed) {
      if (title) title.textContent = '需要通过飞牛访问';
      if (hint) hint.textContent = '请从飞牛桌面的「瀑布相册」图标进入。直接打开链接不会被网关放行。';
    } else if (auth.admin) {
      if (title) title.textContent = '还没有授权相册文件夹';
      if (hint) hint.textContent = '点下面的按钮，在「我的文件」里选相册文件夹。如果里面看不到照片所在的位置（例如别的账号的目录），去底部「设置」里手动填写绝对路径，比如 /vol2/1000/片。';
    } else {
      if (title) title.textContent = '还没有授权相册文件夹';
      if (hint) hint.textContent = '相册目录需要由文件的主人授权：请用存放照片的账号打开本应用并选择文件夹。';
    }
  }

  // 调用飞牛的文件选择器：mode='root' 选相册授权目录，mode='trash' 选删除文件暂存文件夹
  async function pickFolder(mode) {
    const btn = mode === 'trash' ? $('#trashPick') : $('#authPick');
    const label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '正在打开…'; }
    try {
      const mod = await import(BASE + '/assets/trim-app.js');
      const TrimApp = mod.TrimApp || mod.default;
      const sdk = new TrimApp({ debug: false });
      const sidebarGroup = ['myFiles', 'otherShare', 'favorites'];
      const opts = {
        appName: 'fnphotowall',
        directory: true,
        sidebarGroup: sidebarGroup,
        redirectUri: BASE + '/callback.html',
        state: (mode === 'trash' ? 'trash-' : 'pick-') + Date.now(),
      };

      // 授权页要开在独立窗口或顶层。开在微应用的 iframe 里会被宿主的
      // frame 策略拦掉，表现就是点了没反应、或者停在一个空白页。
      const openAuth = (url) => {
        // 优先新窗口：授权完 callback 能 postMessage 回来，飞牛桌面也不会被顶掉
        let w = null;
        try { w = window.open(url, 'fnphotowall-auth', 'width=1000,height=760'); } catch (e) { w = null; }
        if (w) return true;
        try {
          const top = window.top || window;
          top.location.assign(url);
          return true;
        } catch (e) {
          return false;
        }
      };

      // 首选 SDK 拼 URL（参数名以它为准），失败再手拼兜底
      let url = '';
      try {
        url = await Promise.race([
          sdk.buildAppAuthUrl('pickUserFile', opts),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000)),
        ]);
      } catch (e) {
        url = '';
      }
      if (!url) {
        // 系统路由是连字符形式：/app-auth/pick-user-file
        const u = new URL('/app-auth/pick-user-file', location.origin);
        u.searchParams.set('appName', opts.appName);
        u.searchParams.set('directory', 'true');
        u.searchParams.set('redirectUri', opts.redirectUri);
        u.searchParams.set('state', opts.state);
        u.searchParams.set('sidebarGroup', sidebarGroup.join(','));
        url = u.toString();
      }
      if (!openAuth(url)) throw new Error('浏览器拦截了新窗口，请允许弹窗后重试');
    } catch (e) {
      toast('无法打开选择器：' + e.message, true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = label || (mode === 'trash' ? '选择文件夹…' : '选择相册文件夹');
        syncAuthUI();
      }
    }
  }
  function pickSharedFolder() { return pickFolder('root'); }

  function boot() {
    document.body.dataset.view = 'photo';
    applyTheme(getTheme());
    // 列数要在首屏渲染前定好，否则第一批卡片会按桌面自适应列数排一次再重排
    applyCols(getCols(), { relayout: false });
    setView('photo');
    loadAuthState();
    const pickBtn = $('#authPick');
    if (pickBtn) pickBtn.addEventListener('click', pickSharedFolder);
    setupPinchCols();
    // 本地没记录时，用服务端保存的档位（换设备/重装后仍然记得）
    api('/api/settings').then(d => {
      const saved = Number((d.settings && d.settings.columns) || 0);
      if (!saved) return;
      serverCols = clampCols(saved);
      if (!colsFromLocal) applyCols(serverCols);
    }).catch(() => {});
    loadCounts();
    loadFeed('photo', true);
    setupInfinite('photo');
    setupInfinite('video');
    // 文件夹结构在空闲时预取，切过去几乎零等待
    const idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1200); };
    idle(() => { api('/api/folder?path=').catch(() => {}); });

    // 从超清页返回时恢复现场
    restoreFromQuery();

    // 授权页在新窗口里完成后会 postMessage 回来，这里直接刷新，不用手动重进
    window.addEventListener('message', e => {
      if (e.origin !== location.origin) return;
      if (!e.data || e.data.type !== 'fnphotowall:auth-result') return;
      if (e.data.mode === 'trash') {
        // 选暂存文件夹：只刷新设置面板里的路径，不动相册列表
        refreshSettings();
        return;
      }
      loadAuthState();
      loadCounts();
      loadFeed('photo', true);
      loadFeed('video', true);
    });

    // 从后台切回、窗口尺寸变化、页面从缓存恢复时，都重排一次
    window.addEventListener('load', relayoutAll);
    window.addEventListener('pageshow', () => { applyTheme(getTheme()); relayoutAll(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) relayoutAll(); });
    let rt = 0;
    window.addEventListener('resize', () => {
    syncViewerDockPad();
      clearTimeout(rt);
      rt = setTimeout(relayoutAll, 120);
    }, { passive: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
