// server.js
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('./database/db');
const { lerFotosBI } = require('./services/ocrService');
const {
  MENSALIDADE_MT,
  DIAS_CICLO,
  gerarInstanciaId,
  hashSenha,
  verificarSenha,
  gerarCodigoRecuperacao,
  gerarChaveLicenca,
  validarChaveLicenca,
  avaliarEstadoLicenca
} = require('./services/authLicenseService');

const app = express();
const PORT = process.env.PORT || 3000;
const PROTO_LOCAL_MODE =
  String(process.env.PROTO_LOCAL_MODE || process.env.GITHUB_PROTO || '').toLowerCase() === 'true';

app.use(
  cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Session-Token']
  })
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Servir frontend e pastas de ficheiros locais
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/contratos', express.static(path.join(__dirname, 'contratos')));
app.use('/recibos', express.static(path.join(__dirname, 'recibos')));
app.use('/relatorios', express.static(path.join(__dirname, 'relatorios')));
app.use('/backups', express.static(path.join(__dirname, 'backups')));

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    modo: PROTO_LOCAL_MODE ? 'proto-local' : 'padrao',
    timestamp: new Date().toISOString()
  });
});

// Configuração de upload com Multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    let pasta = path.join(__dirname, 'uploads', 'bi');
    if (file.fieldname === 'foto_bem') {
      pasta = path.join(__dirname, 'uploads', 'penhores');
    }
    fs.mkdirSync(pasta, { recursive: true });
    cb(null, pasta);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    const nomeUnico = `${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
    cb(null, nomeUnico);
  }
});

const upload = multer({ storage });

// Funções auxiliares de datas e cálculos
function adicionarDias(dataBase, dias) {
  const d = new Date(`${String(dataBase).split('T')[0]}T00:00:00`);
  d.setDate(d.getDate() + Number(dias));
  return d.toISOString().split('T')[0];
}

function registarAuditoria(usuarioId, acao, entidade, entidadeId, detalhesObj) {
  try {
    db.prepare(`
      INSERT INTO auditoria_eventos (usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      usuarioId,
      acao,
      entidade,
      entidadeId ?? null,
      typeof detalhesObj === 'string' ? detalhesObj : JSON.stringify(detalhesObj || {})
    );
  } catch (_) {}
}

async function tentarGerarRecibo({
  codigoRecibo,
  tipoOperacao,
  emprestimo,
  cliente,
  valorPago,
  metodoPagamento,
  referenciaPagamento,
  saldoAposOperacao
}) {
  const reciboServicePath = path.join(__dirname, 'services', 'reciboService.js');
  if (!fs.existsSync(reciboServicePath)) return null;
  const { gerarReciboPDF } = require('./services/reciboService');
  return gerarReciboPDF({
    codigoRecibo,
    tipoOperacao,
    emprestimo,
    cliente,
    valorPago,
    metodoPagamento,
    referenciaPagamento,
    saldoAposOperacao
  });
}

function recalcularParcelasComCredito(emprestimoId, usuarioId, quitado, referenciaPagamento = null) {
  const parcelas = db.prepare(`
    SELECT * FROM prestacoes
    WHERE emprestimo_id = ? AND usuario_id = ?
    ORDER BY numero_parcela ASC
  `).all(emprestimoId, usuarioId);

  if (!parcelas.length) return;

  const hojeStr = new Date().toISOString().split('T')[0];

  if (quitado) {
    const updQuitada = db.prepare(`
      UPDATE prestacoes
      SET status = 'PAGA',
          valor_pago = valor_parcela,
          data_pagamento = COALESCE(data_pagamento, CURRENT_TIMESTAMP),
          referencia_pagamento = COALESCE(?, referencia_pagamento)
      WHERE id = ? AND usuario_id = ?
    `);
    for (const parc of parcelas) {
      updQuitada.run(referenciaPagamento || null, parc.id, usuarioId);
    }
    return;
  }

  const totalJaPagoRow = db.prepare(`
    SELECT COALESCE(SUM(valor_pago), 0) AS total_pago
    FROM pagamentos
    WHERE emprestimo_id = ?
      AND usuario_id = ?
      AND tipo_pagamento != 'RENOVACAO_JUROS'
      AND COALESCE(estornado, 0) = 0
  `).get(emprestimoId, usuarioId);

  let creditoDisponivel = Number(totalJaPagoRow?.total_pago || 0);

  const updParc = db.prepare(`
    UPDATE prestacoes
    SET status = ?,
        valor_pago = ?,
        data_pagamento = ?,
        referencia_pagamento = ?
    WHERE id = ? AND usuario_id = ?
  `);

  for (const parc of parcelas) {
    const valParc = Number(parc.valor_parcela || 0);
    if (creditoDisponivel >= valParc - 0.009) {
      updParc.run(
        'PAGA',
        valParc,
        parc.data_pagamento || new Date().toISOString(),
        referenciaPagamento || parc.referencia_pagamento || null,
        parc.id,
        usuarioId
      );
      creditoDisponivel = Number((creditoDisponivel - valParc).toFixed(2));
    } else {
      const pagoParcial = Number(Math.max(0, creditoDisponivel).toFixed(2));
      const statusPendente = (parc.data_vencimento && parc.data_vencimento < hojeStr) ? 'VENCIDA' : 'PENDENTE';
      updParc.run(statusPendente, pagoParcial, null, null, parc.id, usuarioId);
      creditoDisponivel = 0;
    }
  }
}

function calcularPlanoParcelamento({
  capital,
  prazoDias = 30,
  modalidade = 'UNICO',
  numPrestacoes = 1,
  tipoCalculo = 'JURO_FIXO_30',
  valorParcelaAlvo = null,
  dataInicioStr = new Date().toISOString().split('T')[0]
}) {
  const cap = Number(capital);
  const qtdParcelas = modalidade === 'PRESTACOES'
    ? Math.max(2, Math.min(60, Number(numPrestacoes) || 2))
    : 1;

  const diasTotais = Number(prazoDias) > 0
    ? Number(prazoDias)
    : (modalidade === 'PRESTACOES' ? qtdParcelas * 30 : 30);

  const intervaloDias = Math.max(1, Math.round(diasTotais / qtdParcelas));

  let totalDevido = 0;
  let jurosTotal = 0;
  let taxaEfetiva = 30.0;

  if (modalidade === 'PRESTACOES' && tipoCalculo === 'PARCELA_ALVO' && Number(valorParcelaAlvo) > 0) {
    const parcelaInformada = Number(valorParcelaAlvo);
    totalDevido = Number((parcelaInformada * qtdParcelas).toFixed(2));
    jurosTotal = Number((totalDevido - cap).toFixed(2));
    taxaEfetiva = cap > 0 ? Number(((jurosTotal / cap) * 100).toFixed(2)) : 30.0;
  } else {
    taxaEfetiva = 30.0;
    jurosTotal = Number((cap * 0.30).toFixed(2));
    totalDevido = Number((cap + jurosTotal).toFixed(2));
  }

  const vencimentoFinal = adicionarDias(dataInicioStr, diasTotais);
  const valorBaseParcela = Number((totalDevido / qtdParcelas).toFixed(2));

  const parcelas = [];
  let acumulado = 0;

  for (let i = 1; i <= qtdParcelas; i++) {
    const valorParcela = i === qtdParcelas
      ? Number((totalDevido - acumulado).toFixed(2))
      : valorBaseParcela;
    acumulado = Number((acumulado + valorParcela).toFixed(2));

    const dataVenc = i === qtdParcelas
      ? vencimentoFinal
      : adicionarDias(dataInicioStr, intervaloDias * i);

    parcelas.push({
      numero_parcela: i,
      valor_parcela: valorParcela,
      data_vencimento: dataVenc,
      status: 'PENDENTE'
    });
  }

  return {
    capital: Number(cap.toFixed(2)),
    taxa_juros: taxaEfetiva,
    valor_juros: jurosTotal,
    valor_total_devido: totalDevido,
    valor_parcela_media: valorBaseParcela,
    num_prestacoes: qtdParcelas,
    prazo_dias: diasTotais,
    data_vencimento: vencimentoFinal,
    parcelas
  };
}

function obterLicencaUsuario(usuarioId) {
  if (!usuarioId) return avaliarEstadoLicenca(null);
  const row = db.prepare(`SELECT * FROM licenca_sistema WHERE usuario_id = ?`).get(usuarioId);
  const avaliada = avaliarEstadoLicenca(row);
  if (PROTO_LOCAL_MODE) {
    return { ...avaliada, ativa: true, proto_local: true };
  }
  return avaliada;
}

function extrairToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return String(req.headers['x-session-token'] || '').trim();
}

// Middleware de autenticação + licença por conta
function autenticarEVerificarLicenca(req, res, next) {
  const caminhoOriginal = (req.originalUrl || req.url || '').split('?')[0];
  const caminhoRelativo = req.path || '';

  const rotasPublicasAuth = [
    '/api/health',
    '/api/auth/status',
    '/api/auth/cadastro',
    '/api/auth/login',
    '/api/auth/recuperar-senha',
    '/api/admin/gerar-chave'
  ];
  const rotasRelativasPublicas = [
    '/health',
    '/auth/status',
    '/auth/cadastro',
    '/auth/login',
    '/auth/recuperar-senha',
    '/admin/gerar-chave'
  ];

  if (
    rotasPublicasAuth.includes(caminhoOriginal) ||
    rotasRelativasPublicas.includes(caminhoRelativo)
  ) {
    return next();
  }

  const token = extrairToken(req);
  if (!token) {
    if (PROTO_LOCAL_MODE) {
      const primeiroUser = db.prepare(`SELECT id, nome, email FROM utilizadores ORDER BY id ASC LIMIT 1`).get();
      if (primeiroUser) {
        req.usuarioId = primeiroUser.id;
        req.utilizador = primeiroUser;
        return next();
      }
    }
    return res.status(401).json({
      erro: 'Sessão não iniciada. Faça login para aceder aos dados da conta.',
      codigo_auth: 'SEM_SESSAO'
    });
  }

  const sessao = db.prepare(`
    SELECT s.id, s.usuario_id, u.nome, u.email
    FROM sessoes s
    JOIN utilizadores u ON u.id = s.usuario_id
    WHERE s.token = ?
  `).get(token);

  if (!sessao) {
    return res.status(401).json({
      erro: 'Sessão inválida ou encerrada. Faça login novamente.',
      codigo_auth: 'SESSAO_INVALIDA'
    });
  }

  db.prepare(`UPDATE sessoes SET ultimo_acesso = CURRENT_TIMESTAMP WHERE id = ?`).run(sessao.id);
  req.usuarioId = sessao.usuario_id;
  req.utilizador = { id: sessao.usuario_id, nome: sessao.nome, email: sessao.email };

  const rotasLicencaLivres = ['/api/licenca/ativar'];
  const rotasRelativasLicencaLivres = ['/licenca/ativar'];
  if (
    PROTO_LOCAL_MODE ||
    rotasLicencaLivres.includes(caminhoOriginal) ||
    rotasRelativasLicencaLivres.includes(caminhoRelativo)
  ) {
    return next();
  }

  const lic = obterLicencaUsuario(req.usuarioId);
  if (!lic.configurada) {
    return res.status(402).json({
      erro: `Licença da conta não configurada. Inicie os ${DIAS_CICLO} dias gratuitos.`,
      codigo_bloqueio: 'SEM_CONTA',
      licenca: lic
    });
  }

  if (!lic.ativa) {
    return res.status(402).json({
      erro: `Período de acesso expirado. Mensalidade: ${MENSALIDADE_MT} MT. Ative a chave para o ID ${lic.instancia_id}.`,
      codigo_bloqueio: 'LICENCA_EXPIRADA',
      licenca: lic
    });
  }

  next();
}

app.use('/api', autenticarEVerificarLicenca);

function atualizarVencimentosAutomaticos(usuarioId) {
  const hoje = new Date().toISOString().split('T')[0];

  const vencidos = db.prepare(`
    SELECT id, penhor_id FROM emprestimos
    WHERE usuario_id = ? AND status = 'ATIVO' AND data_vencimento IS NOT NULL AND data_vencimento < ?
  `).all(usuarioId, hoje);

  const updEmp = db.prepare(`UPDATE emprestimos SET status = 'VENCIDO' WHERE id = ? AND usuario_id = ?`);
  const updPen = db.prepare(`
    UPDATE penhores SET status_penhor = 'ELEGIVEL_PENHORA'
    WHERE id = ? AND usuario_id = ? AND status_penhor = 'RETIDO_GARANTIA'
  `);

  for (const item of vencidos) {
    updEmp.run(item.id, usuarioId);
    if (item.penhor_id) updPen.run(item.penhor_id, usuarioId);
  }

  db.prepare(`
    UPDATE prestacoes
    SET status = 'VENCIDA'
    WHERE usuario_id = ? AND status = 'PENDENTE' AND data_vencimento IS NOT NULL AND data_vencimento < ?
  `).run(usuarioId, hoje);
}

function criarSessaoParaUsuario(usuarioId) {
  const token = db.gerarTokenSessao();
  db.prepare(`INSERT INTO sessoes (usuario_id, token) VALUES (?, ?)`).run(usuarioId, token);
  return token;
}

// ==========================================
// ROTA DO PAINEL ADMIN (GERADOR DE CHAVES REMOTO)
// ==========================================
app.post('/api/admin/gerar-chave', (req, res) => {
  try {
    const senhaEsperada = process.env.ADMIN_GERADOR_SENHA || 'admin1234';
    const { adminSenha, instanciaId, ciclo = 1 } = req.body || {};

    if (!adminSenha || adminSenha !== senhaEsperada) {
      return res.status(401).json({ erro: 'Senha de administrador inválida.' });
    }

    const idLimpo = String(instanciaId || '').trim().toUpperCase();
    if (!/^MC-[A-Z0-9]+$/.test(idLimpo)) {
      return res.status(400).json({ erro: 'ID da Microcrédito inválido (ex.: MC-D94CF70B).' });
    }

    const numCiclo = Math.max(1, Number(ciclo) || 1);
    const chave = gerarChaveLicenca(idLimpo, numCiclo);

    return res.json({
      instanciaId: idLimpo,
      ciclo: numCiclo,
      dias: DIAS_CICLO,
      mensalidade_mt: MENSALIDADE_MT,
      chave
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro ao gerar chave.', detalhe: err.message });
  }
});

// ==========================================
// ROTAS DE AUTENTICAÇÃO & LICENÇA (230 MT)
// ==========================================
app.get('/api/auth/status', (req, res) => {
  const token = extrairToken(req);
  let utilizador = null;
  let licenca = null;

  if (token) {
    const sessao = db.prepare(`
      SELECT s.usuario_id, u.nome, u.email
      FROM sessoes s
      JOIN utilizadores u ON u.id = s.usuario_id
      WHERE s.token = ?
    `).get(token);
    if (sessao) {
      utilizador = { id: sessao.usuario_id, nome: sessao.nome, email: sessao.email };
      licenca = obterLicencaUsuario(sessao.usuario_id);
    }
  }

  const temUsuarios = db.prepare(`SELECT COUNT(*) AS total FROM utilizadores`).get().total > 0;
  res.json({
    autenticado: Boolean(utilizador),
    utilizador,
    licenca,
    temUsuarios,
    proto_local: PROTO_LOCAL_MODE
  });
});

app.post('/api/auth/cadastro', (req, res) => {
  try {
    const { nome_microcredito, nome_admin, email, senha } = req.body;
    if (!nome_microcredito || !nome_admin || !email || !senha || String(senha).length < 4) {
      return res.status(400).json({
        erro: 'Preencha nome da microcrédito, responsável, email e senha (mín. 4 caracteres).'
      });
    }

    const emailNorm = String(email).trim().toLowerCase();
    const existe = db.prepare(`SELECT id FROM utilizadores WHERE email = ?`).get(emailNorm);
    if (existe) {
      return res.status(409).json({ erro: 'Já existe uma conta registada com este email.' });
    }

    const codigoRec = gerarCodigoRecuperacao();
    const hojeStr = new Date().toISOString().split('T')[0];
    const fimTrial = adicionarDias(hojeStr, DIAS_CICLO);

    let novoUsuarioId;
    const tx = db.transaction(() => {
      const userInfo = db.prepare(`
        INSERT INTO utilizadores (nome, email, senha_hash, codigo_recuperacao)
        VALUES (?, ?, ?, ?)
      `).run(nome_admin.trim(), emailNorm, hashSenha(senha), codigoRec);

      novoUsuarioId = userInfo.lastInsertRowid;

      let instanciaId = gerarInstanciaId();
      while (db.prepare(`SELECT id FROM licenca_sistema WHERE instancia_id = ?`).get(instanciaId)) {
        instanciaId = gerarInstanciaId();
      }

      db.prepare(`
        INSERT INTO licenca_sistema (
          usuario_id, nome_microcredito, instancia_id, data_inicio_trial, data_fim_acesso, mensalidade_mt
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(novoUsuarioId, nome_microcredito.trim(), instanciaId, hojeStr, fimTrial, MENSALIDADE_MT);
    });

    tx();
    const token = criarSessaoParaUsuario(novoUsuarioId);
    const lic = obterLicencaUsuario(novoUsuarioId);

    res.status(201).json({
      mensagem: `Conta criada! ${DIAS_CICLO} dias gratuitos ativados. Código de recuperação: ${codigoRec}`,
      token,
      utilizador: { id: novoUsuarioId, nome: nome_admin.trim(), email: emailNorm },
      codigo_recuperacao: codigoRec,
      licenca: lic
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao criar conta.', detalhe: err.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { email, senha } = req.body;
    const emailNorm = String(email || '').trim().toLowerCase();
    const user = db.prepare(`SELECT * FROM utilizadores WHERE email = ?`).get(emailNorm);

    if (!user || !verificarSenha(senha, user.senha_hash)) {
      return res.status(401).json({ erro: 'Email ou senha inválidos.' });
    }

    const token = criarSessaoParaUsuario(user.id);
    const lic = obterLicencaUsuario(user.id);

    res.json({
      mensagem: `Sessão iniciada para ${user.nome}.`,
      token,
      utilizador: { id: user.id, nome: user.nome, email: user.email },
      licenca: lic
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao iniciar sessão.', detalhe: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const token = extrairToken(req);
  if (token) {
    db.prepare(`DELETE FROM sessoes WHERE token = ?`).run(token);
  }
  res.json({ mensagem: 'Sessão terminada com sucesso.' });
});

app.post('/api/auth/recuperar-senha', (req, res) => {
  try {
    const { email, nome_microcredito, nova_senha } = req.body;
    if (!email || !nome_microcredito || !nova_senha || String(nova_senha).length < 4) {
      return res.status(400).json({
        erro: 'Informe email, nome da microcrédito e nova senha (mín. 4 caracteres).'
      });
    }

    const emailNorm = String(email).trim().toLowerCase();
    const nomeMcNorm = String(nome_microcredito).trim().replace(/\s+/g, ' ').toLowerCase();

    const user = db.prepare(`SELECT * FROM utilizadores WHERE email = ?`).get(emailNorm);
    if (!user) {
      return res.status(400).json({ erro: 'Nenhuma conta encontrada com este email.' });
    }

    const lic = db.prepare(`SELECT * FROM licenca_sistema WHERE usuario_id = ?`).get(user.id);
    const nomeRegistadoNorm = String(lic?.nome_microcredito || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();

    if (!lic || !nomeRegistadoNorm || nomeRegistadoNorm !== nomeMcNorm) {
      return res.status(400).json({ erro: 'Email ou nome da microcrédito não corresponde à conta.' });
    }

    db.prepare(`UPDATE utilizadores SET senha_hash = ? WHERE id = ?`).run(hashSenha(nova_senha), user.id);
    res.json({ mensagem: 'Senha redefinida com sucesso! Faça login com a nova senha.' });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao recuperar senha.', detalhe: err.message });
  }
});

app.post('/api/licenca/ativar', (req, res) => {
  try {
    const { chave } = req.body;
    const licRow = db.prepare(`SELECT * FROM licenca_sistema WHERE usuario_id = ?`).get(req.usuarioId);
    if (!licRow) {
      return res.status(400).json({ erro: 'Nenhuma licença encontrada para esta conta.' });
    }

    const validacao = validarChaveLicenca(licRow.instancia_id, chave);
    if (!validacao.valida) {
      return res.status(400).json({
        erro: `Chave inválida para o ID ${licRow.instancia_id}. Verifique o pagamento de ${MENSALIDADE_MT} MT e a chave gerada para este ID.`
      });
    }

    const hojeStr = new Date().toISOString().split('T')[0];
    const baseData = licRow.data_fim_acesso > hojeStr ? licRow.data_fim_acesso : hojeStr;
    const novoFim = adicionarDias(baseData, validacao.diasAdicionais);

    db.prepare(`
      UPDATE licenca_sistema
      SET data_fim_acesso = ?, chave_ativa = ?, atualizado_em = CURRENT_TIMESTAMP
      WHERE id = ? AND usuario_id = ?
    `).run(novoFim, String(chave).trim().toUpperCase(), licRow.id, req.usuarioId);

    res.json({
      mensagem: `Licença ativada (+${validacao.diasAdicionais} dias)! Válida até ${novoFim} (Mensalidade: ${MENSALIDADE_MT} MT).`,
      licenca: obterLicencaUsuario(req.usuarioId)
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao ativar chave de licença.', detalhe: err.message });
  }
});

app.post('/api/licenca/expirar-teste', (req, res) => {
  try {
    const licRow = db.prepare(`SELECT * FROM licenca_sistema WHERE usuario_id = ?`).get(req.usuarioId);
    if (!licRow) {
      return res.status(400).json({ erro: 'Nenhuma licença encontrada para esta conta.' });
    }

    const ontemStr = adicionarDias(new Date().toISOString().split('T')[0], -1);
    db.prepare(`
      UPDATE licenca_sistema
      SET data_fim_acesso = ?, atualizado_em = CURRENT_TIMESTAMP
      WHERE id = ? AND usuario_id = ?
    `).run(ontemStr, licRow.id, req.usuarioId);

    const licAtualizada = obterLicencaUsuario(req.usuarioId);
    res.json({
      mensagem: `Prazo definido como expirado (${ontemStr}) para teste. ID da conta: ${licRow.instancia_id} (${MENSALIDADE_MT} MT).`,
      licenca: licAtualizada
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao expirar licença de teste.', detalhe: err.message });
  }
});

// ==========================================
// ROTA DE OCR DO BI (FRENTE E VERSO)
// ==========================================
app.post(
  '/api/ocr-bi',
  upload.fields([
    { name: 'bi_frente', maxCount: 1 },
    { name: 'bi_verso', maxCount: 1 }
  ]),
  async (req, res) => {
    try {
      const frente = req.files?.bi_frente?.[0];
      const verso = req.files?.bi_verso?.[0];

      if (!frente && !verso) {
        return res.status(400).json({ erro: 'Nenhuma imagem do BI enviada (frente ou verso).' });
      }

      const caminhosDisco = [frente?.path, verso?.path].filter(Boolean);
      const resultado = await lerFotosBI(caminhosDisco);

      res.json({
        frente_url: frente ? `/uploads/bi/${frente.filename}` : null,
        verso_url: verso ? `/uploads/bi/${verso.filename}` : null,
        ...resultado
      });
    } catch (err) {
      res.status(500).json({ erro: 'Erro ao processar OCR do BI.', detalhe: err.message });
    }
  }
);

// ==========================================
// ROTAS DE CLIENTES (ISOLADAS POR usuario_id)
// ==========================================
app.get('/api/clientes', (req, res) => {
  const busca = (req.query.busca || '').trim();
  if (busca) {
    const like = `%${busca}%`;
    const rows = db.prepare(`
      SELECT * FROM clientes
      WHERE usuario_id = ? AND (nome_completo LIKE ? OR numero_bi LIKE ? OR telefone_principal LIKE ?)
      ORDER BY id DESC
    `).all(req.usuarioId, like, like, like);
    return res.json(rows);
  }
  const rows = db.prepare(`SELECT * FROM clientes WHERE usuario_id = ? ORDER BY id DESC`).all(req.usuarioId);
  res.json(rows);
});

app.post(
  '/api/clientes',
  upload.fields([
    { name: 'bi_frente', maxCount: 1 },
    { name: 'bi_verso', maxCount: 1 }
  ]),
  (req, res) => {
    try {
      const {
        nome_completo,
        numero_bi,
        data_nascimento,
        data_emissao_bi,
        data_validade_bi,
        genero,
        naturalidade,
        telefone_principal,
        telefone_alternativo,
        endereco,
        observacoes,
        bi_frente_existente,
        bi_verso_existente
      } = req.body;

      if (!nome_completo || !numero_bi || !telefone_principal || !endereco) {
        return res.status(400).json({
          erro: 'Preencha os campos obrigatórios: Nome completo, Número do BI, Telefone e Endereço.'
        });
      }

      const biFrentePath = req.files?.bi_frente?.[0]
        ? `/uploads/bi/${req.files.bi_frente[0].filename}`
        : (bi_frente_existente || null);

      const biVersoPath = req.files?.bi_verso?.[0]
        ? `/uploads/bi/${req.files.bi_verso[0].filename}`
        : (bi_verso_existente || null);

      const stmt = db.prepare(`
        INSERT INTO clientes (
          usuario_id, nome_completo, numero_bi, data_nascimento, data_emissao_bi, data_validade_bi,
          genero, naturalidade, telefone_principal, telefone_alternativo, endereco,
          bi_frente_path, bi_verso_path, observacoes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const info = stmt.run(
        req.usuarioId,
        nome_completo.trim(),
        numero_bi.trim().toUpperCase(),
        data_nascimento || null,
        data_emissao_bi || null,
        data_validade_bi || null,
        genero || null,
        naturalidade || null,
        telefone_principal.trim(),
        telefone_alternativo || null,
        endereco.trim(),
        biFrentePath,
        biVersoPath,
        observacoes || null
      );

      const cliente = db.prepare(`SELECT * FROM clientes WHERE id = ? AND usuario_id = ?`).get(info.lastInsertRowid, req.usuarioId);
      res.status(201).json(cliente);
    } catch (err) {
      if (err.message.includes('UNIQUE constraint failed')) {
        return res.status(409).json({ erro: 'Já existe um cliente cadastrado com este número de BI nesta conta.' });
      }
      res.status(500).json({ erro: 'Erro ao cadastrar cliente.', detalhe: err.message });
    }
  }
);

// ==========================================
// ROTAS DE SIMULAÇÃO, PROPOSTAS, PENHORES E EMPRÉSTIMOS
// ==========================================
app.post('/api/simulacao-parcelas', (req, res) => {
  try {
    const {
      valor_solicitado,
      prazo_dias = 30,
      modalidade_pagamento = 'PRESTACOES',
      num_prestacoes = 12,
      tipo_calculo_parcela = 'JURO_FIXO_30',
      valor_parcela_alvo = null
    } = req.body || {};

    const capital = Number(valor_solicitado);
    if (!capital || capital <= 0) {
      return res.status(400).json({ erro: 'Informe um valor de capital válido.' });
    }

    const plano = calcularPlanoParcelamento({
      capital,
      prazoDias: prazo_dias,
      modalidade: modalidade_pagamento,
      numPrestacoes: num_prestacoes,
      tipoCalculo: tipo_calculo_parcela,
      valorParcelaAlvo: valor_parcela_alvo
    });

    res.json(plano);
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao simular parcelas.', detalhe: err.message });
  }
});

app.get('/api/emprestimos', (req, res) => {
  atualizarVencimentosAutomaticos(req.usuarioId);
  const status = req.query.status;

  let sql = `
    SELECT
      e.*,
      c.nome_completo AS cliente_nome,
      c.numero_bi AS cliente_bi,
      c.telefone_principal AS cliente_telefone,
      c.telefone_alternativo AS cliente_telefone_alt,
      p.descricao_bem,
      p.categoria AS categoria_bem,
      p.numero_serie AS serie_bem,
      p.valor_avaliado AS valor_penhor,
      p.status_penhor,
      p.foto_bem_path
    FROM emprestimos e
    JOIN clientes c ON c.id = e.cliente_id AND c.usuario_id = e.usuario_id
    JOIN penhores p ON p.id = e.penhor_id AND p.usuario_id = e.usuario_id
    WHERE e.usuario_id = ?
  `;
  const params = [req.usuarioId];
  if (status && status !== 'TODOS') {
    sql += ` AND e.status = ?`;
    params.push(status);
  }
  sql += ` ORDER BY e.id DESC`;

  const rows = db.prepare(sql).all(...params);
  res.json(rows);
});

app.get('/api/emprestimos/:id/prestacoes', (req, res) => {
  atualizarVencimentosAutomaticos(req.usuarioId);
  const emp = db.prepare(`SELECT id FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(req.params.id, req.usuarioId);
  if (!emp) return res.status(404).json({ erro: 'Empréstimo não encontrado.' });

  const rows = db.prepare(`
    SELECT * FROM prestacoes WHERE emprestimo_id = ? AND usuario_id = ? ORDER BY numero_parcela ASC
  `).all(req.params.id, req.usuarioId);
  res.json(rows);
});

app.get('/api/emprestimos/:id/pagamentos', (req, res) => {
  const emp = db.prepare(`SELECT id FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(req.params.id, req.usuarioId);
  if (!emp) return res.status(404).json({ erro: 'Empréstimo não encontrado.' });

  const rows = db.prepare(`
    SELECT * FROM pagamentos WHERE emprestimo_id = ? AND usuario_id = ? ORDER BY id DESC
  `).all(req.params.id, req.usuarioId);
  res.json(rows);
});

app.post('/api/emprestimos', upload.single('foto_bem'), (req, res) => {
  try {
    const {
      cliente_id,
      valor_solicitado,
      prazo_dias = 30,
      modalidade_pagamento = 'UNICO',
      num_prestacoes = 1,
      tipo_calculo_parcela = 'JURO_FIXO_30',
      valor_parcela_alvo = null,
      metodo_pagamento = 'Numerário',
      descricao_bem,
      categoria_bem,
      marca_modelo,
      numero_serie,
      estado_conservacao,
      valor_avaliado
    } = req.body;

    const capital = Number(valor_solicitado);
    const avaliacao = Number(valor_avaliado);

    if (!cliente_id || !capital || capital <= 0 || !descricao_bem || !avaliacao || avaliacao <= 0) {
      return res.status(400).json({
        erro: 'Informe cliente, valor solicitado, descrição do bem em penhor e valor avaliado.'
      });
    }

    const cliente = db.prepare(`SELECT id FROM clientes WHERE id = ? AND usuario_id = ?`).get(cliente_id, req.usuarioId);
    if (!cliente) {
      return res.status(404).json({ erro: 'Cliente não encontrado nesta conta.' });
    }

    const plano = calcularPlanoParcelamento({
      capital,
      prazoDias: prazo_dias,
      modalidade: modalidade_pagamento,
      numPrestacoes: num_prestacoes,
      tipoCalculo: tipo_calculo_parcela,
      valorParcelaAlvo: valor_parcela_alvo
    });

    const codigoContrato = `CTR-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
    const fotoBemPath = req.file ? `/uploads/penhores/${req.file.filename}` : null;

    const criarTransacao = db.transaction(() => {
      const penhorInfo = db.prepare(`
        INSERT INTO penhores (
          usuario_id, cliente_id, descricao_bem, categoria, marca_modelo, numero_serie,
          estado_conservacao, valor_avaliado, foto_bem_path, status_penhor
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'EM_AVALIACAO')
      `).run(
        req.usuarioId,
        cliente_id,
        descricao_bem.trim(),
        categoria_bem || 'Geral',
        marca_modelo || null,
        numero_serie || null,
        estado_conservacao || 'Bom',
        avaliacao,
        fotoBemPath
      );

      const empInfo = db.prepare(`
        INSERT INTO emprestimos (
          usuario_id, codigo_contrato, cliente_id, penhor_id, valor_solicitado, taxa_juros,
          valor_juros, valor_total_devido, saldo_devedor, modalidade_pagamento,
          num_prestacoes, prazo_dias, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDENTE')
      `).run(
        req.usuarioId,
        codigoContrato,
        cliente_id,
        penhorInfo.lastInsertRowid,
        plano.capital,
        plano.taxa_juros,
        plano.valor_juros,
        plano.valor_total_devido,
        plano.valor_total_devido,
        modalidade_pagamento,
        plano.num_prestacoes,
        plano.prazo_dias
      );

      return empInfo.lastInsertRowid;
    });

    const novoId = criarTransacao();
    const criado = db.prepare(`SELECT * FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(novoId, req.usuarioId);
    registarAuditoria(req.usuarioId, 'CRIAR_PROPOSTA', 'emprestimos', novoId, {
      codigo_contrato: codigoContrato,
      capital: plano.capital,
      total: plano.valor_total_devido
    });
    res.status(201).json({ ...criado, metodo_pagamento, plano_parcelas: plano.parcelas });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao criar proposta de empréstimo.', detalhe: err.message });
  }
});

app.post('/api/emprestimos/:id/aprovar', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const emp = db.prepare(`SELECT * FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(id, req.usuarioId);
    if (!emp) return res.status(404).json({ erro: 'Empréstimo não encontrado.' });
    if (emp.status !== 'PENDENTE') {
      return res.status(400).json({ erro: `Apenas propostas PENDENTES podem ser aprovadas (atual: ${emp.status}).` });
    }

    const hojeStr = new Date().toISOString().split('T')[0];
    const plano = calcularPlanoParcelamento({
      capital: emp.valor_solicitado,
      prazoDias: emp.prazo_dias || 30,
      modalidade: emp.modalidade_pagamento || 'UNICO',
      numPrestacoes: emp.num_prestacoes || 1,
      tipoCalculo: 'PARCELA_ALVO',
      valorParcelaAlvo: Number((Number(emp.valor_total_devido) / Math.max(1, Number(emp.num_prestacoes) || 1)).toFixed(2)),
      dataInicioStr: hojeStr
    });

    const aprovarTx = db.transaction(() => {
      db.prepare(`
        UPDATE emprestimos
        SET status = 'ATIVO',
            data_aprovacao = CURRENT_TIMESTAMP,
            data_vencimento = ?
        WHERE id = ? AND usuario_id = ?
      `).run(plano.data_vencimento, id, req.usuarioId);

      db.prepare(`
        UPDATE penhores SET status_penhor = 'RETIDO_GARANTIA' WHERE id = ? AND usuario_id = ?
      `).run(emp.penhor_id, req.usuarioId);

      db.prepare(`DELETE FROM prestacoes WHERE emprestimo_id = ? AND usuario_id = ?`).run(id, req.usuarioId);

      const insPrest = db.prepare(`
        INSERT INTO prestacoes (usuario_id, emprestimo_id, numero_parcela, valor_parcela, data_vencimento, status)
        VALUES (?, ?, ?, ?, ?, 'PENDENTE')
      `);

      for (const p of plano.parcelas) {
        insPrest.run(req.usuarioId, id, p.numero_parcela, p.valor_parcela, p.data_vencimento);
      }
    });

    aprovarTx();

    let contratoPdfPath = emp.contrato_pdf_path;
    const pdfServicePath = path.join(__dirname, 'services', 'pdfService.js');
    if (fs.existsSync(pdfServicePath)) {
      const { gerarContratoPDF } = require('./services/pdfService');
      const cliente = db.prepare(`SELECT * FROM clientes WHERE id = ? AND usuario_id = ?`).get(emp.cliente_id, req.usuarioId);
      const penhor = db.prepare(`SELECT * FROM penhores WHERE id = ? AND usuario_id = ?`).get(emp.penhor_id, req.usuarioId);
      const empAtualizado = db.prepare(`SELECT * FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(id, req.usuarioId);
      const prestacoes = db.prepare(`SELECT * FROM prestacoes WHERE emprestimo_id = ? AND usuario_id = ? ORDER BY numero_parcela ASC`).all(id, req.usuarioId);

      contratoPdfPath = await gerarContratoPDF({
        emprestimo: empAtualizado,
        cliente,
        penhor,
        prestacoes
      });

      db.prepare(`UPDATE emprestimos SET contrato_pdf_path = ? WHERE id = ? AND usuario_id = ?`).run(contratoPdfPath, id, req.usuarioId);
    }

    registarAuditoria(req.usuarioId, 'APROVAR_EMPRESTIMO', 'emprestimos', id, {
      codigo_contrato: emp.codigo_contrato,
      vencimento: plano.data_vencimento
    });

    res.json({
      mensagem: `Empréstimo ${emp.codigo_contrato} aprovado! Vencimento: ${plano.data_vencimento}.`,
      contrato_pdf_path: contratoPdfPath
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao aprovar empréstimo.', detalhe: err.message });
  }
});

app.post('/api/emprestimos/:id/pagar', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { valor_pago, metodo_pagamento = 'Numerário', referencia_pagamento = null } = req.body;
    const pago = Number(valor_pago);

    if (!pago || pago <= 0) {
      return res.status(400).json({ erro: 'Informe um valor de pagamento válido.' });
    }

    const emp = db.prepare(`SELECT * FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(id, req.usuarioId);
    if (!emp) return res.status(404).json({ erro: 'Empréstimo não encontrado.' });
    if (!['ATIVO', 'VENCIDO'].includes(emp.status)) {
      return res.status(400).json({ erro: `Empréstimo com estado ${emp.status} não aceita pagamentos.` });
    }

    const novoSaldo = Number(Math.max(0, Number(emp.saldo_devedor) - pago).toFixed(2));
    const quitado = novoSaldo <= 0.009;
    const saldoFinal = quitado ? 0 : novoSaldo;
    const refLimpa = referencia_pagamento ? String(referencia_pagamento).trim() : null;
    const tipoPag = emp.modalidade_pagamento === 'PRESTACOES' ? 'PRESTACAO' : 'QUITACAO_TOTAL';

    const pagarTx = db.transaction(() => {
      db.prepare(`
        INSERT INTO pagamentos (
          usuario_id, emprestimo_id, valor_pago, tipo_pagamento, metodo_pagamento, referencia_pagamento
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(req.usuarioId, id, pago, tipoPag, metodo_pagamento, refLimpa);

      db.prepare(`
        UPDATE emprestimos
        SET saldo_devedor = ?,
            status = ?
        WHERE id = ? AND usuario_id = ?
      `).run(saldoFinal, quitado ? 'LIQUIDADO' : emp.status, id, req.usuarioId);

      recalcularParcelasComCredito(id, req.usuarioId, quitado, refLimpa);

      if (quitado && emp.penhor_id) {
        db.prepare(`UPDATE penhores SET status_penhor = 'DEVOLVIDO_CLIENTE' WHERE id = ? AND usuario_id = ?`).run(emp.penhor_id, req.usuarioId);
      }
    });

    pagarTx();

    const cliente = db.prepare(`SELECT * FROM clientes WHERE id = ? AND usuario_id = ?`).get(emp.cliente_id, req.usuarioId);
    const codigoRecibo = `REC-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
    let reciboPdfPath = null;
    try {
      reciboPdfPath = await tentarGerarRecibo({
        codigoRecibo,
        tipoOperacao: quitado ? 'Liquidação de Contrato' : 'Pagamento de Empréstimo / Parcela',
        emprestimo: emp,
        cliente,
        valorPago: pago,
        metodoPagamento: metodo_pagamento,
        referenciaPagamento: refLimpa,
        saldoAposOperacao: saldoFinal
      });
    } catch (_) {}

    registarAuditoria(req.usuarioId, 'PAGAR_EMPRESTIMO', 'emprestimos', id, {
      codigo_contrato: emp.codigo_contrato,
      valor_pago: pago,
      metodo: metodo_pagamento,
      referencia: refLimpa,
      saldo_final: saldoFinal
    });

    res.json({
      mensagem: quitado
        ? `Contrato ${emp.codigo_contrato} LIQUIDADO! Penhor liberado para devolução.`
        : `Pagamento de ${pago.toFixed(2)} MT registado. Saldo restante: ${saldoFinal.toFixed(2)} MT.`,
      saldo_devedor: saldoFinal,
      quitado,
      recibo_pdf_path: reciboPdfPath
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao registar pagamento.', detalhe: err.message });
  }
});

app.post('/api/emprestimos/:id/renovar', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const {
      valor_juros_pago,
      metodo_pagamento = 'Numerário',
      referencia_pagamento = null,
      observacao
    } = req.body;
    const pago = Number(valor_juros_pago);

    const emp = db.prepare(`SELECT * FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(id, req.usuarioId);
    if (!emp) return res.status(404).json({ erro: 'Empréstimo não encontrado.' });
    if (!['ATIVO', 'VENCIDO'].includes(emp.status)) {
      return res.status(400).json({ erro: `Apenas empréstimos ATIVOS ou VENCIDOS podem ser renovados (atual: ${emp.status}).` });
    }

    const jurosObrigatorios30 = Number((Number(emp.valor_solicitado) * 0.30).toFixed(2));
    if (!pago || pago + 0.009 < jurosObrigatorios30) {
      return res.status(400).json({
        erro: `Para renovar por mais ${DIAS_CICLO} dias, é obrigatório pagar no mínimo os 30% de juros (${jurosObrigatorios30.toFixed(2)} MT).`
      });
    }

    const hojeStr = new Date().toISOString().split('T')[0];
    const baseData = emp.data_vencimento && emp.data_vencimento > hojeStr ? emp.data_vencimento : hojeStr;
    const novoVencimento = adicionarDias(baseData, DIAS_CICLO);
    const novoJurosCiclo = Number((Number(emp.valor_solicitado) * 0.30).toFixed(2));
    const novoTotalCiclo = Number((Number(emp.valor_solicitado) + novoJurosCiclo).toFixed(2));
    const refLimpa = referencia_pagamento ? String(referencia_pagamento).trim() : null;

    const renovarTx = db.transaction(() => {
      db.prepare(`
        INSERT INTO pagamentos (
          usuario_id, emprestimo_id, valor_pago, tipo_pagamento, metodo_pagamento, referencia_pagamento, observacao
        ) VALUES (?, ?, ?, 'RENOVACAO_JUROS', ?, ?, ?)
      `).run(
        req.usuarioId,
        id,
        pago,
        metodo_pagamento,
        refLimpa,
        observacao || `Renovação +${DIAS_CICLO} dias (30% juros)`
      );

      db.prepare(`
        INSERT INTO renovacoes (
          usuario_id, emprestimo_id, valor_juros_pago, novo_vencimento, metodo_pagamento, observacao
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(req.usuarioId, id, pago, novoVencimento, metodo_pagamento, observacao || null);

      db.prepare(`
        UPDATE emprestimos
        SET valor_juros = ?,
            valor_total_devido = ?,
            saldo_devedor = ?,
            data_vencimento = ?,
            status = 'ATIVO'
        WHERE id = ? AND usuario_id = ?
      `).run(novoJurosCiclo, novoTotalCiclo, novoTotalCiclo, novoVencimento, id, req.usuarioId);

      db.prepare(`
        UPDATE penhores SET status_penhor = 'RETIDO_GARANTIA' WHERE id = ? AND usuario_id = ?
      `).run(emp.penhor_id, req.usuarioId);
    });

    renovarTx();

    const cliente = db.prepare(`SELECT * FROM clientes WHERE id = ? AND usuario_id = ?`).get(emp.cliente_id, req.usuarioId);
    const codigoRecibo = `REN-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
    let reciboPdfPath = null;
    try {
      reciboPdfPath = await tentarGerarRecibo({
        codigoRecibo,
        tipoOperacao: `Renovação +${DIAS_CICLO} Dias (30% Juros)`,
        emprestimo: emp,
        cliente,
        valorPago: pago,
        metodoPagamento: metodo_pagamento,
        referenciaPagamento: refLimpa,
        saldoAposOperacao: novoTotalCiclo
      });
    } catch (_) {}

    registarAuditoria(req.usuarioId, 'RENOVAR_EMPRESTIMO', 'emprestimos', id, {
      codigo_contrato: emp.codigo_contrato,
      juros_pago: pago,
      novo_vencimento: novoVencimento,
      referencia: refLimpa
    });

    res.json({
      mensagem: `Empréstimo ${emp.codigo_contrato} renovado com sucesso! Novo vencimento: ${novoVencimento}.`,
      novo_vencimento: novoVencimento,
      recibo_pdf_path: reciboPdfPath
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao renovar empréstimo.', detalhe: err.message });
  }
});

// ==========================================
// DEVEDORES & EXECUÇÃO DE PENHOR
// ==========================================
app.get('/api/devedores', (req, res) => {
  atualizarVencimentosAutomaticos(req.usuarioId);
  const hoje = new Date().toISOString().split('T')[0];

  const rows = db.prepare(`
    SELECT
      e.*,
      c.nome_completo AS cliente_nome,
      c.numero_bi AS cliente_bi,
      c.telefone_principal AS cliente_telefone,
      p.descricao_bem,
      p.valor_avaliado AS valor_penhor,
      p.status_penhor
    FROM emprestimos e
    JOIN clientes c ON c.id = e.cliente_id AND c.usuario_id = e.usuario_id
    JOIN penhores p ON p.id = e.penhor_id AND p.usuario_id = e.usuario_id
    WHERE e.usuario_id = ? AND e.status IN ('VENCIDO', 'EXECUTADO')
    ORDER BY e.data_vencimento ASC
  `).all(req.usuarioId);

  const enriquecidos = rows.map(r => {
    let diasAtraso = 0;
    if (r.data_vencimento) {
      const diffMs = new Date(`${hoje}T00:00:00`) - new Date(`${String(r.data_vencimento).split('T')[0]}T00:00:00`);
      diasAtraso = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
    }
    return { ...r, dias_atraso: diasAtraso };
  });

  res.json(enriquecidos);
});

app.post('/api/emprestimos/:id/executar-penhor', (req, res) => {
  try {
    const id = Number(req.params.id);
    const emp = db.prepare(`SELECT * FROM emprestimos WHERE id = ? AND usuario_id = ?`).get(id, req.usuarioId);
    if (!emp) return res.status(404).json({ erro: 'Empréstimo não encontrado.' });
    if (emp.status === 'LIQUIDADO') {
      return res.status(400).json({ erro: 'Empréstimo já liquidado; não é possível executar penhor.' });
    }

    const execTx = db.transaction(() => {
      db.prepare(`UPDATE emprestimos SET status = 'EXECUTADO' WHERE id = ? AND usuario_id = ?`).run(id, req.usuarioId);
      db.prepare(`UPDATE penhores SET status_penhor = 'EXECUTADO' WHERE id = ? AND usuario_id = ?`).run(emp.penhor_id, req.usuarioId);
    });

    execTx();
    registarAuditoria(req.usuarioId, 'EXECUTAR_PENHOR', 'emprestimos', id, {
      codigo_contrato: emp.codigo_contrato,
      penhor_id: emp.penhor_id
    });
    res.json({ mensagem: `Penhor do contrato ${emp.codigo_contrato} marcado como EXECUTADO.` });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao executar penhor.', detalhe: err.message });
  }
});

// ==========================================
// DASHBOARD, FECHO DE CAIXA, RELATÓRIO MENSAL & BACKUP
// ==========================================
app.get('/api/dashboard', (req, res) => {
  atualizarVencimentosAutomaticos(req.usuarioId);

  const capitalEmprestado = db.prepare(`
    SELECT COALESCE(SUM(valor_solicitado), 0) AS total
    FROM emprestimos WHERE usuario_id = ? AND status != 'PENDENTE'
  `).get(req.usuarioId).total;

  const saldoAReceber = db.prepare(`
    SELECT COALESCE(SUM(saldo_devedor), 0) AS total
    FROM emprestimos WHERE usuario_id = ? AND status IN ('ATIVO', 'VENCIDO')
  `).get(req.usuarioId).total;

  const totalRecebido = db.prepare(`
    SELECT COALESCE(SUM(valor_pago), 0) AS total
    FROM pagamentos WHERE usuario_id = ? AND COALESCE(estornado, 0) = 0
  `).get(req.usuarioId).total;

  const valorEmPenhor = db.prepare(`
    SELECT COALESCE(SUM(valor_avaliado), 0) AS total
    FROM penhores WHERE usuario_id = ? AND status_penhor IN ('RETIDO_GARANTIA', 'ELEGIVEL_PENHORA')
  `).get(req.usuarioId).total;

  const ativos = db.prepare(`SELECT COUNT(*) AS total FROM emprestimos WHERE usuario_id = ? AND status = 'ATIVO'`).get(req.usuarioId).total;
  const pendentes = db.prepare(`SELECT COUNT(*) AS total FROM emprestimos WHERE usuario_id = ? AND status = 'PENDENTE'`).get(req.usuarioId).total;
  const vencidos = db.prepare(`SELECT COUNT(*) AS total FROM emprestimos WHERE usuario_id = ? AND status = 'VENCIDO'`).get(req.usuarioId).total;
  const clientes = db.prepare(`SELECT COUNT(*) AS total FROM clientes WHERE usuario_id = ?`).get(req.usuarioId).total;

  res.json({
    capital_emprestado: capitalEmprestado,
    saldo_a_receber: saldoAReceber,
    total_recebido: totalRecebido,
    valor_em_penhor: valorEmPenhor,
    emprestimos_ativos: ativos,
    propostas_pendentes: pendentes,
    emprestimos_vencidos: vencidos,
    total_clientes: clientes
  });
});

app.get('/api/fecho-caixa', (req, res) => {
  atualizarVencimentosAutomaticos(req.usuarioId);
  const hojeStr = new Date().toISOString().split('T')[0];
  const limite7Dias = adicionarDias(hojeStr, 7);

  const porMetodo = db.prepare(`
    SELECT
      COALESCE(metodo_pagamento, 'Numerário') AS metodo_pagamento,
      COUNT(*) AS qtd,
      COALESCE(SUM(valor_pago), 0) AS total
    FROM pagamentos
    WHERE usuario_id = ?
      AND COALESCE(estornado, 0) = 0
      AND date(data_pagamento) = date('now', 'localtime')
    GROUP BY COALESCE(metodo_pagamento, 'Numerário')
    ORDER BY total DESC
  `).all(req.usuarioId);

  const totalHoje = porMetodo.reduce((acc, m) => acc + Number(m.total || 0), 0);

  const parcelasVencidas = db.prepare(`
    SELECT
      pr.*,
      e.codigo_contrato,
      c.nome_completo AS cliente_nome
    FROM prestacoes pr
    JOIN emprestimos e ON e.id = pr.emprestimo_id AND e.usuario_id = pr.usuario_id
    JOIN clientes c ON c.id = e.cliente_id AND c.usuario_id = e.usuario_id
    WHERE pr.usuario_id = ?
      AND pr.status = 'VENCIDA'
      AND e.status IN ('ATIVO', 'VENCIDO')
    ORDER BY pr.data_vencimento ASC
    LIMIT 25
  `).all(req.usuarioId);

  const proximosVencimentos = db.prepare(`
    SELECT
      pr.*,
      e.codigo_contrato,
      c.nome_completo AS cliente_nome
    FROM prestacoes pr
    JOIN emprestimos e ON e.id = pr.emprestimo_id AND e.usuario_id = pr.usuario_id
    JOIN clientes c ON c.id = e.cliente_id AND c.usuario_id = e.usuario_id
    WHERE pr.usuario_id = ?
      AND pr.status = 'PENDENTE'
      AND e.status IN ('ATIVO', 'VENCIDO')
      AND pr.data_vencimento >= ?
      AND pr.data_vencimento <= ?
    ORDER BY pr.data_vencimento ASC
    LIMIT 25
  `).all(req.usuarioId, hojeStr, limite7Dias);

  res.json({
    data: hojeStr,
    total_hoje: totalHoje,
    por_metodo: porMetodo,
    parcelas_vencidas: parcelasVencidas,
    proximos_vencimentos: proximosVencimentos
  });
});

app.get('/api/relatorio-mensal', async (req, res) => {
  try {
    atualizarVencimentosAutomaticos(req.usuarioId);
    const mesRaw = String(req.query.mes || '').trim();
    const mesRef = /^\d{4}-\d{2}$/.test(mesRaw)
      ? mesRaw
      : new Date().toISOString().slice(0, 7);

    const novosClientes = db.prepare(`
      SELECT COUNT(*) AS total FROM clientes
      WHERE usuario_id = ? AND strftime('%Y-%m', criado_em) = ?
    `).get(req.usuarioId, mesRef).total;

    const emprestimosMes = db.prepare(`
      SELECT e.*, c.nome_completo AS cliente_nome
      FROM emprestimos e
      JOIN clientes c ON c.id = e.cliente_id AND c.usuario_id = e.usuario_id
      WHERE e.usuario_id = ?
        AND e.status != 'PENDENTE'
        AND COALESCE(substr(e.data_aprovacao, 1, 7), substr(e.data_proposta, 1, 7)) = ?
      ORDER BY e.id DESC
    `).all(req.usuarioId, mesRef);

    const capitalAprovado = emprestimosMes.reduce((acc, e) => acc + Number(e.valor_solicitado || 0), 0);

    const pagamentosMes = db.prepare(`
      SELECT p.*, e.codigo_contrato, c.nome_completo AS cliente_nome
      FROM pagamentos p
      JOIN emprestimos e ON e.id = p.emprestimo_id AND e.usuario_id = p.usuario_id
      JOIN clientes c ON c.id = e.cliente_id AND c.usuario_id = e.usuario_id
      WHERE p.usuario_id = ?
        AND COALESCE(p.estornado, 0) = 0
        AND substr(p.data_pagamento, 1, 7) = ?
      ORDER BY p.id DESC
    `).all(req.usuarioId, mesRef);

    const totalRecebidoMes = pagamentosMes.reduce((acc, p) => acc + Number(p.valor_pago || 0), 0);

    const penhoresExecutados = db.prepare(`
      SELECT COUNT(*) AS total FROM emprestimos
      WHERE usuario_id = ?
        AND status = 'EXECUTADO'
        AND substr(COALESCE(data_vencimento, data_aprovacao, data_proposta), 1, 7) = ?
    `).get(req.usuarioId, mesRef).total;

    const licRow = db.prepare(`SELECT nome_microcredito FROM licenca_sistema WHERE usuario_id = ?`).get(req.usuarioId);
    const { gerarRelatorioMensalPDF } = require('./services/relatorioMensalService');

    const pdfUrl = await gerarRelatorioMensalPDF({
      mesReferencia: mesRef,
      nomeMicrocredito: licRow?.nome_microcredito || 'Microcrédito',
      resumo: {
        novos_clientes: novosClientes,
        emprestimos_aprovados: emprestimosMes.length,
        capital_aprovado: capitalAprovado,
        total_recebido_mes: totalRecebidoMes,
        penhores_executados: penhoresExecutados
      },
      pagamentosMes,
      emprestimosMes
    });

    registarAuditoria(req.usuarioId, 'RELATORIO_MENSAL_PDF', 'relatorios', null, {
      mes: mesRef,
      pdf: pdfUrl
    });

    res.json({
      mes: mesRef,
      pdf_url: pdfUrl,
      resumo: {
        novos_clientes: novosClientes,
        emprestimos_aprovados: emprestimosMes.length,
        capital_aprovado: capitalAprovado,
        total_recebido_mes: totalRecebidoMes,
        penhores_executados: penhoresExecutados
      }
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao gerar relatório mensal em PDF.', detalhe: err.message });
  }
});

app.post('/api/backup', (req, res) => {
  try {
    const pastaBackups = path.join(__dirname, 'backups');
    fs.mkdirSync(pastaBackups, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const nomeArquivo = `backup-conta-${req.usuarioId}-${stamp}.json`;
    const destino = path.join(pastaBackups, nomeArquivo);

    const payload = {
      gerado_em: new Date().toISOString(),
      usuario_id: req.usuarioId,
      licenca: obterLicencaUsuario(req.usuarioId),
      clientes: db.prepare(`SELECT * FROM clientes WHERE usuario_id = ?`).all(req.usuarioId),
      penhores: db.prepare(`SELECT * FROM penhores WHERE usuario_id = ?`).all(req.usuarioId),
      emprestimos: db.prepare(`SELECT * FROM emprestimos WHERE usuario_id = ?`).all(req.usuarioId),
      prestacoes: db.prepare(`SELECT * FROM prestacoes WHERE usuario_id = ?`).all(req.usuarioId),
      pagamentos: db.prepare(`SELECT * FROM pagamentos WHERE usuario_id = ?`).all(req.usuarioId),
      renovacoes: db.prepare(`SELECT * FROM renovacoes WHERE usuario_id = ?`).all(req.usuarioId)
    };

    fs.writeFileSync(destino, JSON.stringify(payload, null, 2), 'utf8');
    registarAuditoria(req.usuarioId, 'BACKUP_LOCAL', 'backups', null, { ficheiro: nomeArquivo });

    res.json({
      mensagem: `Backup local criado: ${nomeArquivo}`,
      ficheiro_url: `/backups/${nomeArquivo}`
    });
  } catch (err) {
    res.status(500).json({ erro: 'Erro ao criar backup local.', detalhe: err.message });
  }
});

// Fallback SPA para rotas não-API (evita 404 ao recarregar no frontend)
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ erro: 'Rota da API não encontrada.' });
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(
    `Servidor de Microcrédito & Penhor ativo em http://localhost:${PORT} (modo: ${PROTO_LOCAL_MODE ? 'proto-local' : 'padrao'})`
  );
});