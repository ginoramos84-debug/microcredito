const SESSION_TOKEN_KEY = 'mc_session_token';
const API_URL_STORAGE_KEY = 'mc_api_url';
const SUPABASE_URL_KEY = 'mc_supabase_url';
const SUPABASE_ANON_KEY = 'mc_supabase_anon_key';

const DEFAULT_SUPABASE_URL = 'https://wumjkhydaddkxwnjqztt.supabase.co';
const DEFAULT_SUPABASE_PUBLIC_KEY = 'sb_publishable_cCEfWAZSGxtanssTq9fKHQ_foVhceG9';

// Preencha com os dados do seu projeto Supabase ou guarde em localStorage
const SUPABASE_CONFIG = {
  url: localStorage.getItem(SUPABASE_URL_KEY) || window.__MC_SUPABASE_URL__ || '',
  anonKey: localStorage.getItem(SUPABASE_ANON_KEY) || window.__MC_SUPABASE_ANON_KEY__ || ''
};

let syncManager = null;
let estadoSessaoSupabase = {
  autenticado: false,
  modo: 'none', // 'online' | 'offline_cache' | 'none'
  userId: null,
  email: null,
  roleView: 'operador' // 'operador' | 'dono'
};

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

function configurarUrlApiMobile(novaUrl) {
  const limpa = String(novaUrl || '').trim().replace(/\/+$/, '');
  if (limpa) {
    localStorage.setItem(API_URL_STORAGE_KEY, limpa);
  } else {
    localStorage.removeItem(API_URL_STORAGE_KEY);
  }
  API = resolverApiBase();
}

function obterTokenSessao() {
  return sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
}

function guardarTokenSessao(token) {
  if (token) {
    sessionStorage.setItem(SESSION_TOKEN_KEY, token);
  } else {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
  }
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
  return Boolean(SUPABASE_CONFIG.url && SUPABASE_CONFIG.anonKey && window.SupabaseSyncManager);
}

function atualizarBadgeModoOperacao() {
  const badge = document.getElementById('modo-operacao-badge');
  const papelTxt = estadoSessaoSupabase.roleView === 'dono' ? 'Dono (Consulta)' : 'Operador';
  const redeTxt = navigator.onLine ? 'Online' : 'Offline';
  if (badge) {
    badge.textContent = `${papelTxt} • ${redeTxt}`;
  }
  aplicarRestricoesModoDono();
}

function aplicarRestricoesModoDono() {
  const isDono = estadoSessaoSupabase.roleView === 'dono';
  const idsBloqueados = [
    'btn-toggle-cliente',
    'btn-toggle-proposta',
    'form-cliente',
    'form-proposta',
    'btn-ler-ocr',
    'btn-gerar-backup'
  ];
  idsBloqueados.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.classList.toggle('disabled-dono', isDono);
      if ('disabled' in el) el.disabled = isDono;
    }
  });
}

function limparDadosVisiveis() {
  const cards = document.getElementById('dashboard-cards');
  if (cards) cards.innerHTML = '';
  const tabCli = document.getElementById('tabela-clientes');
  if (tabCli) tabCli.innerHTML = '';
  const tabEmp = document.getElementById('tabela-emprestimos');
  if (tabEmp) tabEmp.innerHTML = '';
  const tabDev = document.getElementById('tabela-devedores');
  if (tabDev) tabDev.innerHTML = '';
  const tabCaixa = document.getElementById('tabela-caixa-metodos');
  if (tabCaixa) tabCaixa.innerHTML = '';
  const tabAlertas = document.getElementById('tabela-alertas-vencimento');
  if (tabAlertas) tabAlertas.innerHTML = '';
  const idEl = document.getElementById('lic-id-texto');
  if (idEl) idEl.textContent = '---';
  const diasEl = document.getElementById('lic-dias-texto');
  if (diasEl) diasEl.textContent = '0 dias';
}

// ==========================================
// AUTENTICAÇÃO SUPABASE + CACHE OFFLINE
// ==========================================
let estadoLicencaAtual = null;

function atualizarUIlicenca(lic) {
  if (!lic) return;
  estadoLicencaAtual = lic;

  const idEl = document.getElementById('lic-id-texto');
  const diasEl = document.getElementById('lic-dias-texto');
  if (idEl) idEl.textContent = lic.instancia_id || 'Supabase Hybrid';
  if (diasEl) {
    diasEl.textContent = lic.ativa !== false
      ? (lic.diasRestantes !== undefined ? `${lic.diasRestantes} dia(s) restante(s)` : 'Ativo (2 disp.)')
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
  if (syncManager) {
    await syncManager.logout().catch(() => {});
  } else {
    const token = obterTokenSessao();
    if (token && API) {
      try {
        await fetch(`${API}/api/auth/logout`, { method: 'POST' });
      } catch (_) {}
    }
  }

  guardarTokenSessao('');
  estadoLicencaAtual = null;
  estadoSessaoSupabase = { autenticado: false, modo: 'none', userId: null, email: null, roleView: 'operador' };
  limparDadosVisiveis();

  const emailInput = document.getElementById('login-email');
  const senhaInput = document.getElementById('login-senha');
  if (emailInput) emailInput.value = '';
  if (senhaInput) senhaInput.value = '';

  mostrarPortalAuth('login', 'Sessão terminada. Introduza o email e a senha para entrar na sua conta.');
  mostrarMensagem('Sessão terminada com sucesso!');
}

function abrirModalLicenca(mensagemExtra = '') {
  const lic = estadoLicencaAtual || {};
  const idEl = document.getElementById('modal-lic-id');
  const inputChave = document.getElementById('input-chave-licenca');
  const modal = document.getElementById('modal-licenca');

  if (idEl) idEl.textContent = lic.instancia_id || estadoSessaoSupabase.userId || '---';
  if (inputChave) inputChave.value = '';
  if (mensagemExtra) mostrarMensagem(mensagemExtra, 'err');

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

document.getElementById('form-modal-licenca')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const chave = (document.getElementById('input-chave-licenca')?.value || '').trim();
  if (!chave) return;

  if (!API) {
    return mostrarMensagem('Ativação de chave legada requer API configurada; no Supabase o controlo é por conta/dispositivos.', 'err');
  }

  const res = await fetch(`${API}/api/licenca/ativar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chave })
  });
  const data = await res.json();
  if (!res.ok) return mostrarMensagem(data.erro || 'Chave inválida.', 'err');

  fecharModalLicenca();
  atualizarUIlicenca(data.licenca);
  mostrarMensagem(data.mensagem || 'Licença ativada com sucesso!');
  carregarDashboard();
});

// Interceptar fetch apenas para API legada (quando não é Supabase)
const fetchOriginal = window.fetch.bind(window);
window.fetch = async (url, options = {}) => {
  API = resolverApiBase();
  const urlStr = String(url);
  const opts = { ...options };
  const headers = new Headers(opts.headers || {});
  const token = obterTokenSessao();

  if (!urlStr.includes('supabase.co') && token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  opts.headers = headers;

  const res = await fetchOriginal(url, opts);

  if (!urlStr.includes('supabase.co') && res.status === 401 && !urlStr.includes('/api/auth/login')) {
    guardarTokenSessao('');
    limparDadosVisiveis();
    mostrarPortalAuth('login', 'Faça login para aceder aos dados da conta.');
  }
  return res;
};

document.querySelectorAll('.auth-tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    mostrarPortalAuth(btn.dataset.auth, '');
  });
});

document.getElementById('form-login')?.addEventListener('submit', async e => {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const senha = document.getElementById('login-senha').value;
  const roleView = document.getElementById('login-role-view')?.value || 'operador';
  const fb = document.getElementById('auth-feedback');

  await inicializarSupabaseSync();

  if (syncManager) {
    const resultado = await syncManager.loginOnline(email, senha, roleView);
    if (!resultado.ok) {
      if (fb) fb.textContent = resultado.error || 'Falha no login.';
      if (resultado.code === 'DEVICE_LIMIT_REACHED') {
        mostrarMensagem('Limite de 2 dispositivos atingido (Dono + Funcionário).', 'err');
      } else {
        mostrarMensagem(resultado.error || 'Erro ao fazer login.', 'err');
      }
      return;
    }

    estadoSessaoSupabase = {
      autenticado: true,
      modo: 'online',
      userId: resultado.userId,
      email: resultado.email,
      roleView: resultado.roleView
    };
    guardarTokenSessao('supabase-session');
    atualizarUIlicenca({ instancia_id: resultado.userId.slice(0, 8), ativa: true });
    atualizarBadgeModoOperacao();
    esconderPortalAuth();
    mostrarMensagem(`Bem-vindo (${resultado.roleView === 'dono' ? 'Modo Dono' : 'Modo Operador'})!`);
    carregarDashboard();
    return;
  }

  // Fallback legado API
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, senha })
  });
  const data = await res.json();
  if (!res.ok) {
    if (fb) fb.textContent = data.erro || 'Falha no login.';
    return mostrarMensagem(data.erro || 'Erro ao fazer login.', 'err');
  }
  if (data.token) guardarTokenSessao(data.token);
  if (data.licenca) atualizarUIlicenca(data.licenca);
  esconderPortalAuth();
  carregarDashboard();
});

document.getElementById('form-cadastro-conta')?.addEventListener('submit', async e => {
  e.preventDefault();
  const fb = document.getElementById('auth-feedback');
  await inicializarSupabaseSync();

  if (syncManager) {
    const email = document.getElementById('cad-email').value.trim();
    const password = document.getElementById('cad-senha').value;
    const { data, error } = await syncManager.client.auth.signUp({ email, password });
    if (error) {
      if (fb) fb.textContent = error.message;
      return mostrarMensagem(error.message, 'err');
    }
    if (fb) fb.textContent = 'Conta criada! Confirme o email (se exigido) e faça login.';
    mostrarMensagem('Conta criada no Supabase!');
    mostrarPortalAuth('login', 'Conta criada. Faça login para registar o dispositivo.');
    return;
  }

  const nome_microcredito = document.getElementById('cad-nome-mc').value.trim();
  const nome_admin = document.getElementById('cad-nome-admin').value.trim();
  const email = document.getElementById('cad-email').value.trim();
  const senha = document.getElementById('cad-senha').value;
  const res = await fetch(`${API}/api/auth/cadastro`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nome_microcredito, nome_admin, email, senha })
  });
  const data = await res.json();
  if (!res.ok) return mostrarMensagem(data.erro || 'Erro ao cadastrar conta.', 'err');
  if (data.token) guardarTokenSessao(data.token);
  esconderPortalAuth();
  carregarDashboard();
});

document.getElementById('form-recuperar-senha')?.addEventListener('submit', async e => {
  e.preventDefault();
  const fb = document.getElementById('auth-feedback');
  const email = document.getElementById('rec-email').value.trim();
  await inicializarSupabaseSync();

  if (syncManager) {
    const { error } = await syncManager.client.auth.resetPasswordForEmail(email);
    if (error) {
      if (fb) fb.textContent = error.message;
      return mostrarMensagem(error.message, 'err');
    }
    e.target.reset();
    mostrarPortalAuth('login', 'Email de recuperação enviado.');
    return mostrarMensagem('Email de recuperação enviado!');
  }

  const nome_microcredito = document.getElementById('rec-nome-mc').value.trim();
  const nova_senha = document.getElementById('rec-nova-senha').value;
  const res = await fetch(`${API}/api/auth/recuperar-senha`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, nome_microcredito, nova_senha })
  });
  const data = await res.json();
  if (!res.ok) return mostrarMensagem(data.erro || 'Erro ao recuperar senha.', 'err');
  e.target.reset();
  mostrarPortalAuth('login', data.mensagem || 'Senha redefinida! Faça login.');
});

document.getElementById('btn-ativar-chave')?.addEventListener('click', () => abrirModalLicenca());
document.getElementById('btn-terminar-sessao')?.addEventListener('click', terminarSessao);
document.getElementById('btn-sincronizar-agora')?.addEventListener('click', async () => {
  if (!syncManager) return mostrarMensagem('Supabase não configurado.', 'err');
  const res = await syncManager.syncAll();
  mostrarMensagem(`Sincronizado: ${res.pushed || 0} enviado(s), ${res.remaining || 0} pendente(s).`);
  carregarDashboard();
  carregarClientes();
  carregarEmprestimos();
});

async function verificarEstadoInicialAuth() {
  await inicializarSupabaseSync();

  if (syncManager) {
    const state = await syncManager.getSessionState();
    if (state.authenticated) {
      estadoSessaoSupabase = {
        autenticado: true,
        modo: state.mode,
        userId: state.userId,
        email: state.email,
        roleView: state.roleView
      };
      guardarTokenSessao('supabase-session');
      atualizarUIlicenca({ instancia_id: state.userId.slice(0, 8), ativa: true });
      atualizarBadgeModoOperacao();
      esconderPortalAuth();
      carregarDashboard();
      if (navigator.onLine) {
        syncManager.syncAll().catch(() => {});
      }
      return;
    }
    mostrarPortalAuth('login', navigator.onLine ? '' : 'Sem internet e sem sessão em cache.');
    return;
  }

  // Fallback legado API
  if (isAppCapacitor() && !API) {
    const servidorInformado = prompt(
      'Configuração inicial do App Android:\nInforme o endereço do servidor (ex: http://192.168.1.50:3000):',
      'http://192.168.1.50:3000'
    );
    if (servidorInformado && servidorInformado.trim()) {
      configurarUrlApiMobile(servidorInformado.trim());
    }
  }

  try {
    const res = await fetch(`${API}/api/auth/status`);
    const data = await res.json();
    if (data.autenticado && data.utilizador) {
      if (data.licenca) atualizarUIlicenca(data.licenca);
      esconderPortalAuth();
      carregarDashboard();
      return;
    }
    guardarTokenSessao('');
    mostrarPortalAuth(!data.temUsuarios ? 'cadastro' : 'login', '');
  } catch (_) {
    mostrarPortalAuth('login', isAppCapacitor() ? `Sem ligação ao servidor (${API || 'não configurado'}).` : '');
  }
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
    document.getElementById(`tab-${tab}`).classList.add('active');
    document.getElementById('page-title').textContent = titulosAbas[tab] || 'Microcrédito';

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
// DASHBOARD (OFFLINE CACHE + SUPABASE)
// ==========================================
const inputMesRel = document.getElementById('filtro-mes-relatorio');
if (inputMesRel && !inputMesRel.value) {
  inputMesRel.value = new Date().toISOString().slice(0, 7);
}

function calcularResumoDoCache() {
  const cache = syncManager ? syncManager.getCache() : { clientes: [], emprestimos: [], pagamentos: [] };
  const clientes = cache.clientes || [];
  const emprestimos = cache.emprestimos || [];
  const pagamentos = cache.pagamentos || [];

  const capital_emprestado = emprestimos.reduce((s, e) => s + Number(e.valor_principal || 0), 0);
  const total_devido = emprestimos.reduce((s, e) => s + Number(e.valor_total || 0), 0);
  const total_recebido = pagamentos.reduce((s, p) => s + Number(p.valor || 0), 0);
  const saldo_a_receber = Math.max(0, total_devido - total_recebido);
  const valor_em_penhor = emprestimos
    .filter(e => e.tipo === 'penhor' && e.status !== 'pago')
    .reduce((s, e) => s + Number(e.valor_principal || 0), 0);

  return {
    capital_emprestado,
    saldo_a_receber,
    total_recebido,
    valor_em_penhor,
    emprestimos_ativos: emprestimos.filter(e => e.status === 'ativo').length,
    propostas_pendentes: emprestimos.filter(e => e.status === 'pendente').length,
    emprestimos_vencidos: emprestimos.filter(e => e.status === 'atrasado').length,
    total_clientes: clientes.length,
    pendentes_sync: syncManager ? syncManager.getQueue().length : 0
  };
}

async function carregarFechoCaixa() {
  if (!obterTokenSessao()) return;
  const cache = syncManager ? syncManager.getCache() : { pagamentos: [] };
  const hoje = new Date().toISOString().slice(0, 10);
  const pagsHoje = (cache.pagamentos || []).filter(p => String(p.pago_em || p.created_at || '').startsWith(hoje));
  const totalHoje = pagsHoje.reduce((s, p) => s + Number(p.valor || 0), 0);

  const resumoEl = document.getElementById('resumo-fecho-caixa');
  if (resumoEl) {
    const fila = syncManager ? syncManager.getQueue().length : 0;
    resumoEl.innerHTML = `Data: <strong>${hoje}</strong> | Entradas Hoje: <strong>${fmtMoeda(totalHoje)} MT</strong> | Fila Offline: <strong>${fila}</strong>`;
  }

  const porMetodoMap = new Map();
  for (const p of pagsHoje) {
    const m = p.metodo || 'dinheiro';
    const atual = porMetodoMap.get(m) || { metodo_pagamento: m, qtd: 0, total: 0 };
    atual.qtd += 1;
    atual.total += Number(p.valor || 0);
    porMetodoMap.set(m, atual);
  }

  const tabMetodos = document.getElementById('tabela-caixa-metodos');
  if (tabMetodos) {
    const metodos = Array.from(porMetodoMap.values());
    tabMetodos.innerHTML = metodos.map(m => `
      <tr>
        <td>${m.metodo_pagamento}</td>
        <td>${m.qtd}</td>
        <td><strong>${fmtMoeda(m.total)}</strong></td>
      </tr>
    `).join('') || '<tr><td colspan="3">Sem entradas registadas hoje.</td></tr>';
  }
}

async function carregarDashboard() {
  if (!obterTokenSessao()) return;
  atualizarBadgeModoOperacao();

  let d = null;
  if (syncManager) {
    if (navigator.onLine) {
      await syncManager.pullRemoteChanges().catch(() => {});
    }
    d = calcularResumoDoCache();
  } else if (API) {
    const res = await fetch(`${API}/api/dashboard`);
    if (res.ok) d = await res.json();
  }
  if (!d) return;

  document.getElementById('dashboard-cards').innerHTML = `
    <div class="stat-card"><div class="label">Capital Emprestado</div><div class="value">${fmtMoeda(d.capital_emprestado)}</div></div>
    <div class="stat-card warn"><div class="label">Saldo a Receber</div><div class="value">${fmtMoeda(d.saldo_a_receber)}</div></div>
    <div class="stat-card success"><div class="label">Total Recebido</div><div class="value">${fmtMoeda(d.total_recebido)}</div></div>
    <div class="stat-card"><div class="label">Valor Total em Penhor</div><div class="value">${fmtMoeda(d.valor_em_penhor)}</div></div>
    <div class="stat-card success"><div class="label">Empréstimos Ativos</div><div class="value">${d.emprestimos_ativos}</div></div>
    <div class="stat-card warn"><div class="label">Pendentes Sync</div><div class="value">${d.pendentes_sync ?? d.propostas_pendentes ?? 0}</div></div>
    <div class="stat-card danger"><div class="label">Empréstimos Vencidos</div><div class="value">${d.emprestimos_vencidos}</div></div>
    <div class="stat-card"><div class="label">Clientes Cadastrados</div><div class="value">${d.total_clientes}</div></div>
  `;

  carregarFechoCaixa();
}

// ==========================================
// CLIENTES (OFFLINE-FIRST VIA SUPABASE SYNC)
// ==========================================
function configurarPreviewOCR(inputId, imgId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  input.addEventListener('change', e => {
    const file = e.target.files[0];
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

document.getElementById('form-cliente')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }

  const fd = new FormData(e.target);
  const nome = String(fd.get('nome_completo') || fd.get('nome') || '').trim();
  const bi = String(fd.get('numero_bi') || fd.get('bi') || '').trim();
  const telefone = String(fd.get('telefone_principal') || fd.get('telefone') || '').trim();
  const endereco = String(fd.get('endereco') || '').trim();

  if (!nome) return mostrarMensagem('Informe o nome do cliente.', 'err');

  if (syncManager) {
    try {
      const saved = await syncManager.enqueueMutation('clientes', 'upsert', {
        nome,
        bi,
        telefone,
        endereco,
        observacoes: ''
      });
      e.target.reset();
      fecharFormulario('btn-toggle-cliente', 'box-form-cliente');
      mostrarMensagem(`Cliente "${saved.nome}" guardado (sync automático)!`);
      carregarClientes();
      carregarDashboard();
      return;
    } catch (err) {
      return mostrarMensagem(err.message, 'err');
    }
  }

  const res = await fetch(`${API}/api/clientes`, { method: 'POST', body: fd });
  const data = await res.json();
  if (!res.ok) return mostrarMensagem(data.erro || 'Erro ao cadastrar cliente.', 'err');
  e.target.reset();
  fecharFormulario('btn-toggle-cliente', 'box-form-cliente');
  carregarClientes();
});

async function carregarClientes(busca = '') {
  if (!obterTokenSessao()) return;
  let rows = [];

  if (syncManager) {
    rows = syncManager.getCache().clientes || [];
  } else if (API) {
    const url = busca ? `${API}/api/clientes?busca=${encodeURIComponent(busca)}` : `${API}/api/clientes`;
    const res = await fetch(url);
    if (res.ok) rows = await res.json();
  }

  const termo = String(busca || '').trim().toLowerCase();
  if (termo && syncManager) {
    rows = rows.filter(c =>
      String(c.nome || '').toLowerCase().includes(termo) ||
      String(c.bi || '').toLowerCase().includes(termo) ||
      String(c.telefone || '').toLowerCase().includes(termo)
    );
  }

  document.getElementById('tabela-clientes').innerHTML = rows.map(c => `
    <tr>
      <td>${String(c.id || '').slice(0, 8)}</td>
      <td>${c.nome || c.nome_completo || ''}</td>
      <td>${c.bi || c.numero_bi || '-'}</td>
      <td>${c.telefone || c.telefone_principal || '-'}</td>
      <td>${c.endereco || '-'}</td>
      <td>-</td>
    </tr>
  `).join('') || '<tr><td colspan="6">Nenhum cliente encontrado.</td></tr>';
}

document.getElementById('busca-cliente')?.addEventListener('input', e => carregarClientes(e.target.value));

// ==========================================
// EMPRÉSTIMOS / PENHORES & PAGAMENTOS OFFLINE
// ==========================================
async function carregarSelectClientes() {
  if (!obterTokenSessao()) return;
  const clientes = syncManager ? (syncManager.getCache().clientes || []) : [];
  const sel = document.getElementById('prop-cliente');
  if (!sel) return;
  sel.innerHTML = '<option value="">Selecione o cliente...</option>' +
    clientes.map(c => `<option value="${c.id}">${c.nome} (${c.bi || 'sem BI'})</option>`).join('');
}

document.getElementById('form-proposta')?.addEventListener('submit', async e => {
  e.preventDefault();
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }

  const fd = new FormData(e.target);
  const cliente_id = String(fd.get('cliente_id') || '').trim();
  const valor_principal = Number(fd.get('valor_solicitado') || fd.get('valor_principal') || 0);
  const taxa_juro = Number(fd.get('taxa_juro') || 30);
  const tipo = String(fd.get('tipo') || 'penhor');
  const descricao_penhor = String(fd.get('descricao_bem') || '').trim();
  const valor_total = Number((valor_principal * (1 + taxa_juro / 100)).toFixed(2));

  if (!cliente_id || valor_principal <= 0) {
    return mostrarMensagem('Selecione o cliente e informe um valor válido.', 'err');
  }

  if (syncManager) {
    try {
      await syncManager.enqueueMutation('emprestimos', 'upsert', {
        cliente_id,
        tipo,
        valor_principal,
        taxa_juro,
        valor_total,
        status: 'ativo',
        descricao_penhor
      });
      e.target.reset();
      fecharFormulario('btn-toggle-proposta', 'box-form-proposta');
      mostrarMensagem('Empréstimo/penhor registado offline (sync automático)!');
      carregarEmprestimos();
      carregarDashboard();
      return;
    } catch (err) {
      return mostrarMensagem(err.message, 'err');
    }
  }

  const res = await fetch(`${API}/api/emprestimos`, { method: 'POST', body: fd });
  const data = await res.json();
  if (!res.ok) return mostrarMensagem(data.erro || 'Erro ao criar proposta.', 'err');
  e.target.reset();
  fecharFormulario('btn-toggle-proposta', 'box-form-proposta');
  carregarEmprestimos();
});

async function registarPagamentoOffline(emprestimoId, saldoAtual) {
  if (estadoSessaoSupabase.roleView === 'dono') {
    return mostrarMensagem('Modo Dono é apenas para consulta.', 'err');
  }
  const valorStr = prompt(`Valor do pagamento (Saldo estimado: ${fmtMoeda(saldoAtual)} MT):`, String(saldoAtual));
  if (!valorStr) return;
  const valor = Number(valorStr);
  if (!valor || valor <= 0) return mostrarMensagem('Valor inválido.', 'err');

  const metodo = 'dinheiro';
  const idempotencyKey = `pay-${emprestimoId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  if (syncManager) {
    try {
      await syncManager.enqueueMutation('pagamentos', 'insert_payment', {
        emprestimo_id: emprestimoId,
        valor,
        metodo,
        pago_em: new Date().toISOString()
      }, idempotencyKey);
      mostrarMensagem('Pagamento registado na fila offline com idempotência!');
      carregarEmprestimos();
      carregarDashboard();
      return;
    } catch (err) {
      return mostrarMensagem(err.message, 'err');
    }
  }
}

async function carregarEmprestimos() {
  if (!obterTokenSessao()) return;
  const statusFiltro = (document.getElementById('filtro-status-emp')?.value || '').toLowerCase();
  const termo = (document.getElementById('busca-emprestimo')?.value || '').trim().toLowerCase();

  const cache = syncManager ? syncManager.getCache() : { clientes: [], emprestimos: [], pagamentos: [] };
  const clientesMap = new Map((cache.clientes || []).map(c => [c.id, c]));
  const pagamentos = cache.pagamentos || [];

  let rows = (cache.emprestimos || []).map(emp => {
    const pago = pagamentos
      .filter(p => p.emprestimo_id === emp.id)
      .reduce((s, p) => s + Number(p.valor || 0), 0);
    const cli = clientesMap.get(emp.cliente_id) || {};
    return {
      ...emp,
      cliente_nome: cli.nome || 'Cliente',
      cliente_bi: cli.bi || '-',
      cliente_telefone: cli.telefone || '-',
      saldo_devedor: Math.max(0, Number(emp.valor_total || 0) - pago)
    };
  });

  if (statusFiltro && statusFiltro !== 'todos') {
    rows = rows.filter(e => String(e.status || '').toLowerCase() === statusFiltro);
  }
  if (termo) {
    rows = rows.filter(e =>
      String(e.cliente_nome).toLowerCase().includes(termo) ||
      String(e.cliente_bi).toLowerCase().includes(termo) ||
      String(e.descricao_penhor || '').toLowerCase().includes(termo)
    );
  }

  document.getElementById('tabela-emprestimos').innerHTML = rows.map(emp => `
    <tr>
      <td><strong>${String(emp.id || '').slice(0, 8)}</strong></td>
      <td><strong>${emp.cliente_nome}</strong><br><small>BI: ${emp.cliente_bi}</small></td>
      <td>${emp.descricao_penhor || emp.tipo}<br><small>Cap: ${fmtMoeda(emp.valor_principal)}</small></td>
      <td>${fmtMoeda(emp.valor_principal)}</td>
      <td>${fmtMoeda(emp.valor_total)}</td>
      <td><strong>${fmtMoeda(emp.saldo_devedor)}</strong></td>
      <td>${emp.data_vencimento || '-'}</td>
      <td><span class="badge ${String(emp.status || '').toUpperCase()}">${emp.status}</span></td>
      <td class="acoes-cell">
        ${emp.status === 'ativo' && estadoSessaoSupabase.roleView !== 'dono'
          ? `<button class="btn btn-primary" onclick="registarPagamentoOffline('${emp.id}', ${emp.saldo_devedor})">Pagar</button>`
          : '-'}
      </td>
    </tr>
  `).join('') || '<tr><td colspan="9">Nenhum empréstimo encontrado.</td></tr>';
}

document.getElementById('filtro-status-emp')?.addEventListener('change', carregarEmprestimos);
document.getElementById('busca-emprestimo')?.addEventListener('input', carregarEmprestimos);

async function aprovarEmprestimo(id) {
  if (!syncManager) return mostrarMensagem('Use a fila offline do Supabase ou API ativa.', 'err');
  await syncManager.enqueueMutation('emprestimos', 'upsert', { id, status: 'ativo' });
  mostrarMensagem('Empréstimo aprovado e enfileirado para sincronização.');
  carregarEmprestimos();
}

// Arranque inicial
verificarEstadoInicialAuth();