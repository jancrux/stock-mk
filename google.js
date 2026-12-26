/* ==========================================================================
   Google: login (Google Identity Services), Sheets API (base de dados),
   Drive API (partilhar) e Google Picker (escolher a folha).
   Âmbito drive.file: a app só vê as folhas que ela criou ou que foram
   escolhidas no Picker — nunca o resto do Drive.
   ========================================================================== */

const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email profile';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

const TABS = {
  Produtos: ['Código', 'Categoria', 'Linha', 'Nome', 'PVP', 'Stock mínimo', 'Ativo', 'Notas', 'Atualizado em', 'Stock'],
  Movimentos: ['ID', 'Grupo', 'Data', 'Tipo', 'Código', 'Produto', 'Cliente', 'Quantidade', 'PVP', 'Desconto', 'Valor', 'Efeito no stock', 'Notas', 'Registado por', 'Criado em', 'Desc. compra'],
  Clientes: ['Código', 'Nome', 'Telefone', 'Email', 'Notas', 'Atualizado em'],
  Config: ['Chave', 'Valor'],
};
/* Stock por produto, calculado na própria folha (para quem abre o Google Sheets). */
const STOCK_FORMULA = '={"Stock";ARRAYFORMULA(IF(A2:A="",,SUMIF(Movimentos!E2:E,A2:A,Movimentos!L2:L)))}';

class AuthError extends Error { constructor() { super('Sessão Google expirada — entra outra vez.'); this.name = 'AuthError'; } }

const G = { token: null, exp: 0, client: null, user: null, sheetId: null, tabIds: {}, title: '', url: '' };
const gConfigured = () => !!(window.CONFIG && CONFIG.CLIENT_ID);

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error('Sem ligação à internet'));
    document.head.appendChild(s);
  });
}

/* ------------------------------- Login ---------------------------------- */

async function gInit() {
  if (G.client) return;
  await loadScript('https://accounts.google.com/gsi/client');
  G.client = google.accounts.oauth2.initTokenClient({ client_id: CONFIG.CLIENT_ID, scope: SCOPES, callback: () => {} });
  try {
    const saved = JSON.parse(localStorage.getItem('mk_g_token') || 'null');
    if (saved && saved.exp > Date.now()) { G.token = saved.token; G.exp = saved.exp; }
    G.user = JSON.parse(localStorage.getItem('mk_g_user') || 'null');
  } catch (e) { /* armazenamento indisponível */ }
}

const gHasToken = () => !!G.token && Date.now() < G.exp;

/** Abre o popup da Google. Tem de ser chamado a partir de um clique. */
async function gSignIn() {
  await gInit();
  await new Promise((resolve, reject) => {
    G.client.callback = resp => {
      if (resp.error) return reject(new Error(resp.error_description || resp.error));
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, 'https://www.googleapis.com/auth/drive.file')) {
        return reject(new Error('É preciso autorizar o acesso às folhas da app (Google Drive).'));
      }
      G.token = resp.access_token;
      G.exp = Date.now() + (Number(resp.expires_in) - 120) * 1000;
      try { localStorage.setItem('mk_g_token', JSON.stringify({ token: G.token, exp: G.exp })); } catch (e) {}
      resolve();
    };
    G.client.error_callback = err => reject(new Error(err && err.type === 'popup_closed' ? 'Login cancelado' : 'Não foi possível abrir o login (popup bloqueado?)'));
    const hint = G.user && G.user.email;
    G.client.requestAccessToken(hint ? { prompt: '', hint } : { prompt: 'select_account' });
  });
  const u = await api('https://www.googleapis.com/oauth2/v3/userinfo');
  G.user = { email: u.email, name: u.given_name || u.name || u.email.split('@')[0] };
  try { localStorage.setItem('mk_g_user', JSON.stringify(G.user)); } catch (e) {}
  return G.user;
}

function gSignOut() {
  if (G.token && window.google && google.accounts) google.accounts.oauth2.revoke(G.token, () => {});
  G.token = null; G.user = null; G.sheetId = null;
  ['mk_g_token', 'mk_g_user', 'mk_sheet'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
}

async function api(url, opts = {}) {
  if (!gHasToken()) throw new AuthError();
  const r = await fetch(url, {
    method: opts.method || 'GET',
    headers: Object.assign({ Authorization: 'Bearer ' + G.token }, opts.body ? { 'Content-Type': 'application/json' } : {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401) { G.token = null; try { localStorage.removeItem('mk_g_token'); } catch (e) {} throw new AuthError(); }
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).error.message; } catch (e) {}
    if (r.status === 404 || r.status === 403) msg = 'Sem acesso à folha (' + msg + ')';
    throw new Error(msg);
  }
  return r.status === 204 ? null : r.json();
}

/* ------------------------------- Picker --------------------------------- */

async function pickSpreadsheet() {
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise(r => gapi.load('picker', r));
  return new Promise(resolve => {
    const P = google.picker;
    new P.PickerBuilder()
      .setOAuthToken(G.token).setDeveloperKey(CONFIG.API_KEY).setAppId(CONFIG.APP_ID)
      .setLocale('pt-PT').setTitle('Escolhe a folha do Stock MK')
      .addView(new P.DocsView(P.ViewId.SPREADSHEETS).setMode(P.DocsViewMode.LIST))
      .addView(new P.DocsView(P.ViewId.SPREADSHEETS).setOwnedByMe(false).setMode(P.DocsViewMode.LIST))
      .setCallback(d => {
        if (d.action === P.Action.PICKED) resolve({ id: d.docs[0].id, name: d.docs[0].name });
        else if (d.action === P.Action.CANCEL) resolve(null);
      })
      .build().setVisible(true);
  });
}

/* ----------------------------- Conversões ------------------------------- */

/** Texto livre entra sempre como texto (o apóstrofo não fica visível). */
const txt = s => "'" + String(s ?? '');
const pad2 = n => String(n).padStart(2, '0');
function serialToYmd(v) {
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
  const s = String(v || '');
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  return '';
}
const isTrue = v => v === true || String(v).toUpperCase() === 'TRUE';

const productRow = p => [txt(p.code), txt(p.cat), txt(p.line), txt(p.name), p.pvp, p.min || 0, !!p.active, txt(p.notes), stamp()];
const clientRow = c => [txt(c.code), txt(c.name), txt(c.phone), txt(c.email), txt(c.notes), stamp()];
function moveRow(m, products) {
  const p = products.find(x => x.code === m.code);
  return [m.id, m.group, m.date, m.type, txt(m.code), txt(p ? p.name : ''), txt(m.client), m.qty, m.pvp, m.disc, valueOf(m), effectOf(m), txt(m.notes), txt(m.by), m.created, m.buy == null ? '' : m.buy];
}
const rowToProduct = x => normProduct({ code: x[0], cat: x[1], line: x[2], name: x[3], pvp: x[4], min: x[5], active: x[6] === '' || x[6] == null ? true : isTrue(x[6]), notes: x[7] });
const rowToClient = x => normClient({ code: x[0], name: x[1], phone: x[2], email: x[3], notes: x[4] });
const rowToMove = x => normMove({ id: String(x[0]), group: String(x[1] || x[0]), date: serialToYmd(x[2]), type: String(x[3] || ''), code: x[4], client: x[6], qty: x[7], pvp: x[8], disc: x[9], notes: x[12], by: x[13], created: String(x[14] || ''), buy: x[15] });

/* ------------------------------ Motor Google ----------------------------- */

const GoogleBackend = {
  name: 'google',
  products: [],
  setSheet(id) { G.sheetId = id; try { localStorage.setItem('mk_sheet', id); } catch (e) {} },
  savedSheet() { try { return localStorage.getItem('mk_sheet'); } catch (e) { return null; } },

  /** Cria uma folha nova com os separadores e copia para lá os dados indicados. */
  async create(title, data) {
    const sheets = Object.keys(TABS).map(name => ({
      properties: { title: name, gridProperties: { frozenRowCount: 1 } },
      data: [{ startRow: 0, startColumn: 0, rowData: [{ values: TABS[name].map(h => ({ userEnteredValue: { stringValue: h }, userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: .99, green: .9, blue: .93 } } })) }] }],
    }));
    const ss = await api(SHEETS_API, { method: 'POST', body: { properties: { title, locale: 'pt_PT', timeZone: 'Europe/Lisbon' }, sheets } });
    await this.open(ss.spreadsheetId);
    this.products = data.products;
    await this.append('Produtos', data.products.map(productRow));
    await this.append('Clientes', data.clients.map(clientRow));
    for (let i = 0; i < data.moves.length; i += 1000) await this.append('Movimentos', data.moves.slice(i, i + 1000).map(m => moveRow(m, data.products)));
    await this.append('Config', Object.entries(data.config || {}).map(([k, v]) => [txt(k), txt(v)]));
    return ss.spreadsheetId;
  },

  /** Abre a folha e cria os separadores que faltarem. */
  async open(id) {
    const meta = await api(`${SHEETS_API}/${id}?fields=spreadsheetUrl,properties.title,sheets.properties(sheetId,title)`);
    G.sheetId = id; G.title = meta.properties.title; G.url = meta.spreadsheetUrl; G.tabIds = {};
    meta.sheets.forEach(s => G.tabIds[s.properties.title] = s.properties.sheetId);
    const missing = Object.keys(TABS).filter(t => !(t in G.tabIds));
    if (missing.length) {
      const r = await api(`${SHEETS_API}/${id}:batchUpdate`, { method: 'POST', body: { requests: missing.map(t => ({ addSheet: { properties: { title: t, gridProperties: { frozenRowCount: 1 } } } })) } });
      r.replies.forEach(rep => G.tabIds[rep.addSheet.properties.title] = rep.addSheet.properties.sheetId);
      for (const t of missing) await this.setRow(t, 1, TABS[t]);
    }
    await this.formatTabs();
    this.setSheet(id);
    return { title: G.title, url: G.url };
  },

  async formatTabs() {
    const col = (tab, c, pattern, type) => ({ repeatCell: { range: { sheetId: G.tabIds[tab], startRowIndex: 1, startColumnIndex: c, endColumnIndex: c + 1 }, cell: { userEnteredFormat: { numberFormat: { type, pattern } } }, fields: 'userEnteredFormat.numberFormat' } });
    await api(`${SHEETS_API}/${G.sheetId}:batchUpdate`, { method: 'POST', body: { requests: [
      col('Produtos', 4, '#,##0.00 €', 'CURRENCY'),
      col('Movimentos', 2, 'dd/mm/yyyy', 'DATE'), col('Movimentos', 8, '#,##0.00 €', 'CURRENCY'), col('Movimentos', 9, '0%', 'PERCENT'), col('Movimentos', 10, '#,##0.00 €', 'CURRENCY'), col('Movimentos', 15, '0%', 'PERCENT'),
    ] } });
    await api(`${SHEETS_API}/${G.sheetId}/values/${encodeURIComponent('Produtos!J1')}?valueInputOption=USER_ENTERED`, { method: 'PUT', body: { values: [[STOCK_FORMULA]] } });
    // coluna acrescentada depois (folhas antigas não a têm): cabeçalho em P1
    await this.setRow('Movimentos', 1, [TABS.Movimentos[15]], 'P');
  },

  async load() {
    if (!G.sheetId) throw new Error('Nenhuma folha escolhida');
    const ranges = ['Produtos!A2:I', 'Clientes!A2:F', 'Movimentos!A2:P', 'Config!A2:B'].map(r => 'ranges=' + encodeURIComponent(r)).join('&');
    const r = await api(`${SHEETS_API}/${G.sheetId}/values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
    const [p, c, m, cfg] = r.valueRanges.map(v => v.values || []);
    const config = { costPct: 50 };
    cfg.forEach(x => { if (x[0]) config[String(x[0])] = isNaN(Number(x[1])) ? String(x[1] ?? '') : Number(x[1]); });
    this.products = p.filter(x => x[0]).map(rowToProduct);
    return { products: this.products, clients: c.filter(x => x[0]).map(rowToClient), moves: m.filter(x => x[0]).map(rowToMove), config };
  },

  async append(tab, rows) {
    if (!rows.length) return;
    await api(`${SHEETS_API}/${G.sheetId}/values/${encodeURIComponent(tab + '!A1')}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { method: 'POST', body: { values: rows } });
  },
  async setRow(tab, row, values, startCol = 'A') {
    await api(`${SHEETS_API}/${G.sheetId}/values/${encodeURIComponent(`${tab}!${startCol}${row}`)}?valueInputOption=USER_ENTERED`, { method: 'PUT', body: { values: [values] } });
  },
  /** Linhas (1-based) onde a coluna A tem estes valores — relido sempre, porque outra pessoa pode ter mudado a folha. */
  async rowsOf(tab, keys) {
    const r = await api(`${SHEETS_API}/${G.sheetId}/values/${encodeURIComponent(tab + '!A:A')}`);
    const want = new Set(keys.map(String));
    const rows = [];
    (r.values || []).forEach((v, i) => { if (i > 0 && want.has(String(v[0]))) rows.push(i + 1); });
    return rows;
  },
  async rowOf(tab, key) {
    const [row] = await this.rowsOf(tab, [key]);
    if (!row) throw new Error('Registo não encontrado (talvez outra pessoa o tenha apagado). Atualiza a app.');
    return row;
  },
  async deleteRows(tab, rows) {
    if (!rows.length) return;
    const requests = [...rows].sort((a, b) => b - a).map(r => ({ deleteDimension: { range: { sheetId: G.tabIds[tab], dimension: 'ROWS', startIndex: r - 1, endIndex: r } } }));
    await api(`${SHEETS_API}/${G.sheetId}:batchUpdate`, { method: 'POST', body: { requests } });
  },

  async saveProduct(p, isNew) {
    if (isNew) {
      if ((await this.rowsOf('Produtos', [p.code])).length) throw new Error('Já existe um produto com o código ' + p.code);
      await this.append('Produtos', [productRow(p)]);
      this.products.push(p);
    } else {
      await this.setRow('Produtos', await this.rowOf('Produtos', p.code), productRow(p));
      this.products = this.products.map(x => (x.code === p.code ? p : x));
    }
  },
  async deleteProduct(code) { await this.deleteRows('Produtos', [await this.rowOf('Produtos', code)]); },
  async saveClient(c, isNew) {
    if (isNew) {
      if ((await this.rowsOf('Clientes', [c.code])).length) throw new Error('Já existe uma cliente com o código ' + c.code + '. Atualiza a app e tenta outra vez.');
      await this.append('Clientes', [clientRow(c)]);
    } else await this.setRow('Clientes', await this.rowOf('Clientes', c.code), clientRow(c));
  },
  async deleteClient(code) { await this.deleteRows('Clientes', [await this.rowOf('Clientes', code)]); },
  async addMoves(list) { await this.append('Movimentos', list.map(m => moveRow(m, this.products))); },
  async updateMove(m) { await this.setRow('Movimentos', await this.rowOf('Movimentos', m.id), moveRow(m, this.products)); },
  async deleteMoves(ids) { await this.deleteRows('Movimentos', await this.rowsOf('Movimentos', ids)); },
  async setConfig(k, v) {
    const [row] = await this.rowsOf('Config', [k]);
    if (row) await this.setRow('Config', row, [txt(k), txt(v)]); else await this.append('Config', [[txt(k), txt(v)]]);
  },

  async share(email) {
    await api(`https://www.googleapis.com/drive/v3/files/${G.sheetId}/permissions?sendNotificationEmail=true&emailMessage=${encodeURIComponent('Partilhei contigo a folha do Stock MK. Abre a app, entra com a tua conta Google e escolhe "Abrir folha existente".')}`, {
      method: 'POST', body: { type: 'user', role: 'writer', emailAddress: email },
    });
  },
};
