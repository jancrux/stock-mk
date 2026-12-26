/* ==========================================================================
   Stock MK — interface.
   Estado em memória (S); cada alteração é gravada no motor ativo (Store)
   e o ecrã é redesenhado. O stock é sempre calculado a partir dos movimentos.
   ========================================================================== */

const S = {
  products: [], clients: [], moves: [], config: { costPct: 50 },
  stock: new Map(), tab: 'inicio', loadedAt: 0,
  f: { q: '', cat: '', show: 'todos', mq: '', mtype: '', mmonth: '', cq: '' },
  reg: null,
};

/* ------------------------------ Utilitários ----------------------------- */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = v => (Number(v) || 0).toLocaleString('pt-PT', { style: 'currency', currency: 'EUR' });
const pct = v => Math.round((Number(v) || 0) * 100) + '%';
const fmtDate = ymd => (ymd ? ymd.split('-').reverse().join('/') : '—');
const monthName = ym => { const [y, m] = ym.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' }); };
const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const matches = (q, ...fields) => { const words = fold(q).split(/\s+/).filter(Boolean); const hay = fold(fields.join(' ')); return words.every(w => hay.includes(w)); };
const product = code => S.products.find(p => p.code === code);
const client = code => S.clients.find(c => c.code === code);
const pName = code => (product(code) || {}).name || code || '(sem produto)';
const cName = code => (client(code) || {}).name || code || '';
const userName = () => (Store.mode === 'google' ? (G.user && G.user.name) || '' : (localStorage.getItem('mk_local_user') || 'Eu'));

function recompute() {
  S.stock = new Map();
  S.moves.forEach(m => S.stock.set(m.code, (S.stock.get(m.code) || 0) + effectOf(m)));
  computeCosts();
}
const stockOf = code => S.stock.get(code) || 0;

/* Custo real das vendas: cada unidade que sai gasta a unidade mais antiga que entrou (por ordem de data),
   ao preço a que foi encomendada. Uma venda feita antes de a encomenda chegar fica com o custo dessa encomenda.
   Sem encomenda registada (ou entrada por acerto), o custo é a % do PVP das Definições. */
function computeCosts() {
  const pct = S.config.costPct / 100;
  S.cost = new Map();   // id da venda → custo
  S.left = new Map();   // código → custo de cada unidade ainda por vender (null = sem custo conhecido)
  const byCode = new Map();
  S.moves.forEach((m, i) => { if (!byCode.has(m.code)) byCode.set(m.code, []); byCode.get(m.code).push({ m, i }); });
  byCode.forEach((list, code) => {
    list.sort((a, b) => String(a.m.date).localeCompare(String(b.m.date)) || a.i - b.i);
    const ins = [], outs = [];
    list.forEach(({ m }) => {
      const e = Math.round(effectOf(m));
      if (e > 0) { const u = m.type === 'Encomenda' && m.qty ? valueOf(m) / Math.abs(m.qty) : null; for (let k = 0; k < e; k++) ins.push(u); }
      else if (e < 0) outs.push(m);
    });
    let p = 0;
    outs.forEach(m => {
      let c = 0;
      for (let k = Math.abs(Math.round(effectOf(m))); k > 0; k--) { const u = p < ins.length ? ins[p++] : null; c += u == null ? m.pvp * pct : u; }
      if (m.type === 'Venda') S.cost.set(m.id, m.buy != null ? round2(Math.abs(m.qty) * m.pvp * (1 - m.buy)) : round2(c));
    });
    S.left.set(code, ins.slice(p));
  });
}
/** Lucro estimado de uma venda já registada. */
const marginOfMove = m => (m.type !== 'Venda' ? 0 : S.cost.has(m.id) ? round2(valueOf(m) - S.cost.get(m.id)) : marginOf(m, S.config.costPct));
/** Desconto de compra (%) sugerido para uma venda nova: o da unidade mais antiga em stock; sem isso, o das Definições. */
function defaultBuy(code, pvp) {
  const u = (S.left.get(code) || [])[0];
  return u != null && pvp > 0 ? Math.min(100, Math.max(0, Math.round((1 - u / pvp) * 100))) : 100 - S.config.costPct;
}
const BUY_OPTS = [50, 40];

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast ' + kind; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), kind === 'err' ? 6000 : 2800);
}

/** Corre uma ação que grava dados: mostra o "a guardar", trata erros e redesenha. */
async function run(fn, okMsg) {
  $('#busy').hidden = false;
  try {
    const r = await fn();
    recompute(); render();
    if (okMsg) toast(okMsg, 'ok');
    return r;
  } catch (e) {
    console.error(e);
    if (e.name === 'AuthError') { toast(e.message, 'err'); askLogin(); }
    else toast(e.message || String(e), 'err');
    throw e;
  } finally { $('#busy').hidden = true; }
}

/* --------------------------------- Modal -------------------------------- */

let modalInHistory = false, backPending = false;
function openModal(title, html, onMount) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modal').hidden = false;
  document.body.classList.add('modal-open');
  $('#modalBody').scrollTop = 0;
  // O botão "voltar" do telemóvel fecha o painel em vez de sair da app
  if (!modalInHistory && !backPending) { history.pushState({ modal: true }, ''); modalInHistory = true; }
  if (onMount) onMount($('#modalBody'));
  const first = $('#modalBody input:not([type=hidden]), #modalBody select, #modalBody textarea');
  if (first && window.matchMedia('(min-width: 700px)').matches) first.focus();
}
function hideModal() { $('#modal').hidden = true; document.body.classList.remove('modal-open'); $('#modalBody').innerHTML = ''; }
function closeModal() {
  hideModal();
  // Só se anda para trás no histórico se não se abriu logo outro painel a seguir
  if (modalInHistory) setTimeout(() => {
    if ($('#modal').hidden && modalInHistory) { modalInHistory = false; backPending = true; history.back(); }
  }, 0);
}
window.addEventListener('popstate', () => {
  if (backPending) {
    backPending = false;
    if (!$('#modal').hidden) { history.pushState({ modal: true }, ''); modalInHistory = true; }
    return;
  }
  if (modalInHistory) { modalInHistory = false; hideModal(); }
});
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

function confirmBox(msg, okLabel = 'Apagar') {
  return new Promise(resolve => {
    openModal('Confirmar', `<p>${esc(msg)}</p><div class="actions"><button class="btn" data-no>Cancelar</button><button class="btn danger" data-yes>${esc(okLabel)}</button></div>`, b => {
      $('[data-no]', b).onclick = () => { closeModal(); resolve(false); };
      $('[data-yes]', b).onclick = () => { closeModal(); resolve(true); };
    });
  });
}

/* -------------------------------- Navegação ----------------------------- */

function go(tab) {
  S.tab = tab;
  if (tab === 'registar' && !S.reg) S.reg = newReg('Venda');
  render();
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-tab]');
  if (b) { e.preventDefault(); go(b.dataset.tab); }
});

function render() {
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  const badge = $('#modeBadge');
  badge.textContent = Store.mode === 'google' ? 'Google Sheets' : 'Modo local';
  badge.className = 'badge ' + (Store.mode === 'google' ? 'ok' : 'warn');
  $('#btnRefresh').hidden = Store.mode !== 'google';
  const v = $('#view');
  ({ inicio: viewHome, stock: viewStock, registar: viewRegister, movimentos: viewMoves, clientes: viewClients, mais: viewSettings }[S.tab] || viewHome)(v);
}

/* --------------------------------- Início ------------------------------- */

function viewHome(v) {
  const cost = S.config.costPct;
  const ym = todayYmd().slice(0, 7);
  const active = S.products.filter(p => p.active);
  let units = 0, valuePvp = 0;
  active.forEach(p => { const s = stockOf(p.code); if (s > 0) { units += s; valuePvp += s * p.pvp; } });
  const neg = S.products.filter(p => stockOf(p.code) < 0);
  const low = active.filter(p => p.min > 0 && stockOf(p.code) >= 0 && stockOf(p.code) < p.min);
  const sales = S.moves.filter(m => m.type === 'Venda');
  const monthSales = sales.filter(m => m.date.slice(0, 7) === ym);
  const sum = (l, f) => l.reduce((a, m) => a + f(m), 0);

  // últimos 6 meses com vendas (+ o mês atual)
  const months = [...new Set(sales.map(m => m.date.slice(0, 7)))].sort().slice(-6);
  if (!months.includes(ym)) months.push(ym);
  if (months.length > 6) months.shift();
  const byMonth = months.map(k => { const l = sales.filter(m => m.date.slice(0, 7) === k); return { k, v: sum(l, valueOf), mg: sum(l, marginOfMove) }; });
  const maxV = Math.max(1, ...byMonth.map(x => x.v));

  // mais vendidos (sempre)
  const top = {};
  sales.forEach(m => top[m.code] = (top[m.code] || 0) + m.qty);
  const topList = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 5);

  const lastGroups = groupsOf(S.moves).slice(0, 5);

  v.innerHTML = `
    <section class="kpis">
      <div class="kpi"><span>Em stock</span><b>${units}</b><small>unidades</small></div>
      <div class="kpi"><span>Valor do stock</span><b>${eur(valuePvp)}</b><small>a PVP</small></div>
      <div class="kpi"><span>Vendas em ${esc(monthName(ym).split(' ')[0])}</span><b>${eur(sum(monthSales, valueOf))}</b><small>${monthSales.length} produtos</small></div>
      <div class="kpi"><span>Lucro estimado</span><b>${eur(sum(monthSales, marginOfMove))}</b><small>pelo custo das encomendas</small></div>
    </section>
    ${neg.length ? `<button class="alert err" data-goto-stock="negativo"><b>${neg.length} produtos com stock negativo.</b> Saiu mais do que entrou: falta registar encomendas ou acertar o stock. <u>Ver lista</u></button>` : ''}
    ${low.length ? `<button class="alert warn" data-goto-stock="baixo"><b>${low.length} produtos abaixo do stock mínimo.</b> <u>Ver lista</u></button>` : ''}
    <div class="grid2">
      <section class="card">
        <h3>Vendas por mês</h3>
        <div class="bars">${byMonth.map(x => `<div class="bar" title="${esc(monthName(x.k))}: ${eur(x.v)} (lucro ${eur(x.mg)})"><i style="height:${Math.round(x.v / maxV * 100)}%"></i><em>${x.v ? Math.round(x.v) + '€' : ''}</em><span>${esc(monthName(x.k).slice(0, 3))} ${x.k.slice(2, 4)}</span></div>`).join('')}</div>
      </section>
      <section class="card">
        <h3>Mais vendidos</h3>
        ${topList.length ? `<ol class="rank">${topList.map(([c, q]) => `<li><span>${esc(pName(c))}</span><b>${q}</b></li>`).join('')}</ol>` : '<p class="muted">Ainda não há vendas.</p>'}
      </section>
    </div>
    <section class="card">
      <div class="card-head"><h3>Últimos movimentos</h3><button class="link" data-tab="movimentos">Ver todos</button></div>
      ${lastGroups.length ? lastGroups.map(groupHtml).join('') : '<p class="muted">Sem movimentos.</p>'}
    </section>`;
  $$('[data-goto-stock]', v).forEach(b => b.onclick = () => { S.f.show = b.dataset.gotoStock; S.f.q = ''; S.f.cat = ''; go('stock'); });
  bindGroupClicks(v);
}

/* --------------------------------- Stock -------------------------------- */

function viewStock(v) {
  const cats = [...new Set(S.products.map(p => p.cat))];
  v.innerHTML = `
    <div class="toolbar">
      <input type="search" id="q" placeholder="Procurar produto ou código…" value="${esc(S.f.q)}">
      <button class="btn primary" id="newProd">+ Produto</button>
    </div>
    <div class="toolbar">
      <select id="cat"><option value="">Todas as categorias</option>${cats.map(c => `<option ${c === S.f.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <div class="seg" id="show">${[['todos', 'Todos'], ['com', 'Com stock'], ['negativo', 'Negativo'], ['baixo', 'Abaixo mínimo']].map(([k, l]) => `<button data-k="${k}" class="${S.f.show === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div id="plist"></div>`;
  const draw = () => {
    let list = S.products.filter(p => (!S.f.cat || p.cat === S.f.cat) && (!S.f.q || matches(S.f.q, p.name, p.code, p.line, p.cat)));
    if (S.f.show === 'com') list = list.filter(p => stockOf(p.code) > 0);
    if (S.f.show === 'negativo') list = list.filter(p => stockOf(p.code) < 0);
    if (S.f.show === 'baixo') list = list.filter(p => p.min > 0 && stockOf(p.code) < p.min);
    const units = list.reduce((a, p) => a + Math.max(0, stockOf(p.code)), 0);
    let html = `<p class="muted small">${list.length} produtos · ${units} unidades em stock</p>`;
    let lastHead = '';
    list.forEach(p => {
      const head = p.cat + (p.line && p.line !== p.cat ? ' · ' + p.line : '');
      if (head !== lastHead) { html += `<h4 class="group-title">${esc(head)}</h4>`; lastHead = head; }
      const s = stockOf(p.code);
      const cls = s < 0 ? 'neg' : s === 0 ? 'zero' : p.min > 0 && s < p.min ? 'low' : 'pos';
      html += `<button class="row prod ${p.active ? '' : 'inactive'}" data-code="${esc(p.code)}">
        <div class="row-main"><span class="name">${esc(p.name)}</span><span class="sub">${esc(p.code)} · ${eur(p.pvp)}${p.active ? '' : ' · inativo'}</span></div>
        <span class="stock ${cls}">${s}</span></button>`;
    });
    $('#plist').innerHTML = list.length ? html : '<p class="empty">Nenhum produto encontrado.</p>';
    $$('#plist [data-code]').forEach(b => b.onclick = () => productModal(b.dataset.code));
  };
  $('#q').oninput = e => { S.f.q = e.target.value; draw(); };
  $('#cat').onchange = e => { S.f.cat = e.target.value; draw(); };
  $$('#show button').forEach(b => b.onclick = () => { S.f.show = b.dataset.k; $$('#show button').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  $('#newProd').onclick = () => productForm(null);
  draw();
}

function productModal(code) {
  const p = product(code); if (!p) return;
  const s = stockOf(code);
  const hist = S.moves.filter(m => m.code === code).sort(byDateDesc);
  openModal(p.name, `
    <div class="pm-head">
      <div><span class="muted">${esc(p.code)} · ${esc(p.cat)}${p.line ? ' · ' + esc(p.line) : ''}</span><br><b>${eur(p.pvp)}</b> PVP${p.min ? ` · mínimo ${p.min}` : ''}</div>
      <div class="big-stock ${s < 0 ? 'neg' : ''}">${s}<small>em stock</small></div>
    </div>
    ${p.notes ? `<p class="note">${esc(p.notes)}</p>` : ''}
    <div class="quick">
      <button class="btn" data-q="Encomenda">+ Entrada</button>
      <button class="btn" data-q="Venda">− Venda</button>
      <button class="btn" data-count>Acertar stock</button>
      <button class="btn" data-edit>Editar</button>
    </div>
    <h4>Histórico (${hist.length})</h4>
    <div class="hist">${hist.length ? hist.map(m => `<button class="hrow" data-mid="${esc(m.id)}"><span>${fmtDate(m.date)}</span><span class="tag t-${m.type}">${esc(TYPES[m.type].label)}</span><span class="who">${esc(cName(m.client) || m.by || '')}</span><b class="${effectOf(m) < 0 ? 'neg' : 'pos'}">${effectOf(m) > 0 ? '+' : ''}${effectOf(m)}</b></button>`).join('') : '<p class="muted">Sem movimentos.</p>'}</div>`, b => {
    $$('[data-q]', b).forEach(x => x.onclick = () => { closeModal(); S.reg = newReg(x.dataset.q); addLine(code); go('registar'); });
    $('[data-count]', b).onclick = () => countForm(p);
    $('[data-edit]', b).onclick = () => productForm(p);
    $$('[data-mid]', b).forEach(x => x.onclick = () => moveForm(x.dataset.mid));
  });
}

/** Acertar stock: indicas quantos tens de facto e a app regista a diferença. */
function countForm(p) {
  const s = stockOf(p.code);
  openModal('Acertar stock', `
    <p><b>${esc(p.name)}</b><br>A app calcula <b>${s}</b> em stock. Quantos tens realmente?</p>
    <form id="f">
      <label>Quantidade real<input type="number" name="real" value="${Math.max(0, s)}" min="0" step="1" required inputmode="numeric"></label>
      <label>Nota<input name="notes" placeholder="ex.: contagem de dezembro"></label>
      <p class="muted small" id="diff"></p>
      <div class="actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar acerto</button></div>
    </form>`, b => {
    const f = $('#f', b);
    const upd = () => { const d = (Number(f.real.value) || 0) - s; $('#diff', b).textContent = d ? `Vai ser registado um acerto de ${d > 0 ? '+' : ''}${d}.` : 'Sem diferença.'; };
    f.real.oninput = upd; upd();
    f.onsubmit = async e => {
      e.preventDefault();
      const d = (Number(f.real.value) || 0) - s;
      if (!d) { closeModal(); return; }
      await run(async () => { const l = await Store.addMoves([{ type: 'Ajuste', code: p.code, qty: d, pvp: p.pvp, notes: f.notes.value || 'Contagem de stock', by: userName() }]); S.moves.push(...l); }, 'Stock acertado');
      productModal(p.code);
    };
  });
}

function productForm(p) {
  const isNew = !p;
  const cats = [...new Set(S.products.map(x => x.cat))];
  const lines = [...new Set(S.products.map(x => x.line).filter(Boolean))];
  p = p || { code: '', cat: S.f.cat || '', line: '', name: '', pvp: '', min: 0, active: true, notes: '' };
  openModal(isNew ? 'Novo produto' : 'Editar produto', `
    <form id="f" class="form">
      <label>Nome<input name="name" value="${esc(p.name)}" required></label>
      <div class="two">
        <label>Código<input name="code" value="${esc(p.code)}" ${isNew ? '' : 'readonly'} required placeholder="ex.: MR354"></label>
        <label>PVP (€)<input name="pvp" type="number" step="0.01" min="0" value="${esc(p.pvp)}" required inputmode="decimal"></label>
      </div>
      <div class="two">
        <label>Categoria<input name="cat" value="${esc(p.cat)}" list="dlCats" required></label>
        <label>Linha<input name="line" value="${esc(p.line)}" list="dlLines"></label>
      </div>
      <datalist id="dlCats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <datalist id="dlLines">${lines.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="two">
        <label>Stock mínimo<input name="min" type="number" min="0" step="1" value="${esc(p.min)}" inputmode="numeric"><small>Avisa quando ficar abaixo (0 = não avisar)</small></label>
        <label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Produto ativo</label>
      </div>
      <label>Notas<textarea name="notes" rows="2">${esc(p.notes)}</textarea></label>
      <div class="actions">
        ${isNew ? '' : '<button type="button" class="btn danger" data-del>Apagar</button>'}
        <span class="grow"></span>
        <button type="button" class="btn" data-close>Cancelar</button>
        <button class="btn primary">Guardar</button>
      </div>
    </form>`, b => {
    const f = $('#f', b);
    if (isNew) f.code.value = suggestCode(f.cat.value);
    f.cat.addEventListener('change', () => { if (isNew && !f.code.dataset.touched) f.code.value = suggestCode(f.cat.value); });
    f.code.addEventListener('input', () => f.code.dataset.touched = '1');
    f.onsubmit = async e => {
      e.preventDefault();
      const np = { code: f.code.value.trim().toUpperCase(), name: f.name.value, pvp: f.pvp.value, cat: f.cat.value, line: f.line.value, min: f.min.value, active: f.active.checked, notes: f.notes.value };
      if (isNew && product(np.code)) { toast('Já existe um produto com o código ' + np.code, 'err'); return; }
      await run(async () => {
        await Store.saveProduct(np, isNew);
        const n = normProduct(np);
        if (isNew) S.products.push(n); else S.products = S.products.map(x => (x.code === n.code ? n : x));
      }, isNew ? 'Produto criado' : 'Produto guardado');
      productModal(np.code);
    };
    const del = $('[data-del]', b);
    if (del) del.onclick = async () => {
      const n = S.moves.filter(m => m.code === p.code).length;
      if (n) { toast(`Este produto tem ${n} movimentos e não pode ser apagado. Desmarca "Produto ativo" para o esconder.`, 'err'); return; }
      if (!(await confirmBox(`Apagar o produto "${p.name}"?`))) return;
      await run(async () => { await Store.deleteProduct(p.code); S.products = S.products.filter(x => x.code !== p.code); }, 'Produto apagado');
    };
  });
}

/** Próximo código livre com o mesmo prefixo dos produtos da categoria (ex.: MR353). */
function suggestCode(cat) {
  const same = S.products.filter(p => p.cat === cat).map(p => p.code.match(/^([A-Z]+)(\d+)$/)).filter(Boolean);
  if (!same.length) return '';
  const prefix = same[same.length - 1][1];
  const nums = S.products.map(p => p.code.match(/^([A-Z]+)(\d+)$/)).filter(m => m && m[1] === prefix).map(m => +m[2]);
  const width = same[same.length - 1][2].length;
  return prefix + String(Math.max(...nums) + 1).padStart(width, '0');
}

/* -------------------------------- Registar ------------------------------ */

function newReg(type) {
  return { type, date: todayYmd(), client: '', disc: TYPES[type].defDisc, notes: '', lines: [] };
}
function addLine(code) {
  const p = product(code); if (!p) return;
  const R = S.reg;
  const ex = R.lines.find(l => l.code === code);
  if (ex) ex.qty += 1;
  else R.lines.push({ code, qty: 1, pvp: p.pvp, disc: R.disc, buy: defaultBuy(code, p.pvp) });
}

function viewRegister(v) {
  const R = S.reg || (S.reg = newReg('Venda'));
  const t = TYPES[R.type];
  const clients = [...S.clients].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  v.innerHTML = `
    <section class="card">
      <div class="types" id="types">${Object.entries(TYPES).map(([k, x]) => `<button data-k="${k}" class="t-${k} ${R.type === k ? 'on' : ''}">${esc(x.label)}</button>`).join('')}</div>
      <p class="muted small">${esc(t.hint)}</p>
      <div class="two">
        <label>Data<input type="date" id="rDate" value="${esc(R.date)}" required></label>
        ${t.client ? `<label>Cliente<select id="rClient"><option value="">— escolher —</option>${clients.map(c => `<option value="${esc(c.code)}" ${c.code === R.client ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__new">+ Nova cliente…</option></select></label>` : ''}
        ${t.price ? `<label>${R.type === 'Venda' ? 'Desconto à cliente (%)' : 'Desconto (%)'}<input type="number" id="rDisc" min="0" max="100" step="1" value="${esc(R.disc)}" inputmode="numeric"><small>${R.type === 'Encomenda' ? 'Desconto de consultora (100% = oferta da marca)' : 'Atenção à cliente, sobre o total da conta'}</small></label>` : ''}
      </div>
    </section>
    <section class="card">
      <div class="search-box">
        <input type="search" id="pSearch" placeholder="Adicionar produto: escreve o nome ou código…" autocomplete="off">
        <div id="pResults" class="results" hidden></div>
      </div>
      <div id="lines"></div>
      <div id="rSum" class="rsum" hidden></div>
      <label>Notas<input id="rNotes" value="${esc(R.notes)}" placeholder="opcional"></label>
    </section>
    <div class="savebar"><div id="totals"></div><button class="btn primary" id="rSave">Guardar</button></div>`;

  $$('#types button', v).forEach(b => b.onclick = () => {
    const keepLines = R.lines;
    S.reg = newReg(b.dataset.k); S.reg.lines = keepLines; S.reg.date = R.date;
    S.reg.lines.forEach(l => l.disc = S.reg.disc);
    render();
  });
  $('#rDate').onchange = e => R.date = e.target.value;
  $('#rNotes').oninput = e => R.notes = e.target.value;
  const rc = $('#rClient');
  if (rc) rc.onchange = () => {
    if (rc.value === '__new') { rc.value = R.client; clientForm(null, c => { R.client = c.code; render(); }); return; }
    R.client = rc.value;
  };
  const rd = $('#rDisc');
  if (rd) rd.oninput = () => { R.disc = Math.min(100, Math.max(0, Number(rd.value) || 0)); R.lines.forEach(l => l.disc = R.disc); drawLines(); };

  // pesquisa de produtos
  const ps = $('#pSearch'), pr = $('#pResults');
  let hi = 0, found = [];
  const showResults = () => {
    const q = ps.value.trim();
    if (!q) { pr.hidden = true; return; }
    found = S.products.filter(p => p.active && matches(q, p.name, p.code, p.line)).slice(0, 8);
    hi = 0;
    pr.innerHTML = found.length ? found.map((p, i) => `<button type="button" data-code="${esc(p.code)}" class="${i === hi ? 'hi' : ''}"><span>${esc(p.name)}<small>${esc(p.code)} · ${eur(p.pvp)}</small></span><span class="stock ${stockOf(p.code) < 0 ? 'neg' : stockOf(p.code) ? 'pos' : 'zero'}">${stockOf(p.code)}</span></button>`).join('') : '<p class="muted">Nenhum produto. Cria-o no separador Stock.</p>';
    pr.hidden = false;
    $$('button', pr).forEach(b => b.onmousedown = e => { e.preventDefault(); pick(b.dataset.code); });
  };
  const pick = code => { addLine(code); ps.value = ''; pr.hidden = true; drawLines(); ps.focus(); };
  ps.oninput = showResults;
  ps.onkeydown = e => {
    if (pr.hidden || !found.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = (hi + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length; $$('button', pr).forEach((b, i) => b.classList.toggle('hi', i === hi)); }
    if (e.key === 'Enter') { e.preventDefault(); pick(found[hi].code); }
  };
  ps.onblur = () => setTimeout(() => (pr.hidden = true), 150);

  $('#rSave').onclick = saveReg;
  drawLines();
}

function drawLines() {
  const R = S.reg, t = TYPES[R.type], cost = S.config.costPct;
  const box = $('#lines'); if (!box) return;
  box.innerHTML = R.lines.length ? R.lines.map((l, i) => {
    const p = product(l.code) || { name: l.code };
    const s = stockOf(l.code);
    const m = { type: R.type, qty: l.qty, pvp: l.pvp, disc: l.disc / 100 };
    const warn = TYPES[R.type].sign < 0 && l.qty > s ? `<small class="warn-txt">${s <= 0 ? `Sem stock (a app conta ${s})` : `Só há ${s} em stock`}</small>` : '';
    return `<div class="line" data-i="${i}">
      <div class="line-top">
        <div class="line-name"><b>${esc(p.name)}</b><small>${esc(l.code)} · stock ${s}</small>${warn}</div>
        ${t.price ? `<b class="line-total">${eur(valueOf(m))}</b>` : ''}
        <button type="button" class="icon-btn del" data-rm title="Remover" aria-label="Remover"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="line-ctl">
        <label class="mini">Quantidade<div class="stepper"><button type="button" data-d="-1">−</button><input type="number" data-f="qty" value="${l.qty}" step="1" ${R.type === 'Ajuste' ? '' : 'min="1"'} inputmode="numeric"><button type="button" data-d="1">+</button></div></label>
        ${t.price ? `<label class="mini">PVP €<input type="number" data-f="pvp" value="${l.pvp}" step="0.01" min="0" inputmode="decimal"></label>${R.type === 'Venda'
          ? `<label class="mini">Comprei com<select data-f="buy">${[...new Set([...BUY_OPTS, l.buy])].map(o => `<option value="${o}" ${o === l.buy ? 'selected' : ''}>${o}% desc.</option>`).join('')}</select></label>`
          : `<label class="mini">Desc. %<input type="number" data-f="disc" value="${l.disc}" step="1" min="0" max="100" inputmode="numeric"></label>`}` : ''}
      </div></div>`;
  }).join('') : `<p class="empty">Ainda sem produtos. Procura acima para adicionar.</p>`;

  $$('.line', box).forEach(el => {
    const l = R.lines[+el.dataset.i];
    $$('[data-d]', el).forEach(b => b.onclick = () => { l.qty += +b.dataset.d; if (R.type !== 'Ajuste' && l.qty < 1) l.qty = 1; drawLines(); });
    $$('[data-f]', el).forEach(inp => inp.onchange = () => {
      const f = inp.dataset.f; let val = Number(inp.value) || 0;
      if (f === 'qty') val = Math.round(val);
      if (f === 'disc' || f === 'buy') val = Math.min(100, Math.max(0, val));
      l[f] = val; drawLines();
    });
    $('[data-rm]', el).onclick = () => { R.lines.splice(+el.dataset.i, 1); drawLines(); };
  });

  const ms = R.lines.map(l => ({ type: R.type, qty: l.qty, pvp: l.pvp, disc: l.disc / 100 }));
  const units = ms.reduce((a, m) => a + m.qty, 0);
  const total = ms.reduce((a, m) => a + valueOf(m), 0);
  const isSale = R.type === 'Venda';
  const gross = R.lines.reduce((a, l) => a + l.qty * l.pvp, 0);
  const costSum = R.lines.reduce((a, l) => a + l.qty * l.pvp * (1 - l.buy / 100), 0);
  const margin = isSale ? total - costSum : 0;
  const sumBox = $('#rSum');
  if (sumBox) {
    sumBox.hidden = !(isSale && R.lines.length);
    if (!sumBox.hidden) sumBox.innerHTML =
      `<div><span>Preço de venda (PVP)</span><b>${eur(gross)}</b></div>` +
      (R.disc ? `<div><span>Desconto à cliente (${R.disc}%)</span><b>− ${eur(gross - total)}</b></div>` : '') +
      `<div class="strong"><span>A cliente paga</span><b>${eur(total)}</b></div>` +
      `<div><span>O meu custo</span><b>− ${eur(costSum)}</b></div>` +
      `<div class="strong"><span>Lucro estimado</span><b>${eur(margin)}</b></div>`;
  }
  $('#totals').innerHTML = `<span>${units} un.</span>${t.price ? `<b>${eur(total)}</b>` : ''}${R.type === 'Venda' ? `<small>lucro est. ${eur(margin)}</small>` : ''}`;
}

async function saveReg() {
  const R = S.reg, t = TYPES[R.type];
  if (!R.lines.length) return toast('Adiciona pelo menos um produto.', 'err');
  if (!R.date) return toast('Escolhe a data.', 'err');
  if (t.client && !R.client) return toast('Escolhe a cliente.', 'err');
  if (R.type === 'Ajuste' && R.lines.some(l => !l.qty)) return toast('No acerto, a quantidade não pode ser 0.', 'err');
  const group = uid();
  const by = userName();
  const list = R.lines.map(l => ({ group, date: R.date, type: R.type, code: l.code, client: R.client, qty: l.qty, pvp: l.pvp, disc: l.disc / 100, buy: R.type === 'Venda' ? l.buy / 100 : null, notes: R.notes, by }));
  await run(async () => { const saved = await Store.addMoves(list); S.moves.push(...saved); }, `${t.label} registada`);
  S.reg = newReg(R.type); S.reg.date = R.date;
  render();
}

/* ------------------------------- Movimentos ----------------------------- */

const byDateDesc = (a, b) => (b.date + b.created).localeCompare(a.date + a.created);
function groupsOf(moves) {
  const map = new Map();
  [...moves].sort(byDateDesc).forEach(m => { if (!map.has(m.group)) map.set(m.group, []); map.get(m.group).push(m); });
  return [...map.values()];
}
function groupHtml(g) {
  const m0 = g[0], t = TYPES[m0.type];
  const total = g.reduce((a, m) => a + valueOf(m), 0);
  return `<div class="mgroup">
    <div class="mg-head"><span class="tag t-${m0.type}">${esc(t.label)}</span><span>${fmtDate(m0.date)}</span>${m0.client ? `<b>${esc(cName(m0.client))}</b>` : ''}<span class="grow"></span>${t.price ? `<b>${eur(total)}</b>` : ''}</div>
    ${g.map(m => `<button class="mrow" data-mid="${esc(m.id)}"><span class="q ${effectOf(m) < 0 ? 'neg' : 'pos'}">${effectOf(m) > 0 ? '+' : ''}${effectOf(m)}</span><span class="name">${esc(pName(m.code))}</span>${t.price ? `<span class="muted">${m.disc ? pct(m.disc) + ' desc.' : ''}</span><span>${eur(valueOf(m))}</span>` : ''}</button>`).join('')}
    ${m0.notes ? `<p class="note small">${esc(m0.notes)}</p>` : ''}
  </div>`;
}
function bindGroupClicks(el) { $$('[data-mid]', el).forEach(b => b.onclick = () => moveForm(b.dataset.mid)); }

function viewMoves(v) {
  const months = [...new Set(S.moves.map(m => m.date.slice(0, 7)))].sort().reverse();
  v.innerHTML = `
    <div class="toolbar">
      <input type="search" id="mq" placeholder="Procurar produto, cliente ou nota…" value="${esc(S.f.mq)}">
    </div>
    <div class="toolbar">
      <select id="mtype"><option value="">Todos os tipos</option>${Object.entries(TYPES).map(([k, x]) => `<option value="${k}" ${S.f.mtype === k ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
      <select id="mmonth"><option value="">Todos os meses</option>${months.map(k => `<option value="${k}" ${S.f.mmonth === k ? 'selected' : ''}>${esc(monthName(k))}</option>`).join('')}</select>
    </div>
    <div id="mlist"></div>`;
  const draw = () => {
    const list = S.moves.filter(m => (!S.f.mtype || m.type === S.f.mtype) && (!S.f.mmonth || m.date.startsWith(S.f.mmonth)) && (!S.f.mq || matches(S.f.mq, pName(m.code), m.code, cName(m.client), m.notes, m.by)));
    const sales = list.filter(m => m.type === 'Venda'), orders = list.filter(m => m.type === 'Encomenda');
    const sum = l => l.reduce((a, m) => a + valueOf(m), 0);
    const gs = groupsOf(list);
    $('#mlist').innerHTML = `<p class="muted small">${list.length} linhas · vendas ${eur(sum(sales))} · encomendas ${eur(sum(orders))}</p>` +
      (gs.length ? gs.map(g => groupHtml(g) + `<div class="mg-actions"><button class="link danger" data-delg="${esc(g[0].group)}">Apagar este registo (${g.length})</button></div>`).join('') : '<p class="empty">Nenhum movimento.</p>');
    bindGroupClicks($('#mlist'));
    $$('[data-delg]').forEach(b => b.onclick = async () => {
      const ids = S.moves.filter(m => m.group === b.dataset.delg).map(m => m.id);
      if (!(await confirmBox(`Apagar ${ids.length} linha(s) deste registo? O stock é recalculado.`))) return;
      await run(async () => { await Store.deleteMoves(ids); S.moves = S.moves.filter(m => !ids.includes(m.id)); }, 'Registo apagado');
    });
  };
  $('#mq').oninput = e => { S.f.mq = e.target.value; draw(); };
  $('#mtype').onchange = e => { S.f.mtype = e.target.value; draw(); };
  $('#mmonth').onchange = e => { S.f.mmonth = e.target.value; draw(); };
  draw();
}

function moveForm(id) {
  const m = S.moves.find(x => x.id === id); if (!m) return;
  const prods = [...S.products].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  const clients = [...S.clients].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  openModal('Editar movimento', `
    <form id="f" class="form">
      <div class="two">
        <label>Tipo<select name="type">${Object.entries(TYPES).map(([k, x]) => `<option value="${k}" ${m.type === k ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
        <label>Data<input type="date" name="date" value="${esc(m.date)}" required></label>
      </div>
      <label>Produto<select name="code">${prods.map(p => `<option value="${esc(p.code)}" ${p.code === m.code ? 'selected' : ''}>${esc(p.name)} (${esc(p.code)})</option>`).join('')}</select></label>
      <label data-for="client">Cliente<select name="client"><option value="">—</option>${clients.map(c => `<option value="${esc(c.code)}" ${c.code === m.client ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <div class="three">
        <label>Quantidade<input type="number" name="qty" value="${m.qty}" step="1" required inputmode="numeric"></label>
        <label data-for="price">PVP (€)<input type="number" name="pvp" value="${m.pvp}" step="0.01" min="0" inputmode="decimal"></label>
        <label data-for="price"><span data-disc-label>Desconto %</span><input type="number" name="disc" value="${Math.round(m.disc * 100)}" step="1" min="0" max="100" inputmode="numeric"></label>
        <label data-for="sale">Comprei com (% desc.)<input type="number" name="buy" value="${m.buy == null ? '' : Math.round(m.buy * 100)}" step="1" min="0" max="100" inputmode="numeric" placeholder="automático"></label>
      </div>
      <label>Notas<input name="notes" value="${esc(m.notes)}"></label>
      <p class="muted small">Registado por ${esc(m.by || '—')}${m.created ? ' em ' + esc(m.created) : ''}</p>
      <div class="actions"><button type="button" class="btn danger" data-del>Apagar</button><span class="grow"></span><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div>
    </form>`, b => {
    const f = $('#f', b);
    const sync = () => { const t = TYPES[f.type.value]; $('[data-for=client]', b).hidden = !t.client; $$('[data-for=price]', b).forEach(x => x.hidden = !t.price); $('[data-for=sale]', b).hidden = f.type.value !== 'Venda'; $('[data-disc-label]', b).textContent = f.type.value === 'Venda' ? 'Desconto à cliente %' : 'Desconto %'; };
    f.type.onchange = sync; sync();
    f.onsubmit = async e => {
      e.preventDefault();
      const t = TYPES[f.type.value];
      if (t.client && !f.client.value) return toast('Escolhe a cliente.', 'err');
      const n = Object.assign({}, m, { type: f.type.value, date: f.date.value, code: f.code.value, client: f.client.value, qty: Number(f.qty.value), pvp: Number(f.pvp.value), disc: (Number(f.disc.value) || 0) / 100, buy: f.type.value === 'Venda' && f.buy.value !== '' ? Number(f.buy.value) / 100 : null, notes: f.notes.value });
      closeModal();
      await run(async () => { const saved = await Store.updateMove(n); S.moves = S.moves.map(x => (x.id === saved.id ? saved : x)); }, 'Movimento guardado');
    };
    $('[data-del]', b).onclick = async () => {
      if (!(await confirmBox('Apagar este movimento? O stock é recalculado.'))) return;
      await run(async () => { await Store.deleteMoves([m.id]); S.moves = S.moves.filter(x => x.id !== m.id); }, 'Movimento apagado');
    };
  });
}

/* -------------------------------- Clientes ------------------------------ */

function clientStats(code) {
  const l = S.moves.filter(m => m.client === code);
  const sales = l.filter(m => m.type === 'Venda');
  return { moves: l, count: new Set(sales.map(m => m.group)).size, units: sales.reduce((a, m) => a + m.qty, 0), total: sales.reduce((a, m) => a + valueOf(m), 0), last: l.map(m => m.date).sort().pop() || '' };
}

function viewClients(v) {
  v.innerHTML = `
    <div class="toolbar"><input type="search" id="cq" placeholder="Procurar cliente…" value="${esc(S.f.cq)}"><button class="btn primary" id="newCli">+ Cliente</button></div>
    <div id="clist"></div>`;
  const draw = () => {
    const list = S.clients.filter(c => !S.f.cq || matches(S.f.cq, c.name, c.code, c.phone, c.email))
      .map(c => Object.assign({ c }, clientStats(c.code))).sort((a, b) => b.last.localeCompare(a.last) || a.c.name.localeCompare(b.c.name, 'pt'));
    $('#clist').innerHTML = list.length ? list.map(x => `<button class="row" data-code="${esc(x.c.code)}">
      <div class="row-main"><span class="name">${esc(x.c.name)}</span><span class="sub">${x.count} compras · ${x.units} produtos${x.last ? ' · última ' + fmtDate(x.last) : ''}${x.c.phone ? ' · ' + esc(x.c.phone) : ''}</span></div>
      <b>${eur(x.total)}</b></button>`).join('') : '<p class="empty">Nenhuma cliente.</p>';
    $$('#clist [data-code]').forEach(b => b.onclick = () => clientModal(b.dataset.code));
  };
  $('#cq').oninput = e => { S.f.cq = e.target.value; draw(); };
  $('#newCli').onclick = () => clientForm(null, c => clientModal(c.code));
  draw();
}

function clientModal(code) {
  const c = client(code); if (!c) return;
  const st = clientStats(code);
  const gs = groupsOf(st.moves);
  openModal(c.name, `
    <div class="pm-head">
      <div>${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a><br>` : ''}${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a><br>` : ''}<span class="muted">${esc(c.code)}</span></div>
      <div class="big-stock">${eur(st.total)}<small>${st.count} compras · ${st.units} produtos</small></div>
    </div>
    ${c.notes ? `<p class="note">${esc(c.notes)}</p>` : ''}
    <div class="quick"><button class="btn primary" data-sale>+ Nova venda</button><button class="btn" data-edit>Editar</button></div>
    <h4>Histórico</h4>
    ${gs.length ? gs.map(groupHtml).join('') : '<p class="muted">Ainda sem compras.</p>'}`, b => {
    $('[data-sale]', b).onclick = () => { closeModal(); S.reg = newReg('Venda'); S.reg.client = code; go('registar'); const rc = $('#rClient'); if (rc) rc.dispatchEvent(new Event('change')); };
    $('[data-edit]', b).onclick = () => clientForm(c, x => clientModal(x.code));
    bindGroupClicks(b);
  });
}

function nextClientCode() {
  const n = S.clients.map(c => +(c.code.match(/^C(\d+)$/) || [])[1] || 0);
  return 'C' + String(Math.max(0, ...n) + 1).padStart(3, '0');
}

function clientForm(c, after) {
  const isNew = !c;
  c = c || { code: nextClientCode(), name: '', phone: '', email: '', notes: '' };
  openModal(isNew ? 'Nova cliente' : 'Editar cliente', `
    <form id="f" class="form">
      <label>Nome<input name="name" value="${esc(c.name)}" required></label>
      <div class="two">
        <label>Telefone<input name="phone" type="tel" value="${esc(c.phone)}" inputmode="tel"></label>
        <label>Email<input name="email" type="email" value="${esc(c.email)}"></label>
      </div>
      <label>Notas<textarea name="notes" rows="3" placeholder="tom de pele, preferências, aniversário…">${esc(c.notes)}</textarea></label>
      <p class="muted small">Código ${esc(c.code)}</p>
      <div class="actions">${isNew ? '' : '<button type="button" class="btn danger" data-del>Apagar</button>'}<span class="grow"></span><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Guardar</button></div>
    </form>`, b => {
    const f = $('#f', b);
    f.onsubmit = async e => {
      e.preventDefault();
      const nc = normClient({ code: c.code, name: f.name.value, phone: f.phone.value, email: f.email.value, notes: f.notes.value });
      if (S.clients.some(x => x.code !== nc.code && fold(x.name) === fold(nc.name))) return toast('Já existe uma cliente com esse nome.', 'err');
      closeModal();
      await run(async () => {
        await Store.saveClient(nc, isNew);
        if (isNew) S.clients.push(nc); else S.clients = S.clients.map(x => (x.code === nc.code ? nc : x));
      }, isNew ? 'Cliente criada' : 'Cliente guardada');
      if (after) after(nc);
    };
    const del = $('[data-del]', b);
    if (del) del.onclick = async () => {
      if (S.moves.some(m => m.client === c.code)) return toast('Esta cliente tem movimentos registados e não pode ser apagada.', 'err');
      if (!(await confirmBox(`Apagar a cliente "${c.name}"?`))) return;
      await run(async () => { await Store.deleteClient(c.code); S.clients = S.clients.filter(x => x.code !== c.code); }, 'Cliente apagada');
    };
  });
}

/* ------------------------------ Definições ------------------------------ */

function viewSettings(v) {
  const g = Store.mode === 'google';
  v.innerHTML = `
    <section class="card">
      <h3>Onde estão os dados</h3>
      ${g ? `<p>Ligado ao Google Sheets como <b>${esc(G.user ? G.user.email : '')}</b>.<br>Folha: <a href="${esc(G.url)}" target="_blank" rel="noopener">${esc(G.title || 'abrir')}</a></p>
        <div class="actions left">
          <button class="btn" id="gShare">Partilhar com outra pessoa</button>
          <button class="btn" id="gOpen">Abrir outra folha</button>
          <button class="btn" id="toLocal">Voltar ao modo local</button>
          <button class="btn danger" id="gOut">Sair da conta Google</button>
        </div>`
      : !window.SEED && gConfigured()
      // versão publicada (sem os dados do Excel): o caminho normal é abrir a folha partilhada
      ? `<p>Entra com a tua conta Google e escolhe a folha <b>Stock MK</b> (a tua ou a que partilharam contigo).</p>
        <div class="actions left"><button class="btn primary" id="gExisting">Entrar e abrir folha existente</button><button class="btn" id="gNew">Criar folha nova (vazia)</button></div>`
      : `<p><b>Modo local:</b> os dados ficam só neste browser, neste computador. Serve para testar à vontade: podes repor os dados do Excel quando quiseres.</p>
        <label>O teu nome (aparece em "Registado por")<input id="localUser" value="${esc(localStorage.getItem('mk_local_user') || '')}" placeholder="Eu"></label>
        <div class="actions left"><button class="btn danger" id="reset">Repor dados do Excel</button></div>
        <hr>
        <h3>Google Sheets</h3>
        ${gConfigured()
          ? `<p>Para usar a sério e partilhar com outras pessoas, liga a app a uma folha do Google Sheets.</p>
             <div class="actions left"><button class="btn primary" id="gNew">Entrar e criar folha com estes dados</button><button class="btn" id="gExisting">Entrar e abrir folha existente</button></div>`
          : `<p class="muted">Ainda não configurado: falta preencher o <code>config.js</code> com as credenciais do projeto Google Cloud (ver README.md).</p>`}`}
    </section>
    <section class="card">
      <h3>Cálculo do lucro</h3>
      <label>Custo de compra (% do PVP)<input type="number" id="costPct" min="0" max="100" step="1" value="${esc(S.config.costPct)}" inputmode="numeric"><small>O lucro usa o custo real das encomendas de cada produto. Esta percentagem só se usa quando o produto vendido não tem encomenda registada. Por omissão 50% (desconto de consultora).</small></label>
    </section>
    <section class="card">
      <h3>Exportar</h3>
      <p class="muted">Descarrega um Excel com o stock atual, os movimentos e as clientes.</p>
      <div class="actions left"><button class="btn" id="export">Exportar para Excel</button></div>
    </section>
    <p class="muted small center">${S.products.length} produtos · ${S.clients.length} clientes · ${S.moves.length} movimentos</p>`;

  const on = (id, fn) => { const el = $('#' + id, v); if (el) el.onclick = fn; };
  const lu = $('#localUser', v);
  if (lu) lu.onchange = () => { try { localStorage.setItem('mk_local_user', lu.value.trim()); } catch (e) {} toast('Nome guardado', 'ok'); };
  $('#costPct', v).onchange = async e => {
    const val = Math.min(100, Math.max(0, Number(e.target.value) || 0));
    await run(async () => { await Store.setConfig('costPct', val); S.config.costPct = val; recompute(); }, 'Guardado');
  };
  on('reset', async () => {
    if (!(await confirmBox('Apagar tudo o que fizeste no modo local e voltar aos dados do Excel?', 'Repor'))) return;
    await run(async () => { await Local.reset(); Object.assign(S, await Store.load()); }, 'Dados do Excel repostos');
  });
  on('export', exportXlsx);
  on('gNew', () => connectGoogle('new'));
  on('gExisting', () => connectGoogle('existing'));
  on('gOpen', () => connectGoogle('existing'));
  on('toLocal', async () => { Store.use('local'); await reload(); toast('Modo local'); });
  on('gOut', async () => { if (!(await confirmBox('Sair da conta Google? A folha continua no teu Google Drive.', 'Sair'))) return; gSignOut(); Store.use('local'); await reload(); });
  on('gShare', () => {
    openModal('Partilhar folha', `<form id="f" class="form"><p>A pessoa recebe um email da Google e passa a poder editar. Depois abre a app, entra com a conta dela e escolhe "Abrir folha existente".</p>
      <label>Email Google<input type="email" name="email" required></label>
      <div class="actions"><button type="button" class="btn" data-close>Cancelar</button><button class="btn primary">Partilhar</button></div></form>`, b => {
      $('#f', b).onsubmit = async e => { e.preventDefault(); const email = e.target.email.value.trim(); closeModal(); await run(() => GoogleBackend.share(email), 'Partilhado com ' + email); };
    });
  });
}

async function connectGoogle(how) {
  $('#busy').hidden = false;
  try {
    if (!gHasToken()) await gSignIn();
    if (how === 'new') {
      const data = { products: S.products, clients: S.clients, moves: S.moves, config: S.config };
      await GoogleBackend.create('Stock MK', data);
    } else {
      $('#busy').hidden = true;
      const f = await pickSpreadsheet();
      if (!f) return;
      $('#busy').hidden = false;
      await GoogleBackend.open(f.id);
    }
    Store.use('google');
    await reload();
    toast(how === 'new' ? 'Folha criada no teu Google Drive' : 'Folha aberta', 'ok');
  } catch (e) { console.error(e); toast(e.message || String(e), 'err'); }
  finally { $('#busy').hidden = true; }
}

function askLogin() {
  openModal('Entrar outra vez', `<p>A sessão Google expirou (dura cerca de 1 hora). Entra outra vez para continuar.</p><div class="actions"><button class="btn primary" id="relog">Entrar com Google</button></div>`, b => {
    $('#relog', b).onclick = async () => { try { await gSignIn(); closeModal(); await reload(); } catch (e) { toast(e.message, 'err'); } };
  });
}

/* -------------------------------- Exportar ------------------------------ */

async function exportXlsx() {
  $('#busy').hidden = false;
  try {
    await loadScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const wb = XLSX.utils.book_new();
    const prod = S.products.map(p => ({ Código: p.code, Categoria: p.cat, Linha: p.line, Nome: p.name, PVP: p.pvp, Stock: stockOf(p.code), 'Stock mínimo': p.min, Ativo: p.active ? 'Sim' : 'Não', Notas: p.notes }));
    const mov = [...S.moves].sort((a, b) => a.date.localeCompare(b.date)).map(m => ({ Data: m.date, Tipo: TYPES[m.type].label, Código: m.code, Produto: pName(m.code), Cliente: cName(m.client), Quantidade: m.qty, PVP: m.pvp, Desconto: m.disc, 'Desc. compra': m.buy == null ? '' : m.buy, Valor: valueOf(m), 'Lucro est.': marginOfMove(m), 'Efeito no stock': effectOf(m), Notas: m.notes, 'Registado por': m.by }));
    const cli = S.clients.map(c => { const s = clientStats(c.code); return { Código: c.code, Nome: c.name, Telefone: c.phone, Email: c.email, Compras: s.count, 'Total gasto': round2(s.total), 'Última compra': s.last, Notas: c.notes }; });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(prod), 'Produtos');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mov), 'Movimentos');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cli), 'Clientes');
    XLSX.writeFile(wb, `Stock MK ${todayYmd()}.xlsx`);
  } catch (e) { toast(e.message || String(e), 'err'); }
  finally { $('#busy').hidden = true; }
}

/* --------------------------------- Arranque ----------------------------- */

async function reload() {
  const d = await Store.load();
  S.products = d.products; S.clients = d.clients; S.moves = d.moves; S.config = Object.assign({ costPct: 50 }, d.config);
  S.loadedAt = Date.now();
  recompute(); render();
}

$('#btnRefresh').onclick = () => run(reload, 'Atualizado');
// Com várias pessoas na mesma folha: ao voltar à app, relê os dados.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Store.mode === 'google' && gHasToken() && Date.now() - S.loadedAt > 30000 && $('#modal').hidden && !(S.tab === 'registar' && S.reg && S.reg.lines.length)) reload().catch(() => {});
});

(async function start() {
  try {
    if (Store.savedMode() === 'google' && gConfigured() && GoogleBackend.savedSheet()) {
      try {
        await gInit();
        if (!gHasToken()) throw new AuthError();
        Store.use('google');
        await GoogleBackend.open(GoogleBackend.savedSheet());
      } catch (e) {
        Store.use('google');
        $('#view').innerHTML = `<section class="card center"><h3>Bem-vinda de volta</h3><p>Entra com a tua conta Google para abrir a folha do stock.</p><div class="actions center"><button class="btn primary" id="login">Entrar com Google</button><button class="btn" id="goLocal">Usar modo local</button></div></section>`;
        $('#login').onclick = async () => { try { await gSignIn(); await GoogleBackend.open(GoogleBackend.savedSheet()); await reload(); } catch (err) { toast(err.message, 'err'); } };
        $('#goLocal').onclick = async () => { Store.use('local'); await reload(); };
        $('#modeBadge').textContent = 'Google Sheets';
        return;
      }
    } else {
      Store.use('local');
      if (!window.SEED && gConfigured()) S.tab = 'mais'; // site publicado, 1.ª vez: ir direto a "Entrar"
    }
    await reload();
  } catch (e) {
    console.error(e);
    $('#view').innerHTML = `<section class="card"><h3>Não foi possível abrir os dados</h3><p>${esc(e.message || e)}</p></section>`;
  }
})();
