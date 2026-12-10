// 神奇公司｜健身 App（PWA）。資料在 CEO 的「健身清單」Google 試算表，經 Apps Script 讀寫。
// 通行碼只存在這支手機的 localStorage，只用 POST 內文傳送（不放網址）。
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = { cfg: 'fit.cfg', data: 'fit.data', queue: 'fit.queue' };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

let cfg = load(LS.cfg, { url: '', token: '', weekGoal: 3, streakGoal: 8, demo: false });

// 佇列與快取依「資料來源」分開（審查 P1）：範例模式不會吃掉真的待上傳紀錄；換試算表網址時，原本沒上傳的留在原來的帳本。
const srcId = u => { let h = 7; for (const c of String(u || '')) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };
const QK = () => LS.queue + '.' + (cfg.demo ? 'demo' : srcId(cfg.url));
const DK = () => LS.data + '.' + (cfg.demo ? 'demo' : srcId(cfg.url));
(function migrate() {  // 舊版只有一份佇列／快取：歸給目前設定的試算表
  if (cfg.demo || !cfg.url) return;
  for (const [old, k] of [[LS.queue, QK()], [LS.data, DK()]]) {
    const v = localStorage.getItem(old);
    if (v === null) continue;
    if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    localStorage.removeItem(old);
  }
})();
let flushing = false;

let data = load(DK(), { exercises: [], records: [], at: 0 });
let stack = [];

// ---------- 日期工具 ----------
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const normDate = v => {
  const m = String(v || '').match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : '';
};
const weekStart = s => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
const shortDate = s => { const [, m, d] = s.split('-'); return `${+m}/${+d}`; };

// ---------- 資料整理 ----------
function recs() {
  const q = load(QK(), []).map(r => ({ ...r, pending: true }));
  return data.records.map(r => ({
    date: normDate(r['日期']), name: String(r['動作名稱'] || '').trim(),
    weight: parseFloat(r['重量(kg)']) || 0, sets: parseFloat(r['組數']) || 0, reps: parseFloat(r['次數']) || 0, note: String(r['備註'] || ''),
  })).concat(q).filter(r => r.date && r.name).sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
}
const vol = r => r.weight * r.sets * r.reps;

function summary() {
  const all = recs(), t = today(), ws = weekStart(t);
  const days = new Set(all.map(r => r.date));
  const weekDays = [...days].filter(d => d >= ws && d <= t).length;
  const todayVol = all.filter(r => r.date === t).reduce((s, r) => s + vol(r), 0);
  // 量的目標：過去各次訓練日的平均總量（至少 1000）
  const byDay = {};
  all.forEach(r => { if (r.date !== t) byDay[r.date] = (byDay[r.date] || 0) + vol(r); });
  const past = Object.values(byDay);
  const volGoal = Math.max(1000, Math.round(past.reduce((a, b) => a + b, 0) / (past.length || 1)));
  // 連續週數：每週練滿目標次數算一週；本週還沒結束，沒滿也不打斷
  const perWeek = {};
  days.forEach(d => { const w = weekStart(d); perWeek[w] = (perWeek[w] || 0) + 1; });
  let streak = 0; const cur = new Date(ws + 'T00:00:00');
  if ((perWeek[ws] || 0) >= cfg.weekGoal) streak++;
  for (;;) { cur.setDate(cur.getDate() - 7); if ((perWeek[ymd(cur)] || 0) >= cfg.weekGoal) streak++; else break; }
  return { all, weekDays, todayVol, volGoal, streak, lastDay: [...days].sort().pop() };
}

// ---------- 圓環 ----------
function ringsSVG(vals) {
  const R = [62, 46, 30], W = 14, C = ['var(--red)', 'var(--green)', 'var(--cyan)'];
  return `<svg class="rings" viewBox="0 0 150 150">${R.map((r, i) => {
    const len = 2 * Math.PI * r, p = Math.min(vals[i], 1);
    return `<circle class="bgc" cx="75" cy="75" r="${r}" stroke="${C[i]}" stroke-width="${W}"/>
      <circle class="fg" cx="75" cy="75" r="${r}" stroke="${C[i]}" stroke-width="${W}" stroke-dasharray="${len}" stroke-dashoffset="${len}" data-to="${len * (1 - p)}"/>`;
  }).join('')}</svg>`;
}
function animateRings() {
  requestAnimationFrame(() => requestAnimationFrame(() =>
    document.querySelectorAll('.rings .fg').forEach(c => { c.style.strokeDashoffset = c.dataset.to; })));
}

// ---------- 畫面 ----------
function setHeader(title, back) {
  $('#title').textContent = title;
  $('#back').classList.toggle('hidden', !back);
}
function go(fn, ...args) { stack.push([fn, args]); fn(...args); window.scrollTo(0, 0); }
function back() { stack.pop(); const [fn, args] = stack[stack.length - 1] || [home, []]; fn(...args); }

function home() {
  setHeader('健身', false);
  $('#fab').classList.remove('hidden');
  $('#fab').onclick = () => go(addForm, '');
  if (!cfg.demo && (!cfg.url || !cfg.token)) {
    $('#view').innerHTML = `<div class="card"><p>第一次使用：請到右上角「設定」貼上試算表網址和通行碼。</p>
      <button class="btn sec2" id="demoBtn">先用範例資料看看</button></div>`;
    $('#demoBtn').onclick = () => { cfg.demo = true; save(LS.cfg, cfg); refresh(); };
    return;
  }
  const s = summary();
  const q = load(QK(), []).length;
  const exNames = [...new Set(data.exercises.map(e => String(e['動作名稱'] || '').trim()).filter(Boolean))];
  const lastOf = n => s.all.find(r => r.name === n);
  exNames.sort((a, b) => ((lastOf(b) || {}).date || '').localeCompare((lastOf(a) || {}).date || ''));
  $('#view').innerHTML = `
    <div class="card rings-card">${ringsSVG([s.weekDays / cfg.weekGoal, s.todayVol / s.volGoal, s.streak / cfg.streakGoal])}
      <div class="legend">
        <div class="c-red"><b>本週訓練</b><span>${s.weekDays}/${cfg.weekGoal}</span><small> 天</small></div>
        <div class="c-green"><b>今日訓練量</b><span>${s.todayVol.toLocaleString()}/${s.volGoal.toLocaleString()}</span><small> kg</small></div>
        <div class="c-cyan"><b>連續達標</b><span>${s.streak}/${cfg.streakGoal}</span><small> 週</small></div>
      </div></div>
    ${cfg.demo ? '<div class="note">目前是範例資料。到「設定」接上你的試算表就會換成真的紀錄。</div>' : ''}
    ${q ? `<div class="note">有 ${q} 筆還沒上傳（沒網路時先存在手機），連上網路會自動補傳。</div>` : ''}
    <div class="sec">今天</div>${dayList(s.all.filter(r => r.date === today()), '今天還沒有紀錄，按右下角＋開始。')}
    <div class="sec">動作</div>
    <div class="list">${exNames.map(n => {
      const l = lastOf(n);
      return `<div class="row" data-ex="${esc(n)}"><div class="thumb">${thumb(n)}</div><div class="main"><div class="name">${esc(n)}</div>
        <div class="meta">${l ? `上次 ${shortDate(l.date)}・${l.weight}kg × ${l.sets} 組 × ${l.reps} 下` : '還沒有紀錄'}</div></div><div class="chev">›</div></div>`;
    }).join('') || '<div class="empty">試算表的「動作與機台庫」還沒有動作</div>'}</div>
    <div class="sec">最近訓練</div>${history(s.all)}
    <p class="empty">${data.at ? '資料更新於 ' + new Date(data.at).toLocaleString() : ''}</p>`;
  document.querySelectorAll('[data-ex]').forEach(el => el.onclick = () => go(exercise, el.dataset.ex));
  animateRings();
}

function thumb(name) {
  const e = data.exercises.find(x => String(x['動作名稱']).trim() === name) || {};
  const u = String(e['圖片網址'] || '');
  return /^https:\/\//.test(u) ? `<img class="thumb" src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '🏋️';
}

function dayList(rows, empty) {
  if (!rows.length) return `<div class="list"><div class="empty">${esc(empty)}</div></div>`;
  return `<div class="list">${rows.map(r => `<div class="row"><div class="main"><div class="name">${esc(r.name)}${r.pending ? '<span class="tag pending">待上傳</span>' : ''}</div>
    <div class="meta">${r.weight}kg × ${r.sets} 組 × ${r.reps} 下${r.note ? '・' + esc(r.note) : ''}</div></div></div>`).join('')}</div>`;
}

function history(all) {
  const days = [...new Set(all.map(r => r.date))].filter(d => d !== today()).slice(0, 6);
  if (!days.length) return '<div class="list"><div class="empty">還沒有過去的紀錄</div></div>';
  return `<div class="list">${days.map(d => {
    const rs = all.filter(r => r.date === d);
    return `<div class="row"><div class="main"><div class="name">${shortDate(d)}</div>
      <div class="meta">${rs.length} 個動作・總量 ${rs.reduce((s, r) => s + vol(r), 0).toLocaleString()} kg・${esc(rs.map(r => r.name).join('、'))}</div></div></div>`;
  }).join('')}</div>`;
}

function exercise(name) {
  setHeader(name, true);
  $('#fab').classList.remove('hidden');
  const rs = recs().filter(r => r.name === name);
  const last = rs[0];
  const best = rs.reduce((m, r) => Math.max(m, r.weight), 0);
  const lastNote = rs.find(r => r.note);
  const e = data.exercises.find(x => String(x['動作名稱']).trim() === name) || {};
  const video = String(e['教學影片'] || '');
  $('#view').innerHTML = `
    <div class="card">${last ? `<b style="color:var(--sub);font-size:14px">上次（${shortDate(last.date)}）</b>
      <div><span class="big">${last.weight}</span><span class="unit">kg</span> <span class="unit">× ${last.sets} 組 × ${last.reps} 下</span></div>` : '還沒有紀錄'}
      ${lastNote ? `<div class="note">📝 ${shortDate(lastNote.date)}：${esc(lastNote.note)}</div>` : ''}</div>
    <div class="stats"><div class="stat"><b>最重</b><span>${best}</span>kg</div><div class="stat"><b>次數</b><span>${rs.length}</span>次</div>
      <div class="stat"><b>肌群</b><span style="font-size:15px">${esc(e['肌群'] || '—')}</span></div></div>
    <div class="sec">重量趨勢</div><div class="card">${chart(rs.slice().reverse())}</div>
    ${/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(video) ? `<a class="btn sec2" style="display:block;text-align:center;text-decoration:none" href="${esc(video)}" target="_blank" rel="noopener">▶ 教學影片</a>` : ''}
    <div class="sec">全部紀錄</div>${dayList(rs.map(r => ({ ...r, name: shortDate(r.date) })), '還沒有紀錄')}`;
  $('#fab').onclick = () => go(addForm, name);
}

function chart(rs) {
  if (rs.length < 2) return '<div class="empty">至少兩筆紀錄才畫得出趨勢</div>';
  const W = 320, H = 150, P = 24, ws = rs.map(r => r.weight);
  const lo = Math.min(...ws), hi = Math.max(...ws), span = hi - lo || 1;
  const pt = (r, i) => [P + i * (W - 2 * P) / (rs.length - 1), H - P - (r.weight - lo) / span * (H - 2 * P)];
  const pts = rs.map(pt);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}"><defs><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#a6ff00"/><stop offset="1" stop-color="#a6ff00" stop-opacity="0"/></linearGradient></defs>
    <path class="a" d="${d} L${pts[pts.length - 1][0]} ${H - P} L${P} ${H - P} Z"/><path class="l" d="${d}"/>
    <text x="${P}" y="${H - 6}">${shortDate(rs[0].date)}</text><text x="${W - P}" y="${H - 6}" text-anchor="end">${shortDate(rs[rs.length - 1].date)}</text>
    <text x="4" y="${P}">${hi}kg</text><text x="4" y="${H - P}">${lo}kg</text></svg>`;
}

function addForm(name) {
  setHeader('新增紀錄', true);
  $('#fab').classList.add('hidden');
  const names = [...new Set(data.exercises.map(e => String(e['動作名稱'] || '').trim()).filter(Boolean))];
  const last = name && recs().find(r => r.name === name);
  $('#view').innerHTML = `<form id="f">
    <label>動作</label><select name="name" required>${names.map(n => `<option${n === name ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
    <label>日期</label><input type="date" name="date" value="${today()}" required>
    <div class="grid3"><div><label>重量 kg</label><input name="weight" type="number" inputmode="decimal" step="0.5" min="0" max="1000" value="${last ? last.weight : ''}" required></div>
      <div><label>組數</label><input name="sets" type="number" inputmode="numeric" min="0" max="50" value="${last ? last.sets : 3}" required></div>
      <div><label>次數</label><input name="reps" type="number" inputmode="numeric" min="0" max="500" value="${last ? last.reps : 12}" required></div></div>
    <label>備註</label><textarea name="note" rows="2" maxlength="300" placeholder="例如：下次可以加重"></textarea>
    <button class="btn">儲存</button></form>`;
  const sel = $('#f [name=name]');
  sel.onchange = () => { const l = recs().find(r => r.name === sel.value); if (l) { $('#f [name=weight]').value = l.weight; $('#f [name=sets]').value = l.sets; $('#f [name=reps]').value = l.reps; } };
  $('#f').onsubmit = async ev => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    const rec = { name: f.name, date: f.date, weight: +f.weight, sets: +f.sets, reps: +f.reps, note: f.note.trim(), qid: Date.now() + Math.random() };
    const q = load(QK(), []); q.push(rec); save(QK(), q);
    toast('已儲存');
    stack = []; go(home);
    await flush();
  };
}

function settings() {
  setHeader('設定', true);
  $('#fab').classList.add('hidden');
  $('#view').innerHTML = `<form id="s">
    <label>試算表網址（Apps Script 部署網址）</label><input name="url" value="${esc(cfg.url)}" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off">
    <label>通行碼</label><input name="token" type="password" value="${esc(cfg.token)}" autocomplete="off">
    <div class="grid3"><div><label>每週目標（天）</label><input name="weekGoal" type="number" min="1" max="7" value="${cfg.weekGoal}"></div>
      <div><label>連續目標（週）</label><input name="streakGoal" type="number" min="1" max="52" value="${cfg.streakGoal}"></div></div>
    <button class="btn">儲存並重新整理</button>
    <button type="button" class="btn sec2" id="demoOff">${cfg.demo ? '關閉範例資料' : '用範例資料看看'}</button></form>
    <p class="empty">通行碼只存在這支手機。圓環：紅＝本週練了幾天、綠＝今天的訓練量（重量×組×次，目標是你過去每次的平均）、藍＝連續幾週達到每週目標。</p>`;
  $('#s').onsubmit = ev => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.target));
    const url = f.url.trim();
    if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) return toast('網址格式不對，要是 script.google.com/macros/s/…/exec');
    const oldQ = load(QK(), []).length;
    cfg = { ...cfg, url, token: f.token.trim(), weekGoal: +f.weekGoal || 3, streakGoal: +f.streakGoal || 8 };
    if (url && cfg.token) cfg.demo = false;
    data = load(DK(), { exercises: [], records: [], at: 0 });
    if (oldQ && load(QK(), []).length === 0) toast(`原本的試算表還有 ${oldQ} 筆沒上傳，改回原網址就會補傳`);
    save(LS.cfg, cfg); stack = []; refresh();
  };
  $('#demoOff').onclick = () => { cfg.demo = !cfg.demo; save(LS.cfg, cfg); data = load(DK(), { exercises: [], records: [], at: 0 }); stack = []; refresh(); };
}

// ---------- 連線 ----------
async function api(body, t = cfg) {  // t：指定送到哪個試算表（補傳時固定用開始那一刻的設定）
  const r = await fetch(t.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, token: t.token }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'error');
  return j;
}

async function flush() {
  if (flushing) return;
  flushing = true;
  try { await flush_(); } finally { flushing = false; }
}

async function flush_() {
  const qk = QK(), dk = DK(), tgt = { url: cfg.url, token: cfg.token }, demo = cfg.demo;
  if (demo || !tgt.url) {
    if (demo) { // 範例模式：直接寫進本機資料
      const q = load(qk, []);
      q.forEach(r => data.records.push({ '日期': r.date, '動作名稱': r.name, '重量(kg)': r.weight, '組數': r.sets, '次數': r.reps, '備註': r.note }));
      save(qk, []); save(dk, data); rerender();
    }
    return;
  }
  let q = load(qk, []);
  for (const rec of q) {
    try { await api({ action: 'add', record: rec, rid: 'q' + String(rec.qid).replace(/[^\d]/g, '') }, tgt); } catch (e) {
      if (e.message === 'unauthorized') toast('通行碼不對，請到設定檢查');
      else if (e.message === 'invalid') { save(qk, load(qk, []).filter(x => x.qid !== rec.qid)); toast('有一筆資料格式不對，已略過'); continue; }
      return;
    }
    save(qk, load(qk, []).filter(x => x.qid !== rec.qid));
  }
  if (QK() === qk) await refresh(true);  // 設定沒換才重新整理畫面
}

async function refresh(quiet) {
  if (cfg.demo) { if (!data.demo) data = demoData(); rerender(); return; }
  if (data.demo) data = { exercises: [], records: [], at: 0 };
  rerender();
  if (!cfg.url || !cfg.token) return;
  const rk = DK(), rt = { url: cfg.url, token: cfg.token };  // 這次更新固定用開始時的帳本
  try {
    const j = await api({ action: 'data' }, rt);
    if (DK() !== rk) return;  // 等待期間換了帳本：丟掉這次結果
    data = { exercises: j.exercises, records: j.records, at: Date.now() };
    save(rk, data); rerender();
    if (!quiet) toast('已更新');
  } catch (e) { toast(e.message === 'unauthorized' ? '通行碼不對，請到設定檢查' : '連不上，先顯示上次的資料'); }
}

function rerender() { const [fn, args] = stack[stack.length - 1] || [home, []]; if (fn !== addForm && fn !== settings) fn(...args); }
let tt; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.remove('hidden'); clearTimeout(tt); tt = setTimeout(() => t.classList.add('hidden'), 2500); }

function demoData() {
  const ex = ['胸部機', '滑輪下拉', '平躺練腿機', '肩部推舉機', '二頭'].map(n => ({ '動作名稱': n }));
  const records = [], d = new Date();
  for (let i = 40; i >= 1; i -= 2 + (i % 3 ? 0 : 1)) {
    const day = new Date(d); day.setDate(d.getDate() - i);
    ex.slice(0, 3 + (i % 3)).forEach((e, k) => records.push({ '日期': ymd(day), '動作名稱': e['動作名稱'], '重量(kg)': [30, 35, 100, 15, 25][k] + Math.floor((40 - i) / 8) * 2.5, '組數': 3, '次數': 12, '備註': i === 3 && k === 0 ? '下次可以挑戰加重' : '' }));
  }
  return { exercises: ex, records, at: Date.now(), demo: true };
}

// 圖片載入失敗就換成圖示（不用 inline onerror，符合 CSP）
document.addEventListener('error', e => { if (e.target.tagName === 'IMG' && e.target.classList.contains('thumb')) e.target.replaceWith('🏋️'); }, true);
$('#back').onclick = back;
$('#settingsBtn').onclick = () => go(settings);
$('#fab').onclick = () => go(addForm, '');
window.addEventListener('online', flush);
stack = [[home, []]];
refresh(true).then(flush);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
