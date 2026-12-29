const SESSION_TOKEN_KEY = 'mc_session_token';
const API_URL_STORAGE_KEY = 'mc_api_url';
const SUPABASE_URL_KEY = 'mc_supabase_url';
const SUPABASE_ANON_KEY = 'mc_supabase_anon_key';

const DEFAULT_SUPABASE_URL = 'https://wumjkhydaddkxwnjqztt.supabase.co';
const DEFAULT_SUPABASE_PUBLIC_KEY = 'sb_publishable_cCEfWAZSGxtanssTq9fKHQ_foVhceG9';

// Em protótipo GitHub Pages sem Supabase, mantemos desativado por padrão
const FORCE_LOCAL_PROTOTYPE = true;

const SUPABASE_CONFIG = {
  url: (localStorage.getItem(SUPABASE_URL_KEY) || window.__MC_SUPABASE_URL__ || DEFAULT_SUPABASE_URL).trim(),
  anonKey: (localStorage.getItem(SUPABASE_ANON_KEY) || window.__MC_SUPABASE_ANON_KEY__ || DEFAULT_SUPABASE_PUBLIC_KEY).trim()
};

let syncManager = null;
let estadoSessaoSupabase = {
  autenticado: false,
  modo: 'none', // 'local_proto' | 'online' | 'offline_cache' | 'none'
  userId: null,
  email: null,
  roleView: 'operador' // 'operador' | 'dono'
};

let dashEstado = {
  filtroKpi: 'TODOS',
  tipoGrafico: 'carteira',
  alertaFiltro: 'TODOS',
  alertaBusca: ''
};

let estadoLicencaAtual = null;

function isLocalProtoAtivo() {
  return Boolean(FORCE_LOCAL_PROTOTYPE && window.LocalProtoDB);
}

function isAppCapacitor() {
  return Boolean(
    window.Capacitor &&
    typeof window.Capacitor.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform()
  );
}

function resolverApiBase() {
  if (isAppCapacitor()) {
    const configurada = (localStorage.getItem(API_URL_STORAGE_KEY) || '').trim();
    return configurada.replace(/\/+$/, '');
  }
  return '';
}

let API = resolverApiBase();

function obterTokenSessao() {
  return sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
}

function guardarTokenSessao(token) {
  if (token) sessionStorage.setItem(SESSION_TOKEN_KEY, token);
  else sessionStorage.removeItem(SESSION_TOKEN_KEY);
}

function mostrarMensagem(texto, tipo = 'ok') {
  const el = document.getElementById('status-msg');
  if (!el) return;
  el.textContent = texto;
  el.className = `status-msg ${tipo}`;
  clearTimeout(window._msgTimer);
  window._msgTimer = setTimeout(() => {
    el.className = 'status-msg hidden';
  }, 4500);
}

function fmtMoeda(val) {
  return Number(val || 0).toLocaleString('pt-MZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function temSupabaseConfigurado() {
  return !FORCE_LOCAL_PROTOTYPE && Boolean(SUPABASE_CONFIG.url && SUPABASE_CONFIG.anonKey && window.SupabaseSyncManager);
}

function obterEstadoDados() {
  if (isLocalProtoAtivo()) {
    const st = window.LocalProtoDB.getState();
    return {
      clientes: st.clientes || [],
      emprestimos: st.emprestimos || [],
      pagamentos: st.pagamentos || [],
      filaCount: 0
    };
  }
  const cache = syncManager ? syncManager.getCache() : { clientes: [], emprestimos: [], pagamentos: [] };
  return {
    clientes: cache.clientes || [],
    emprestimos: cache.emprestimos || [],
    pagamentos: cache.pagamentos || [],
    filaCount: syncManager ? syncManager.getQueue().length : 0
  };
}

function aplicarRestricoesModoDono() {
  const isDono = estadoSessaoSupabase.roleView === 'dono';
  const idsBloqueados = [
    'btn-toggle-cliente',
    'btn-toggle-proposta',
    'form-cliente',
    'form-proposta',
    'btn-ler-ocr',
    'btn-gerar-backup',
    'qa-novo-cliente',
    'qa-nova-proposta'
  ];
  idsBloqueados.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.toggle('disabled-dono', isDono);
      if ('disabled' in el) el.disabled = isDono;
    }
  });
}

function atualizarBadgeModoOperacao() {
  const badge = document.getElementById('modo-operacao-badge');
  const papelTxt = estadoSessaoSupabase.roleView === 'dono' ? 'Dono (Consulta)' : 'Operador';
  const modoTxt = isLocalProtoAtivo() ? 'Local (GitHub)' : (navigator.onLine ? 'Online' : 'Offline');
  if (badge) {
    badge.textContent = `${papelTxt} • ${modoTxt}`;
    badge.classList.toggle('is-online', isLocalProtoAtivo() || navigator.onLine);
    badge.classList.toggle('is-offline', !isLocalProtoAtivo() && !navigator.onLine);
  }
  aplicarRestricoesModoDono();
}

function limparDadosVisiveis() {
  ['dashboard-cards', 'tabela-clientes', 'tabela-emprestimos', 'tabela-devedores',
    'tabela-caixa-metodos', 'tabela-alertas-vencimento', 'dash-chart-container'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });
  const idEl = document.getElementById('lic-id-texto');
  if (idEl) idEl.textContent = '---';
  const diasEl = document.getElementById('lic-dias-texto');
  if (diasEl) diasEl.textContent = '0 dias';
}

function atualizarUIlicenca(lic) {
  if (!lic) return;
  estadoLicencaAtual = lic;
  const idEl = document.getElementById('lic-id-texto');
  const diasEl = document.getElementById('lic-dias-texto');
  if (idEl) idEl.textContent = lic.instancia_id || 'MC-LOCAL-PROTO';
  if (diasEl) {
    diasEl.textContent = lic.ativa !== false
      ? `${lic.diasRestantes ?? 30} dia(s) restante(s)`
      : 'Expirado (230 MT)';
  }
}

function mostrarPortalAuth(aba = 'login', feedbackTexto = '') {
  const gate = document.getElementById('auth-gate');
  if (gate) gate.classList.remove('hidden');

  document.querySelectorAll('.auth-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.auth === aba);
  });

  document.getElementById('form-login')?.classList.toggle('hidden', aba !== 'login');
  document.getElementById('form-cadastro-conta')?.classList.toggle('hidden', aba !== 'cadastro');
  document.getElementById('form-recuperar-senha')?.classList.toggle('hidden', aba !== 'recuperar');

  const fb = document.getElementById('auth-feedback');
  if (fb) fb.textContent = feedbackTexto || '';
}

function esconderPortalAuth() {
  document.getElementById('auth-gate')?.classList.add('hidden');
}

async function inicializarSupabaseSync() {
  if (!temSupabaseConfigurado()) return null;
  if (!syncManager) {
    syncManager = new window.SupabaseSyncManager({
      supabaseUrl: SUPABASE_CONFIG.url,
      supabaseAnonKey: SUPABASE_CONFIG.anonKey
    });
    await syncManager.init();
  }
  return syncManager;
}

async function terminarSessao() {
  if (isLocalProtoAtivo()) {
    window.LocalProtoDB.logoutLocal();
  } else if (syncManager) {
    await syncManager.logout().catch(() => {});
  }

  guardarTokenSessao('');
  estadoLicencaAtual = null;
  estadoSessaoSupabase = { autenticado: false, modo: 'none', userId: null, email: null, roleView: 'operador' };
  limparDadosVisiveis();
  mostrarPortalAuth('login', 'Sessão terminada.');
  mostrarMensagem('Sessão terminada com sucesso!');
}

function abrirModalLicenca() {
  const lic = estadoLicencaAtual || {};
  const idEl = document.getElementById('modal-lic-id');
  const inputChave = document.getElementById('input-chave-licenca');
  const modal = document.getElementById('modal-licenca');
  if (idEl) idEl.textContent = lic.instancia_id || 'MC-LOCAL-PROTO';
  if (inputChave) inputChave.value = '';
  if (modal) {
    modal.classList.remove('hidden');
    modal.setAttribute('aria-hidden', 'false');
    setTimeout(() => inputChave?.focus(), 50);
  }
}

function fecharModalLicenca() {
  const modal = document.getElementById('modal-licenca');
  if (modal) {
    modal.classList.add('hidden');
    modal.setAttribute('aria-hidden', 'true');
  }
}

document.getElementById('btn-cancelar-licenca')?.addEventListener('click', fecharModalLicenca);
document.getElementById('btn-ativar-chave')?.addEventListener('click', abrirModalLicenca);
document.getElementById('btn-terminar-sessao')?.addEventListener('click', terminarSessao);

document.getElementById('form-modal-licenca')?.addEventListener('submit', e => {
  e.preventDefault();
  const chave = (document.getElementById('input-chave-licenca')?.value || '').trim();
  if (!chave) return;
  fecharModalLicenca();
  atualizarUIlicenca({ instancia_id: 'MC-LOCAL-PROTO', ativa: true, diasRestantes: 30 });
  mostrarMensagem(`Chave "${chave}" registada no protótipo local (+30 dias).`);
});

document.getElementById('btn-expirar-teste')?.addEventListener('click', () => {
  atualizarUIlicenca({ instancia_id: 'MC-LOCAL-PROTO', ativa: false, diasRestantes: 0 });
  abrirModalLicenca();
});

// Auth tabs & forms
document.querySelectorAll('.auth-tab-btn').forEach(btn => {
  btn.addEventListener('click', () => mostrarPortalAuth(btn.dataset.auth, ''));
});

document.getElementById('form-login')?.addEventListener('submit', async e => {
  e.preventDefault();
  const email = (document.getElementById('login-email')?.value || '').trim();
  const roleView = document.getElementById('login-role-view')?.value || 'operador';

  if (isLocalProtoAtivo()) {
    const sessao = window.LocalProtoDB.loginLocal({ email, roleView });
    estadoSessaoSupabase = {
      autenticado: true,
      modo: 'local_proto',
      userId: 'local-proto',
      email: sessao.email,
      roleView: sessao.roleView
    };
    guardarTokenSessao('local-proto-session');
    atualizarUIlicenca(window.LocalProtoDB.getState().licenca);
    atualizarBadgeModoOperacao();
    esconderPortalAuth();
    mostrarMensagem(`Sessão local iniciada (${roleView === 'dono' ? 'Modo Dono' : 'Modo Operador'}).`);
    carregarDashboard();
    carregarClientes();
    carregarEmprestimos();
    return;
  }

  const senha = document.getElementById('login-senha')?.value || '';
  await inicializarSupabaseSync();
  if (syncManager) {
    const res = await syncManager.loginOnline(email, senha, roleView);
    if (!res.ok) return mostrarMensagem(res.error || 'Erro no login.', 'err');
    estadoSessaoSupabase = { autenticado: true, modo: 'online', userId: res.userId, email: res.email, roleView: res.roleView };
    guardarTokenSessao('supabase-session');
    esconderPortalAuth();
    carregarDashboard();
  }
});

document.getElementById('form-cadastro-conta')?.addEventListener('submit', e => {
  e.preventDefault();
  const email = (document.getElementById('cad-email')?.value || '').trim();
  const nomeMc = (document.getElementById('cad-nome-mc')?.value || '').trim();
  if (isLocalProtoAtivo()) {
    const st = window.LocalProtoDB.getState();
    st.licenca = { instancia_id: 'MC-LOCAL-PROTO', ativa: true, diasRestantes: 30, nome_microcredito: nomeMc };
    localStorage.setItem('mc_proto_db_v1', JSON.stringify(st));
    window.LocalProtoDB.loginLocal({ email, roleView: 'operador' });
    estadoSessaoSupabase = { autenticado: true, modo: 'local_proto', userId: 'local-proto', email, roleView: 'operador' };
    guardarTokenSessao('local-proto-session');
    atualizarUIlicenca(st.licenca);
    atualizarBadgeModoOperacao();
    esconderPortalAuth();
    mostrarMensagem('Conta local criada com 30 dias de protótipo!');
    carregarDashboard();
  }
});

document.getElementById('form-recuperar-senha')?.addEventListener('submit', e => {
  e.preventDefault();
  e.target.reset();
  mostrarPortalAuth('login', 'Senha local redefinida para este navegador. Entre novamente.');
});

// Exportar / Importar JSON
function exportarBackupLocal() {
  if (isLocalProtoAtivo()) {
    window.LocalProtoDB.exportarJSON();
    mostrarMensagem('Backup JSON exportado.');
  } else if (syncManager) {
    syncManager.syncAll().then(r => mostrarMensagem(`Sincronizado: ${r.pushed || 0} enviado(s).`));
  }
}

document.getElementById('btn-sincronizar-agora')?.addEventListener('click', exportarBackupLocal);
document.getElementById('btn-gerar-backup')?.addEventListener('click', exportarBackupLocal);

document.getElementById('input-importar-json')?.addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file || !isLocalProtoAtivo()) return;
  try {
    await window.LocalProtoDB.importarJSON(file);
    mostrarMensagem('Dados JSON importados com sucesso!');
    carregarDashboard();
    carregarClientes();
    carregarEmprestimos();
  } catch (err) {
    mostrarMensagem(err.message || 'Falha ao importar JSON.', 'err');
  } finally {
    e.target.value = '';
  }
});

document.getElementById('btn-relatorio-mensal')?.addEventListener('click', () => {
  window.print();
});

async function verificarEstadoInicialAuth() {
  if (isLocalProtoAtivo()) {
    const st = window.LocalProtoDB.getState();
    if (st.sessao?.autenticado) {
      estadoSessaoSupabase = {
        autenticado: true,
        modo: 'local_proto',
        userId: 'local-proto',
        email: st.sessao.email,
        roleView: st.sessao.roleView || 'operador'
      };
      guardarTokenSessao('local-proto-session');
      atualizarUIlicenca(st.licenca);
      atualizarBadgeModoOperacao();
      esconderPortalAuth();
      carregarDashboard();
      carregarClientes();
      carregarEmprestimos();
      return;
    }
    mostrarPortalAuth('login', 'Modo protótipo local ativo (sem Supabase). Clique em Entrar.');
    return;
  }

  await inicializarSupabaseSync();
  if (syncManager) {
    const state = await syncManager.getSessionState();
    if (state.authenticated) {
      estadoSessaoSupabase = { autenticado: true, modo: state.mode, userId: state.userId, email: state.email, roleView: state.roleView };
      guardarTokenSessao('supabase-session');
      esconderPortalAuth();
      carregarDashboard();
      return;
    }
  }
  mostrarPortalAuth('login', '');
}

// ==========================================
// TOGGLES & NAVEGAÇÃO
// ==========================================
function configurarToggleFormulario(btnId, boxId) {
  const btn = document.getElementById(btnId);
  const box = document.getElementById(boxId);
  if (!btn || !box) return;
  btn.addEventListener('click', () => {
    if (estadoSessaoSupabase.roleView === 'dono') {
      return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
    }
    const vaiAbrir = box.classList.contains('hidden');
    box.classList.toggle('hidden', !vaiAbrir);
    btn.classList.toggle('open', vaiAbrir);
    btn.setAttribute('aria-expanded', String(vaiAbrir));
  });
}

function fecharFormulario(btnId, boxId) {
  const btn = document.getElementById(btnId);
  const box = document.getElementById(boxId);
  if (box) box.classList.add('hidden');
  if (btn) {
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
  }
}

configurarToggleFormulario('btn-toggle-cliente', 'box-form-cliente');
configurarToggleFormulario('btn-toggle-proposta', 'box-form-proposta');

const titulosAbas = {
  dashboard: 'Dashboard',
  clientes: 'Clientes & Cadastro de BI',
  emprestimos: 'Propostas, Penhores & Contratos',
  renovacoes: 'Renovar Empréstimo (30% Juros)',
  devedores: 'Devedores & Execução de Penhor'
};

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
    document.getElementById(`tab-${tab}`)?.classList.add('active');
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = titulosAbas[tab] || 'Microcrédito';

    if (tab === 'dashboard') carregarDashboard();
    if (tab === 'clientes') carregarClientes();
    if (tab === 'emprestimos') {
      carregarSelectClientes();
      carregarEmprestimos();
    }
    if (tab === 'renovacoes') carregarSelectRenovacoes();
    if (tab === 'devedores') carregarDevedores();
  });
});

// ==========================================
// DASHBOARD
// ==========================================
const inputMesRel = document.getElementById('filtro-mes-relatorio');
if (inputMesRel && !inputMesRel.value) {
  inputMesRel.value = new Date().toISOString().slice(0, 7);
}

function calcularResumo() {
  const { clientes, emprestimos, pagamentos, filaCount } = obterEstadoDados();
  const capital_emprestado = emprestimos.reduce((s, e) => s + Number(e.valor_principal || 0), 0);
  const total_devido = emprestimos.reduce((s, e) => s + Number(e.valor_total || 0), 0);
  const total_recebido = pagamentos.reduce((s, p) => s + Number(p.valor || 0), 0);
  const saldo_a_receber = Math.max(0, total_devido - total_recebido);
  const valor_em_penhor = emprestimos
    .filter(e => e.status !== 'pago')
    .reduce((s, e) => s + Number(e.valor_avaliado || e.valor_principal || 0), 0);

  const hoje = new Date().toISOString().slice(0, 10);
  const vencidos = emprestimos.filter(e => e.status !== 'pago' && e.data_vencimento && e.data_vencimento < hoje).length;

  return {
    capital_emprestado,
    saldo_a_receber,
    total_recebido,
    valor_em_penhor,
    emprestimos_ativos: emprestimos.filter(e => e.status === 'ativo').length,
    emprestimos_vencidos: vencidos,
    total_clientes: clientes.length,
    pendentes_sync: filaCount
  };
}

function irParaAba(tab, abrirFormId = null, boxFormId = null) {
  document.querySelector(`.nav-btn[data-tab="${tab}"]`)?.click();
  if (abrirFormId && boxFormId && estadoSessaoSupabase.roleView !== 'dono') {
    const box = document.getElementById(boxFormId);
    if (box?.classList.contains('hidden')) {
      document.getElementById(abrirFormId)?.click();
    }
  }
}

function renderGraficoDashboard(resumo, pagsHoje) {
  const container = document.getElementById('dash-chart-container');
  const tooltip = document.getElementById('dash-chart-tooltip');
  if (!container) return;

  let items = [];
  if (dashEstado.tipoGrafico === 'metodos') {
    const mapa = new Map();
    for (const p of pagsHoje) {
      const m = p.metodo || 'Numerário';
      mapa.set(m, (mapa.get(m) || 0) + Number(p.valor || 0));
    }
    items = Array.from(mapa.entries()).map(([label, value]) => ({ label, value, color: '#16a34a' }));
  } else {
    items = [
      { label: 'Capital', value: resumo.capital_emprestado, color: '#0284c7' },
      { label: 'A Receber', value: resumo.saldo_a_receber, color: '#d97706' },
      { label: 'Recebido', value: resumo.total_recebido, color: '#16a34a' },
      { label: 'Penhor', value: resumo.valor_em_penhor, color: '#111827' }
    ];
  }

  if (!items.length || items.every(i => i.value === 0)) {
    container.innerHTML = '<div class="help-text">Sem valores suficientes para desenhar o gráfico.</div>';
    return;
  }

  const maxVal = Math.max(...items.map(i => i.value), 1);
  const bars = items.map((item, idx) => {
    const pct = Math.max(4, Math.round((item.value / maxVal) * 100));
    return `
      <g class="dash-bar" data-idx="${idx}" style="cursor:pointer;">
        <rect x="${20 + idx * 145}" y="${130 - pct}" width="92" height="${pct}" rx="6" fill="${item.color}" />
        <text x="${66 + idx * 145}" y="150" text-anchor="middle" font-size="12" fill="#334155">${item.label}</text>
      </g>
    `;
  }).join('');

  container.innerHTML = `<svg viewBox="0 0 ${Math.max(420, items.length * 145 + 30)} 162" width="100%" height="175" role="img">${bars}</svg>`;
  container.querySelectorAll('.dash-bar').forEach(el => {
    const bind = () => {
      const it = items[Number(el.dataset.idx)];
      if (it && tooltip) tooltip.innerHTML = `<strong>${it.label}:</strong> ${fmtMoeda(it.value)} MT`;
    };
    el.addEventListener('mouseenter', bind);
    el.addEventListener('click', bind);
  });
}

function renderizarAlertasVencimento() {
  const tabAlertas = document.getElementById('tabela-alertas-vencimento');
  if (!tabAlertas) return;

  const { clientes, emprestimos } = obterEstadoDados();
  const clientesMap = new Map(clientes.map(c => [c.id, c]));
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const limite7 = new Date(hoje);
  limite7.setDate(hoje.getDate() + 7);

  let alertas = emprestimos
    .filter(e => e.status !== 'pago' && e.data_vencimento)
    .map(e => {
      const venc = new Date(`${String(e.data_vencimento).slice(0, 10)}T00:00:00`);
      if (Number.isNaN(venc.getTime())) return null;
      const cli = clientesMap.get(e.cliente_id) || {};
      if (venc < hoje) {
        return { contrato: String(e.id).slice(0, 8), cliente: cli.nome || 'Cliente', parcela: 'Contrato', vencimento: e.data_vencimento, valor: e.valor_total, tipoFiltro: 'VENCIDA', estado: 'VENCIDA', badgeClass: 'VENCIDA' };
      }
      if (venc <= limite7) {
        return { contrato: String(e.id).slice(0, 8), cliente: cli.nome || 'Cliente', parcela: 'Contrato', vencimento: e.data_vencimento, valor: e.valor_total, tipoFiltro: 'PROX_7D', estado: 'PRÓX. 7 DIAS', badgeClass: 'PENDENTE' };
      }
      return null;
    })
    .filter(Boolean);

  if (dashEstado.alertaFiltro !== 'TODOS') alertas = alertas.filter(a => a.tipoFiltro === dashEstado.alertaFiltro);
  if (dashEstado.alertaBusca) {
    alertas = alertas.filter(a => a.contrato.toLowerCase().includes(dashEstado.alertaBusca) || a.cliente.toLowerCase().includes(dashEstado.alertaBusca));
  }

  tabAlertas.innerHTML = alertas.map(a => `
    <tr>
      <td><strong>${a.contrato}</strong><br><small>${a.cliente}</small></td>
      <td>${a.parcela}</td>
      <td>${a.vencimento}</td>
      <td><strong>${fmtMoeda(a.valor)}</strong></td>
      <td><span class="badge ${a.badgeClass}">${a.estado}</span></td>
    </tr>
  `).join('') || '<tr><td colspan="5" style="text-align:center;color:#64748b;">Sem alertas de vencimento.</td></tr>';
}

function carregarFechoCaixa() {
  if (!obterTokenSessao()) return [];
  const { pagamentos, filaCount } = obterEstadoDados();
  const hoje = new Date().toISOString().slice(0, 10);
  const pagsHoje = pagamentos.filter(p => String(p.pago_em || '').startsWith(hoje));
  const totalHoje = pagsHoje.reduce((s, p) => s + Number(p.valor || 0), 0);

  const resumoEl = document.getElementById('resumo-fecho-caixa');
  if (resumoEl) resumoEl.innerHTML = `Data: <strong>${hoje}</strong> | Entradas Hoje: <strong>${fmtMoeda(totalHoje)} MT</strong> | Fila: <strong>${filaCount}</strong>`;

  const mapa = new Map();
  for (const p of pagsHoje) {
    const m = p.metodo || 'Numerário';
    const cur = mapa.get(m) || { metodo: m, qtd: 0, total: 0 };
    cur.qtd += 1;
    cur.total += Number(p.valor || 0);
    mapa.set(m, cur);
  }

  const tabMetodos = document.getElementById('tabela-caixa-metodos');
  if (tabMetodos) {
    tabMetodos.innerHTML = Array.from(mapa.values()).map(m => `
      <tr><td>${m.metodo}</td><td>${m.qtd}</td><td><strong>${fmtMoeda(m.total)}</strong></td></tr>
    `).join('') || '<tr><td colspan="3" style="text-align:center;color:#64748b;">Sem entradas hoje.</td></tr>';
  }

  renderizarAlertasVencimento();
  return pagsHoje;
}

function renderCardsDashboard(d) {
  const cardsEl = document.getElementById('dashboard-cards');
  if (!cardsEl) return;
  const cards = [
    { key: 'TODOS', cls: '', label: 'Capital Emprestado', val: `${fmtMoeda(d.capital_emprestado)} MT`, hint: 'Ver carteira' },
    { key: 'ATIVOS', cls: 'warn', label: 'Saldo a Receber', val: `${fmtMoeda(d.saldo_a_receber)} MT`, hint: 'Ver contratos' },
    { key: 'TODOS', cls: 'success', label: 'Total Recebido', val: `${fmtMoeda(d.total_recebido)} MT`, hint: 'Ver caixa' },
    { key: 'PENHOR', cls: '', label: 'Valor em Penhor', val: `${fmtMoeda(d.valor_em_penhor)} MT`, hint: 'Filtrar penhores' },
    { key: 'ATIVOS', cls: 'success', label: 'Empréstimos Ativos', val: d.emprestimos_ativos, hint: 'Abrir ativos' },
    { key: 'SYNC', cls: 'warn', label: 'Pendentes Sync', val: d.pendentes_sync, hint: 'Exportar JSON' },
    { key: 'VENCIDOS', cls: 'danger', label: 'Empréstimos Vencidos', val: d.emprestimos_vencidos, hint: 'Ver devedores' },
    { key: 'CLIENTES', cls: '', label: 'Clientes Cadastrados', val: d.total_clientes, hint: 'Abrir clientes' }
  ];

  cardsEl.innerHTML = cards.map(c => `
    <div class="stat-card ${c.cls} kpi-interactive ${dashEstado.filtroKpi === c.key && c.key !== 'TODOS' ? 'active-kpi' : ''}" data-kpi="${c.key}">
      <div class="label">${c.label}</div>
      <div class="value">${c.val}</div>
      <span class="kpi-hint">${c.hint}</span>
    </div>
  `).join('');

  cardsEl.querySelectorAll('.kpi-interactive').forEach(card => {
    card.addEventListener('click', () => {
      const kpi = card.dataset.kpi;
      dashEstado.filtroKpi = kpi;
      const filtroLbl = document.getElementById('dash-filtro-ativo');
      if (filtroLbl) filtroLbl.textContent = `Filtro: ${kpi}`;
      if (kpi === 'CLIENTES') return irParaAba('clientes');
      if (kpi === 'VENCIDOS') return irParaAba('devedores');
      if (kpi === 'SYNC') return exportarBackupLocal();
      if (kpi === 'ATIVOS') {
        const sel = document.getElementById('filtro-status-emp');
        if (sel) sel.value = 'ATIVO';
        return irParaAba('emprestimos');
      }
      renderCardsDashboard(d);
    });
  });
}

function carregarDashboard() {
  if (!obterTokenSessao()) return;
  atualizarBadgeModoOperacao();
  const d = calcularResumo();
  renderCardsDashboard(d);
  const pagsHoje = carregarFechoCaixa() || [];
  renderGraficoDashboard(d, pagsHoje);
}

document.getElementById('qa-novo-cliente')?.addEventListener('click', () => irParaAba('clientes', 'btn-toggle-cliente', 'box-form-cliente'));
document.getElementById('qa-nova-proposta')?.addEventListener('click', () => irParaAba('emprestimos', 'btn-toggle-proposta', 'box-form-proposta'));
document.getElementById('qa-ver-devedores')?.addEventListener('click', () => irParaAba('devedores'));
document.getElementById('qa-limpar-filtro')?.addEventListener('click', () => {
  dashEstado = { filtroKpi: 'TODOS', tipoGrafico: dashEstado.tipoGrafico, alertaFiltro: 'TODOS', alertaBusca: '' };
  const filtroLbl = document.getElementById('dash-filtro-ativo');
  if (filtroLbl) filtroLbl.textContent = 'Filtro: Todos';
  const inp = document.getElementById('busca-alerta-venc');
  if (inp) inp.value = '';
  document.querySelectorAll('.pill-btn').forEach(b => b.classList.toggle('active', b.dataset.alertaFiltro === 'TODOS'));
  carregarDashboard();
});

document.querySelectorAll('.chart-tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    dashEstado.tipoGrafico = btn.dataset.chart;
    document.querySelectorAll('.chart-tab-btn').forEach(b => b.classList.toggle('active', b === btn));
    carregarDashboard();
  });
});

document.querySelectorAll('.pill-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    dashEstado.alertaFiltro = btn.dataset.alertaFiltro;
    document.querySelectorAll('.pill-btn').forEach(b => b.classList.toggle('active', b === btn));
    carregarFechoCaixa();
  });
});

document.getElementById('busca-alerta-venc')?.addEventListener('input', e => {
  dashEstado.alertaBusca = e.target.value.trim().toLowerCase();
  carregarFechoCaixa();
});

// ==========================================
// OCR LOCAL DO BI (TESSERACT.JS + FALLBACK)
// ==========================================
function configurarPreviewOCR(inputId, imgId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  input.addEventListener('change', e => {
    const file = e.target.files?.[0];
    const img = document.getElementById(imgId);
    if (!img) return;
    if (file) {
      img.src = URL.createObjectURL(file);
      img.classList.remove('hidden');
    } else {
      img.classList.add('hidden');
    }
  });
}

configurarPreviewOCR('ocr-frente-input', 'ocr-preview-frente');
configurarPreviewOCR('ocr-verso-input', 'ocr-preview-verso');

function extrairCamposBI(textoBruto) {
  const limpo = String(textoBruto || '').replace(/\r/g, '\n');
  const biMatch = limpo.match(/\b\d{10,12}[A-Z]\b/i);
  const datas = limpo.match(/\b\d{2}[\/\-]\d{2}[\/\-]\d{4}\b/g) || [];
  const linhas = limpo.split('\n').map(l => l.trim()).filter(Boolean);
  const nomeLinha = linhas.find(l => /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ\s]{8,}$/.test(l) && !/REPUBLICA|MOCAMBIQUE|IDENTIDADE|BILHETE/i.test(l));

  return {
    numero_bi: biMatch ? biMatch[0].toUpperCase() : '',
    nome_completo: nomeLinha ? nomeLinha.replace(/\s+/g, ' ').trim() : '',
    data_nascimento: datas[0] || '',
    data_emissao_bi: datas[1] || '',
    data_validade_bi: datas[2] || ''
  };
}

document.getElementById('btn-ler-ocr')?.addEventListener('click', async () => {
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }
  const frente = document.getElementById('ocr-frente-input')?.files?.[0];
  const verso = document.getElementById('ocr-verso-input')?.files?.[0];
  const fb = document.getElementById('ocr-feedback');

  if (!frente && !verso) {
    return mostrarMensagem('Selecione a foto da frente e/ou do verso do BI.', 'err');
  }

  if (!window.Tesseract) {
    if (fb) fb.textContent = 'Tesseract.js não carregou (sem internet). Preencha os campos manualmente.';
    return mostrarMensagem('OCR offline indisponível neste navegador; preencha manualmente.', 'err');
  }

  try {
    if (fb) fb.textContent = 'A ler BI localmente no navegador...';
    let textoTotal = '';

    for (const arquivo of [frente, verso].filter(Boolean)) {
      const res = await window.Tesseract.recognize(arquivo, 'por', {
        logger: m => {
          if (m.status === 'recognizing text' && fb) {
            fb.textContent = `A reconhecer texto (${Math.round((m.progress || 0) * 100)}%)...`;
          }
        }
      });
      textoTotal += '\n' + (res?.data?.text || '');
    }

    const dados = extrairCamposBI(textoTotal);
    if (dados.nome_completo) document.getElementById('cli-nome').value = dados.nome_completo;
    if (dados.numero_bi) document.getElementById('cli-bi').value = dados.numero_bi;
    if (dados.data_nascimento) document.getElementById('cli-nasc').value = dados.data_nascimento;
    if (dados.data_emissao_bi) document.getElementById('cli-emissao').value = dados.data_emissao_bi;
    if (dados.data_validade_bi) document.getElementById('cli-validade').value = dados.data_validade_bi;

    if (fb) {
      fb.textContent = dados.numero_bi || dados.nome_completo
        ? 'Campos extraídos por OCR. Confirme os dados antes de guardar.'
        : 'Texto lido, mas não foi possível detetar BI/Nome com clareza. Confirme manualmente.';
    }
    mostrarMensagem('Leitura do BI concluída!');
  } catch (err) {
    if (fb) fb.textContent = `Falha no OCR: ${err.message}. Preencha manualmente.`;
    mostrarMensagem('Erro ao ler BI; preencha os campos manualmente.', 'err');
  }
});

// ==========================================
// CLIENTES
// ==========================================
document.getElementById('form-cliente')?.addEventListener('submit', e => {
  e.preventDefault();
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }

  const nome = (document.getElementById('cli-nome')?.value || '').trim();
  const bi = (document.getElementById('cli-bi')?.value || '').trim();
  const telefone = (document.getElementById('cli-tel')?.value || '').trim();
  const endereco = (document.getElementById('cli-end')?.value || '').trim();

  if (!nome || !bi || !telefone || !endereco) {
    return mostrarMensagem('Preencha Nome, Nº BI, Telefone e Endereço.', 'err');
  }

  if (isLocalProtoAtivo()) {
    const novo = window.LocalProtoDB.addCliente({ nome, bi, telefone, endereco });
    e.target.reset();
    fecharFormulario('btn-toggle-cliente', 'box-form-cliente');
    mostrarMensagem(`Cliente "${novo.nome}" guardado localmente!`);
    carregarClientes();
    carregarSelectClientes();
    carregarDashboard();
  }
});

function carregarClientes(busca = '') {
  if (!obterTokenSessao()) return;
  let rows = obterEstadoDados().clientes;
  const termo = String(busca || '').trim().toLowerCase();
  if (termo) {
    rows = rows.filter(c =>
      String(c.nome || '').toLowerCase().includes(termo) ||
      String(c.bi || '').toLowerCase().includes(termo) ||
      String(c.telefone || '').toLowerCase().includes(termo)
    );
  }
  const tbody = document.getElementById('tabela-clientes');
  if (!tbody) return;
  tbody.innerHTML = rows.map(c => `
    <tr>
      <td>${String(c.id || '').slice(0, 8)}</td>
      <td>${c.nome || ''}</td>
      <td>${c.bi || '-'}</td>
      <td>${c.telefone || '-'}</td>
      <td>${c.endereco || '-'}</td>
      <td>Local</td>
    </tr>
  `).join('') || '<tr><td colspan="6">Nenhum cliente cadastrado.</td></tr>';
}

document.getElementById('busca-cliente')?.addEventListener('input', e => carregarClientes(e.target.value));

// ==========================================
// PROPOSTAS, EMPRÉSTIMOS, RENOVAÇÕES & DEVEDORES
// ==========================================
function carregarSelectClientes() {
  if (!obterTokenSessao()) return;
  const clientes = obterEstadoDados().clientes;
  const sel = document.getElementById('prop-cliente');
  if (!sel) return;
  sel.innerHTML = '<option value="">Selecione o cliente...</option>' +
    clientes.map(c => `<option value="${c.id}">${c.nome} (${c.bi || 'sem BI'})</option>`).join('');
}

function atualizarSimuladorProposta() {
  const cap = Number(document.getElementById('prop-valor')?.value || 0);
  const juros = Number((cap * 0.30).toFixed(2));
  const total = Number((cap + juros).toFixed(2));
  const el = document.getElementById('sim-detalhes');
  if (el) {
    el.textContent = `Capital: ${fmtMoeda(cap)} MT | Juros (30%): ${fmtMoeda(juros)} MT | Total a Pagar: ${fmtMoeda(total)} MT`;
  }
}

document.getElementById('prop-valor')?.addEventListener('input', atualizarSimuladorProposta);
document.getElementById('prop-modalidade')?.addEventListener('change', e => {
  document.getElementById('campo-num-prestacoes')?.classList.toggle('hidden', e.target.value !== 'PRESTACOES');
});

document.getElementById('form-proposta')?.addEventListener('submit', e => {
  e.preventDefault();
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }

  const cliente_id = (document.getElementById('prop-cliente')?.value || '').trim();
  const valor_principal = Number(document.getElementById('prop-valor')?.value || 0);
  const prazo_dias = Number(document.getElementById('prop-prazo')?.value || 30);
  const descricao_penhor = (document.getElementById('prop-bem-desc')?.value || '').trim();
  const valor_avaliado = Number(document.getElementById('prop-bem-valor')?.value || 0);

  if (!cliente_id || valor_principal <= 0 || !descricao_penhor || valor_avaliado <= 0) {
    return mostrarMensagem('Selecione o cliente e preencha valor, bem em penhor e avaliação.', 'err');
  }

  if (isLocalProtoAtivo()) {
    const venc = new Date(Date.now() + Math.max(1, prazo_dias) * 86400000).toISOString().slice(0, 10);
    const emp = window.LocalProtoDB.addEmprestimo({
      cliente_id,
      tipo: 'penhor',
      descricao_penhor,
      valor_principal,
      taxa_juro: 30,
      data_vencimento: venc
    });
    const st = window.LocalProtoDB.getState();
    const alvo = st.emprestimos.find(x => x.id === emp.id);
    if (alvo) alvo.valor_avaliado = valor_avaliado;
    localStorage.setItem('mc_proto_db_v1', JSON.stringify(st));

    e.target.reset();
    atualizarSimuladorProposta();
    fecharFormulario('btn-toggle-proposta', 'box-form-proposta');
    mostrarMensagem('Proposta registada no protótipo local!');
    carregarEmprestimos();
    carregarDashboard();
  }
});

function registarPagamentoLocal(emprestimoId, saldoAtual) {
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }
  const valorStr = prompt(`Valor do pagamento (Saldo: ${fmtMoeda(saldoAtual)} MT):`, String(saldoAtual));
  if (!valorStr) return;
  const valor = Number(valorStr);
  if (!valor || valor <= 0) return mostrarMensagem('Valor inválido.', 'err');

  if (isLocalProtoAtivo()) {
    window.LocalProtoDB.addPagamento({ emprestimo_id: emprestimoId, valor, metodo: 'Numerário' });
    mostrarMensagem('Pagamento registado localmente!');
    carregarEmprestimos();
    carregarDevedores();
    carregarDashboard();
  }
}

function carregarEmprestimos() {
  if (!obterTokenSessao()) return;
  const statusFiltro = (document.getElementById('filtro-status-emp')?.value || 'TODOS').toLowerCase();
  const termo = (document.getElementById('busca-emprestimo')?.value || '').trim().toLowerCase();

  const { clientes, emprestimos, pagamentos } = obterEstadoDados();
  const clientesMap = new Map(clientes.map(c => [c.id, c]));

  let rows = emprestimos.map(emp => {
    const pago = pagamentos.filter(p => p.emprestimo_id === emp.id).reduce((s, p) => s + Number(p.valor || 0), 0);
    const cli = clientesMap.get(emp.cliente_id) || {};
    return {
      ...emp,
      cliente_nome: cli.nome || 'Cliente',
      cliente_bi: cli.bi || '-',
      saldo_devedor: Math.max(0, Number(emp.valor_total || 0) - pago)
    };
  });

  if (statusFiltro !== 'todos') rows = rows.filter(e => String(e.status || '').toLowerCase() === statusFiltro);
  if (termo) {
    rows = rows.filter(e =>
      String(e.cliente_nome).toLowerCase().includes(termo) ||
      String(e.cliente_bi).toLowerCase().includes(termo) ||
      String(e.descricao_penhor || '').toLowerCase().includes(termo)
    );
  }

  const tbody = document.getElementById('tabela-emprestimos');
  if (!tbody) return;
  tbody.innerHTML = rows.map(emp => `
    <tr>
      <td><strong>${String(emp.id || '').slice(0, 8)}</strong></td>
      <td><strong>${emp.cliente_nome}</strong><br><small>BI: ${emp.cliente_bi}</small></td>
      <td>${emp.descricao_penhor || emp.tipo}</td>
      <td>${fmtMoeda(emp.valor_principal)}</td>
      <td>${fmtMoeda(emp.valor_total)}</td>
      <td><strong>${fmtMoeda(emp.saldo_devedor)}</strong></td>
      <td>${emp.data_vencimento || '-'}</td>
      <td><span class="badge ${String(emp.status || '').toUpperCase()}">${String(emp.status || '').toUpperCase()}</span></td>
      <td class="acoes-cell">
        ${emp.status !== 'pago' && estadoSessaoSupabase.roleView !== 'dono'
          ? `<button type="button" class="btn btn-primary" onclick="registarPagamentoLocal('${emp.id}', ${emp.saldo_devedor})">Pagar</button>`
          : '-'}
      </td>
    </tr>
  `).join('') || '<tr><td colspan="9">Nenhum empréstimo encontrado.</td></tr>';
}

document.getElementById('filtro-status-emp')?.addEventListener('change', carregarEmprestimos);
document.getElementById('busca-emprestimo')?.addEventListener('input', carregarEmprestimos);

function carregarSelectRenovacoes() {
  const { clientes, emprestimos } = obterEstadoDados();
  const clientesMap = new Map(clientes.map(c => [c.id, c]));
  const sel = document.getElementById('ren-emprestimo');
  if (!sel) return;
  const ativos = emprestimos.filter(e => e.status !== 'pago');
  sel.innerHTML = '<option value="">Selecione...</option>' + ativos.map(e => {
    const cli = clientesMap.get(e.cliente_id) || {};
    const juros = Number((Number(e.valor_principal || 0) * 0.30).toFixed(2));
    return `<option value="${e.id}" data-juros="${juros}">${String(e.id).slice(0, 8)} — ${cli.nome || 'Cliente'} (Cap: ${fmtMoeda(e.valor_principal)} MT)</option>`;
  }).join('');
}

document.getElementById('ren-emprestimo')?.addEventListener('change', e => {
  const opt = e.target.selectedOptions?.[0];
  const juros = opt?.dataset?.juros || '0.00';
  const inpJ = document.getElementById('ren-juros-obrigatorios');
  const inpV = document.getElementById('ren-valor-pago');
  if (inpJ) inpJ.value = `${fmtMoeda(juros)} MT`;
  if (inpV) inpV.value = juros;
});

document.getElementById('form-renovacao')?.addEventListener('submit', e => {
  e.preventDefault();
  if (!isLocalProtoAtivo()) return;
  const empId = document.getElementById('ren-emprestimo')?.value;
  const valor = Number(document.getElementById('ren-valor-pago')?.value || 0);
  const metodo = document.getElementById('ren-metodo')?.value || 'Numerário';
  if (!empId || valor <= 0) return mostrarMensagem('Selecione um empréstimo e informe o valor.', 'err');

  window.LocalProtoDB.addPagamento({ emprestimo_id: empId, valor, metodo });
  const st = window.LocalProtoDB.getState();
  const emp = st.emprestimos.find(x => x.id === empId);
  if (emp) emp.data_vencimento = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  localStorage.setItem('mc_proto_db_v1', JSON.stringify(st));
  mostrarMensagem('Empréstimo renovado (+30 dias)!');
  carregarSelectRenovacoes();
  carregarEmprestimos();
  carregarDashboard();
});

function carregarDevedores() {
  const { clientes, emprestimos, pagamentos } = obterEstadoDados();
  const clientesMap = new Map(clientes.map(c => [c.id, c]));
  const tbody = document.getElementById('tabela-devedores');
  if (!tbody) return;

  const rows = emprestimos
    .filter(e => e.status !== 'pago')
    .map(emp => {
      const pago = pagamentos.filter(p => p.emprestimo_id === emp.id).reduce((s, p) => s + Number(p.valor || 0), 0);
      const saldo = Math.max(0, Number(emp.valor_total || 0) - pago);
      const cli = clientesMap.get(emp.cliente_id) || {};
      return { ...emp, cliente_nome: cli.nome || 'Cliente', telefone: cli.telefone || '-', saldo };
    })
    .filter(e => e.saldo > 0);

  tbody.innerHTML = rows.map(r => `
    <tr>
      <td><strong>${String(r.id).slice(0, 8)}</strong></td>
      <td>${r.cliente_nome}</td>
      <td>${r.telefone}</td>
      <td>${r.descricao_penhor || r.tipo}</td>
      <td><strong>${fmtMoeda(r.saldo)} MT</strong></td>
      <td>${r.data_vencimento || '-'}</td>
      <td><button type="button" class="btn btn-primary" onclick="registarPagamentoLocal('${r.id}', ${r.saldo})">Pagar</button></td>
    </tr>
  `).join('') || '<tr><td colspan="7">Sem devedores pendentes.</td></tr>';
}

// Arranque inicial
verificarEstadoInicialAuth();