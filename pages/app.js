(() => {
  'use strict';

  // 검색 범위 이름 -> data/ 소스 키 (scripts/build_pages.py 의 LIGHT/HEAVY 와 일치)
  const SCOPES = [
    ['코어테마', 'core'],
    ['전체테마', 'all'],
    ['기사', 'article'],
    ['대장이력', 'leader'],
    ['키워드요약', 'keyword'],
    ['기사본문', 'body'],
    ['K스윙 정리', 'kswing'],
  ];
  const SRC_OF = Object.fromEntries(SCOPES);
  const TABS = [
    ['📰 기사', 'article'],
    ['🎯 코어테마', 'core'],
    ['🥇 대장이력', 'leader'],
    ['💡 키워드요약', 'keyword'],
    ['🌐 전체테마', 'all'],
    ['📝 기사본문', 'body'],
    ['📊 K스윙', 'kswing'],
  ];
  const LIGHT = new Set(['core', 'all', 'leader']);
  const CHO = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
  const CHO_SET = new Set([...CHO, ' ']);

  const state = {
    menu: 'filter',
    scope: new Set(['코어테마']),
    mode: 'contains',
    input: '',
    keyword: null,
    selectedStock: '',
    tab: 0,
  };
  let light = null;
  let themes = [];
  let indexOf = new Map();
  const colCache = {};
  let resultSeq = 0;
  let tabSeq = 0;
  let debounce = null;

  const $ = (id) => document.getElementById(id);

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} (${res.status})`);
    return res.json();
  }

  function getCol(src) {
    if (LIGHT.has(src)) return Promise.resolve(light[src]);
    if (!colCache[src]) {
      colCache[src] = fetchJson(`data/${src}.json`).catch((e) => {
        delete colCache[src];
        throw e;
      });
    }
    return colCache[src];
  }

  function chosung(text) {
    let out = '';
    for (const ch of String(text)) {
      const c = ch.charCodeAt(0);
      if (c >= 0xac00 && c <= 0xd7a3) out += CHO[Math.floor((c - 0xac00) / 588)];
      else out += ch.toLowerCase();
    }
    return out;
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function exactMatch(cell, keyword) {
    if (!cell) return false;
    const kw = keyword.toLowerCase();
    for (const item of cell.split(/[,.\s]+/)) {
      if (item.replace(/[0-9\-_]/g, '').trim().toLowerCase() === kw) return true;
    }
    return false;
  }

  // "SMR10-8" -> [10, 8]. 대소문자 무시, '-' 뒤 숫자가 없으면 0.
  function sortKey(core, keyword) {
    const m = core.replace(/ /g, '').match(new RegExp(escapeRegExp(keyword) + '(\\d+)(?:-(\\d+))?', 'i'));
    return m ? [parseInt(m[1], 10), parseInt(m[2] || '0', 10)] : [0, 0];
  }

  function setStatus(msg) {
    $('status').textContent = msg;
  }

  function fillSelect(select, values) {
    const frag = document.createDocumentFragment();
    for (const v of values) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      frag.appendChild(opt);
    }
    select.replaceChildren(frag);
  }

  // ---- 이전 시트로 옮겨진 옛 기록 ----
  function hasOld(src, i) {
    return Boolean(light.old && light.old[src] && light.old[src].includes(i));
  }

  // { 종목 순번: 옛 기록 }. 옛 기록이 없는 항목은 내려받지 않는다
  function getOld(src) {
    if (!light.old || !light.old[src] || light.old[src].length === 0) return Promise.resolve({});
    const key = `${src}_old`;
    if (!colCache[key]) {
      colCache[key] = fetchJson(`data/${key}.json`).catch((e) => {
        delete colCache[key];
        throw e;
      });
    }
    return colCache[key];
  }

  // ---- 메뉴 ----
  function showMenu(menu) {
    state.menu = menu;
    $('view-filter').hidden = menu !== 'filter';
    $('view-detail').hidden = menu !== 'detail';
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.menu === menu));
    if (menu === 'detail') renderDetail();
    window.scrollTo(0, 0);
  }

  // ---- 테마 필터 ----
  function updateThemes() {
    const q = state.input;
    if (!q || state.scope.size === 0) {
      $('kw-wrap').hidden = true;
      $('results').hidden = true;
      setStatus('');
      return;
    }
    const isCho = [...q].every((ch) => CHO_SET.has(ch));
    const ql = q.toLowerCase();
    const filtered = themes.filter((t) => (isCho ? chosung(t).includes(q) : t.toLowerCase().includes(ql)));
    if (!filtered.includes(q)) filtered.unshift(q);

    fillSelect($('kw'), filtered);
    state.keyword = filtered.includes(state.keyword) ? state.keyword : filtered[0];
    $('kw').value = state.keyword;
    $('kw-wrap').hidden = false;
    updateResults();
  }

  async function updateResults() {
    const seq = ++resultSeq;
    const kw = state.keyword;
    if (!kw || state.scope.size === 0) {
      $('results').hidden = true;
      return;
    }
    setStatus('검색 중…');
    let cols;
    try {
      cols = await Promise.all(
        [...state.scope].map((name) => Promise.all([getCol(SRC_OF[name]), getOld(SRC_OF[name])]))
      );
    } catch (e) {
      if (seq === resultSeq) setStatus(`데이터를 불러오지 못했습니다: ${e.message}`);
      return;
    }
    if (seq !== resultSeq) return;

    const exact = state.mode === 'exact';
    const kwl = kw.toLowerCase();
    const hits = [];
    for (let i = 0; i < light.names.length; i++) {
      for (const [col, old] of cols) {
        const cell = old[i] ? `${col[i]}\n${old[i]}` : col[i];   // 검색은 옛 기록까지
        if (exact ? exactMatch(cell, kw) : cell.toLowerCase().includes(kwl)) {
          hits.push(i);
          break;
        }
      }
    }
    const keyed = hits.map((i) => [i, sortKey(light.core[i], kw)]);
    keyed.sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]);
    renderResults(keyed.map((k) => k[0]));
    setStatus('');
  }

  function renderResults(idxs) {
    $('results').hidden = false;
    $('empty').hidden = idxs.length > 0;
    $('tbl').hidden = idxs.length === 0;

    const target = $('target');
    fillSelect(target, ['선택 안함', ...idxs.map((i) => light.names[i])]);
    target.value = '선택 안함';

    const frag = document.createDocumentFragment();
    for (const i of idxs) {
      const tr = document.createElement('tr');
      for (const text of [light.names[i], light.core[i], light.all[i], light.leader[i]]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.appendChild(td);
      }
      frag.appendChild(tr);
    }
    $('tbl').tBodies[0].replaceChildren(frag);
  }

  // ---- 종목 상세 ----
  const MAX_COMBO_ITEMS = 100;
  const combo = { items: [], active: -1 };

  function matchStocks(query) {
    const q = query.trim();
    if (!q) return light.names;
    const ql = q.toLowerCase();
    if ([...q].every((ch) => CHO_SET.has(ch))) return light.names.filter((n) => chosung(n).includes(q));
    const hits = light.names.filter((n) => n.toLowerCase().includes(ql));
    return hits.sort((a, b) => Number(!a.toLowerCase().startsWith(ql)) - Number(!b.toLowerCase().startsWith(ql)));
  }

  function setComboActive(i) {
    const lis = $('stock-list').querySelectorAll('li[data-i]');
    if (!lis.length) return;
    combo.active = (i + lis.length) % lis.length;
    lis.forEach((li, k) => li.classList.toggle('active', k === combo.active));
    lis[combo.active].scrollIntoView({ block: 'nearest' });
  }

  function openCombo(query) {
    const hits = matchStocks(query);
    combo.items = hits.slice(0, MAX_COMBO_ITEMS);
    combo.active = combo.items.length ? 0 : -1;
    const frag = document.createDocumentFragment();
    combo.items.forEach((name, i) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.dataset.i = i;
      li.textContent = name;
      li.classList.toggle('active', i === 0);
      frag.appendChild(li);
    });
    const note = hits.length === 0 ? '일치하는 종목이 없습니다' : hits.length > MAX_COMBO_ITEMS ? `외 ${hits.length - MAX_COMBO_ITEMS}개 — 더 입력해서 좁혀보세요` : '';
    if (note) {
      const li = document.createElement('li');
      li.className = 'more';
      li.textContent = note;
      frag.appendChild(li);
    }
    $('stock-list').replaceChildren(frag);
    $('stock-list').hidden = false;
    $('stock-input').setAttribute('aria-expanded', 'true');
  }

  function closeCombo() {
    $('stock-list').hidden = true;
    $('stock-input').setAttribute('aria-expanded', 'false');
  }

  function chooseStock(name) {
    state.selectedStock = name;
    closeCombo();
    renderDetail();
  }

  function bindCombo() {
    const input = $('stock-input');
    input.addEventListener('focus', () => {
      input.select();
      openCombo('');
    });
    input.addEventListener('click', () => {
      if ($('stock-list').hidden) openCombo('');
    });
    input.addEventListener('input', () => openCombo(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if ($('stock-list').hidden) openCombo(input.value === state.selectedStock ? '' : input.value);
        else setComboActive(combo.active + (e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!$('stock-list').hidden && combo.active >= 0) chooseStock(combo.items[combo.active]);
      } else if (e.key === 'Escape') {
        closeCombo();
        input.value = state.selectedStock;
      }
    });
    input.addEventListener('blur', () => {
      closeCombo();
      input.value = state.selectedStock;
    });
    $('stock-list').addEventListener('mousedown', (e) => {
      e.preventDefault();
      const li = e.target.closest('li[data-i]');
      if (li) chooseStock(combo.items[Number(li.dataset.i)]);
    });
  }

  function renderDetail() {
    if (!indexOf.has(state.selectedStock)) state.selectedStock = light.names[0];
    $('stock-input').value = state.selectedStock;
    $('report-title').textContent = `🔍 ${state.selectedStock} 분석 리포트`;
    renderThemeChips(light.core[indexOf.get(state.selectedStock)] || '');
    renderTabs();
    renderTabContent();
  }

  function renderTabs() {
    const wrap = $('tabs');
    if (wrap.childElementCount === 0) {
      TABS.forEach(([label], i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tab';
        b.textContent = label;
        b.addEventListener('click', () => {
          state.tab = i;
          renderTabs();
          renderTabContent();
        });
        wrap.appendChild(b);
      });
    }
    [...wrap.children].forEach((b, i) => b.classList.toggle('active', i === state.tab));
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // 코어테마 '1. 반도체90-8' 줄들을 '반도체 90-8' 표시로. 형식이 다른 줄은 그대로 보여준다
  function renderThemeChips(core) {
    const chips = core
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^\d+\.\s*(.+?)(\d+(?:-\d+)?)\s*(\D.*)?$/);
        const chip = el('span', 'theme-chip');
        if (!m) chip.textContent = line;
        else chip.append(el('span', '', m[1].trim()), el('b', '', m[2]), el('span', 'note', m[3] || ''));
        return chip;
      });
    $('theme-chips').replaceChildren(...chips);
  }

  // 기사: 'YYMMDD 시황 - 제목1 - 제목2' 줄을 날짜별로 묶는다. 글자는 버리지 않는다
  function parseDays(text) {
    const days = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const m = line.match(/^(\d{2})(\d{2})(\d{2})(?:\s+(.*))?$/);
      if (!m) {   // 날짜 없는 줄은 바로 위 날짜에 붙인다
        if (!days.length) days.push({ date: '', market: '', titles: [] });
        days[days.length - 1].titles.push(line);
        continue;
      }
      const parts = (m[4] || '').split(' - ');
      let market = '';
      const first = parts[0];
      const looksLikeMarket = first && first.length <= 20 && !/["'‘’“”…\[\]]/.test(first);
      if (looksLikeMarket && (parts.length > 1 || !/\s/.test(first))) market = parts.shift();
      const titles = [];
      for (const part of parts) {
        if (!part) continue;
        if (titles.length && part.length <= 6) titles[titles.length - 1] += ` - ${part}`;   // '- 하락', '- -2.35%'
        else titles.push(part);
      }
      days.push({ date: `20${m[1]}.${m[2]}.${m[3]}`, market, titles });
    }
    return days;
  }

  function renderText(box, src, text) {
    if (src !== 'article') {
      box.append(el('div', 'plain', text));
      return;
    }
    for (const day of parseDays(text)) {
      const section = el('section', 'day');
      if (day.date || day.market) {
        const head = el('div', 'day-head');
        head.append(el('strong', '', day.date));
        if (day.market) head.append(el('span', 'market', day.market));
        section.append(head);
      }
      if (day.titles.length) {
        const list = el('ul');
        list.append(...day.titles.map((title) => el('li', '', title)));
        section.append(list);
      }
      box.append(section);
    }
  }

  async function renderTabContent() {
    const seq = ++tabSeq;
    const box = $('tab-content');
    box.textContent = '불러오는 중…';
    const src = TABS[state.tab][1];
    const i = indexOf.get(state.selectedStock);
    try {
      const col = await getCol(src);
      if (seq !== tabSeq) return;
      const text = (col[i] || '').trim();
      box.textContent = '';
      if (text) renderText(box, src, text);
      if (hasOld(src, i)) box.append(oldButton(box, src, i, seq));   // 옛 기록은 접어 둔다
      else if (!text) box.textContent = '정보 없음';
    } catch (e) {
      if (seq === tabSeq) box.textContent = `데이터를 불러오지 못했습니다: ${e.message}`;
    }
  }

  function oldButton(box, src, i, seq) {
    const button = el('button', 'more-old', '이전 기록 더 보기');
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '불러오는 중…';
      try {
        const old = await getOld(src);
        if (seq !== tabSeq) return;
        button.remove();
        box.append(el('div', 'old-sep', '이전 기록'));
        renderText(box, src, old[i] || '');
      } catch (e) {
        button.disabled = false;
        button.textContent = `다시 시도 (${e.message})`;
      }
    });
    return button;
  }

  // ---- 초기화 ----
  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => showMenu(b.dataset.menu)));

    const chips = $('scope-chips');
    for (const [name] of SCOPES) {
      const label = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.scope.has(name);
      cb.addEventListener('change', () => {
        if (cb.checked) state.scope.add(name);
        else state.scope.delete(name);
        updateThemes();
      });
      label.append(cb, name);
      chips.appendChild(label);
    }

    document.querySelectorAll('input[name="mode"]').forEach((r) =>
      r.addEventListener('change', () => {
        state.mode = r.value;
        updateResults();
      })
    );

    $('q').addEventListener('input', (e) => {
      state.input = e.target.value;
      clearTimeout(debounce);
      debounce = setTimeout(updateThemes, 200);
    });
    $('kw').addEventListener('change', (e) => {
      state.keyword = e.target.value;
      updateResults();
    });
    $('target').addEventListener('change', (e) => {
      if (e.target.value !== '선택 안함') state.selectedStock = e.target.value;
    });
    $('go-detail').addEventListener('click', () => {
      if (state.selectedStock) showMenu('detail');
    });
    $('back').addEventListener('click', () => showMenu('filter'));
    bindCombo();
  }

  async function init() {
    try {
      [light, themes] = await Promise.all([fetchJson('data/light.json'), fetchJson('data/themes.json')]);
    } catch (e) {
      const box = $('fatal');
      box.hidden = false;
      box.textContent = `데이터를 불러오지 못했습니다: ${e.message}`;
      return;
    }
    light.names.forEach((n, i) => indexOf.set(n, i));
    $('built').textContent = `데이터 갱신: ${light.built}`;
    bindEvents();
  }

  init();
})();
