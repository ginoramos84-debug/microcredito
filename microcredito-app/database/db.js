// database/db.js
const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('crypto');

const db = new Database(path.join(__dirname, 'microcredito.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  -- 1. Utilizadores da Microcrédito (Login / Cadastro / Recuperar Senha)
  CREATE TABLE IF NOT EXISTS utilizadores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    senha_hash TEXT NOT NULL,
    codigo_recuperacao TEXT NOT NULL,
    criado_em TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- 2. Sessões ativas (permite múltiplos acessos simultâneos na mesma conta)
  CREATE TABLE IF NOT EXISTS sessoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    criado_em TEXT DEFAULT CURRENT_TIMESTAMP,
    ultimo_acesso TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id)
  );

  -- 3. Licença & Mensalidade por Conta (30 dias grátis + 230 MT/mês)
  CREATE TABLE IF NOT EXISTS licenca_sistema (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER UNIQUE,
    nome_microcredito TEXT NOT NULL,
    instancia_id TEXT NOT NULL UNIQUE,
    data_inicio_trial TEXT NOT NULL,
    data_fim_acesso TEXT NOT NULL,
    mensalidade_mt REAL NOT NULL DEFAULT 230.00,
    chave_ativa TEXT,
    atualizado_em TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id)
  );

  -- 4. Clientes (isolados por usuario_id)
  CREATE TABLE IF NOT EXISTS clientes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    nome_completo TEXT NOT NULL,
    numero_bi TEXT NOT NULL,
    data_nascimento TEXT,
    data_emissao_bi TEXT,
    data_validade_bi TEXT,
    genero TEXT,
    naturalidade TEXT,
    telefone_principal TEXT NOT NULL,
    telefone_alternativo TEXT,
    endereco TEXT NOT NULL,
    bi_frente_path TEXT,
    bi_verso_path TEXT,
    observacoes TEXT,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(usuario_id, numero_bi),
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id)
  );

  -- 5. Bens dados em Penhor (Garantias)
  CREATE TABLE IF NOT EXISTS penhores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    cliente_id INTEGER NOT NULL,
    descricao_bem TEXT NOT NULL,
    categoria TEXT,
    marca_modelo TEXT,
    numero_serie TEXT,
    estado_conservacao TEXT,
    valor_avaliado REAL NOT NULL,
    foto_bem_path TEXT,
    status_penhor TEXT DEFAULT 'EM_AVALIACAO',
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id),
    FOREIGN KEY (cliente_id) REFERENCES clientes(id)
  );

  -- 6. Empréstimos / Propostas
  CREATE TABLE IF NOT EXISTS emprestimos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    codigo_contrato TEXT NOT NULL,
    cliente_id INTEGER NOT NULL,
    penhor_id INTEGER NOT NULL,
    valor_solicitado REAL NOT NULL,
    taxa_juros REAL DEFAULT 30.0,
    valor_juros REAL NOT NULL,
    valor_total_devido REAL NOT NULL,
    saldo_devedor REAL NOT NULL,
    modalidade_pagamento TEXT DEFAULT 'UNICO',
    num_prestacoes INTEGER DEFAULT 1,
    prazo_dias INTEGER DEFAULT 30,
    data_proposta DATETIME DEFAULT CURRENT_TIMESTAMP,
    data_aprovacao DATETIME,
    data_vencimento DATE,
    status TEXT DEFAULT 'PENDENTE',
    contrato_pdf_path TEXT,
    UNIQUE(usuario_id, codigo_contrato),
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id),
    FOREIGN KEY (cliente_id) REFERENCES clientes(id),
    FOREIGN KEY (penhor_id) REFERENCES penhores(id)
  );

  -- 7. Plano de Prestações
  CREATE TABLE IF NOT EXISTS prestacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    emprestimo_id INTEGER NOT NULL,
    numero_parcela INTEGER NOT NULL,
    valor_parcela REAL NOT NULL,
    valor_pago REAL DEFAULT 0,
    data_vencimento DATE NOT NULL,
    data_pagamento DATETIME,
    referencia_pagamento TEXT,
    status TEXT DEFAULT 'PENDENTE',
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id),
    FOREIGN KEY (emprestimo_id) REFERENCES emprestimos(id)
  );

  -- 8. Histórico de Renovações
  CREATE TABLE IF NOT EXISTS renovacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    emprestimo_id INTEGER NOT NULL,
    valor_juros_pago REAL NOT NULL,
    vencimento_anterior DATE NOT NULL,
    novo_vencimento DATE NOT NULL,
    metodo_pagamento TEXT,
    referencia_pagamento TEXT,
    recibo_pdf_path TEXT,
    observacao TEXT,
    data_renovacao DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id),
    FOREIGN KEY (emprestimo_id) REFERENCES emprestimos(id)
  );

  -- 9. Registo de Pagamentos / Amortizações
  CREATE TABLE IF NOT EXISTS pagamentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    emprestimo_id INTEGER NOT NULL,
    prestacao_id INTEGER,
    tipo_pagamento TEXT NOT NULL,
    valor_pago REAL NOT NULL,
    metodo_pagamento TEXT,
    referencia_pagamento TEXT,
    recibo_pdf_path TEXT,
    estornado INTEGER DEFAULT 0,
    motivo_estorno TEXT,
    estornado_em DATETIME,
    data_pagamento DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id),
    FOREIGN KEY (emprestimo_id) REFERENCES emprestimos(id)
  );

  -- 10. Auditoria de Operações Sensíveis (Estornos, Backups, Execuções)
  CREATE TABLE IF NOT EXISTS auditoria_eventos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL,
    acao TEXT NOT NULL,
    entidade TEXT NOT NULL,
    entidade_id INTEGER,
    detalhes TEXT,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES utilizadores(id)
  );
`);

// Migração segura caso existam tabelas antigas sem usuario_id
function garantirColunaUsuarioId(tabela) {
  const cols = db.prepare(`PRAGMA table_info(${tabela})`).all();
  const temColuna = cols.some(c => c.name === 'usuario_id');
  if (!temColuna) {
    db.exec(`ALTER TABLE ${tabela} ADD COLUMN usuario_id INTEGER`);
  }
  const primeiroUser = db.prepare(`SELECT id FROM utilizadores ORDER BY id ASC LIMIT 1`).get();
  if (primeiroUser) {
    db.prepare(`UPDATE ${tabela} SET usuario_id = ? WHERE usuario_id IS NULL`).run(primeiroUser.id);
  }
}

['clientes', 'penhores', 'emprestimos', 'prestacoes', 'renovacoes', 'pagamentos', 'licenca_sistema', 'auditoria_eventos'].forEach(
  garantirColunaUsuarioId
);

// Migração segura de novas colunas em tabelas existentes
function garantirColunas(tabela, definicoes) {
  const cols = db.prepare(`PRAGMA table_info(${tabela})`).all();
  const existentes = new Set(cols.map(c => c.name));
  for (const [nomeColuna, tipoSql] of definicoes) {
    if (!existentes.has(nomeColuna)) {
      db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${nomeColuna} ${tipoSql}`);
    }
  }
}

garantirColunas('prestacoes', [
  ['valor_pago', 'REAL DEFAULT 0'],
  ['data_pagamento', 'DATETIME'],
  ['referencia_pagamento', 'TEXT']
]);

garantirColunas('renovacoes', [
  ['referencia_pagamento', 'TEXT'],
  ['recibo_pdf_path', 'TEXT']
]);

garantirColunas('pagamentos', [
  ['referencia_pagamento', 'TEXT'],
  ['recibo_pdf_path', 'TEXT'],
  ['estornado', 'INTEGER DEFAULT 0'],
  ['motivo_estorno', 'TEXT'],
  ['estornado_em', 'DATETIME']
]);

// Garante que licenca_sistema antiga (id = 1) tenha instancia_id único se for clonada para novos utilizadores
const licAntiga = db.prepare(`SELECT * FROM licenca_sistema WHERE id = 1`).get();
if (licAntiga && !licAntiga.usuario_id) {
  const primeiroUser = db.prepare(`SELECT id FROM utilizadores ORDER BY id ASC LIMIT 1`).get();
  if (primeiroUser) {
    db.prepare(`UPDATE licenca_sistema SET usuario_id = ? WHERE id = 1`).run(primeiroUser.id);
  }
}

// Garante índices úteis por usuario_id e datas/estados
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_clientes_usuario ON clientes(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_penhores_usuario ON penhores(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_emprestimos_usuario ON emprestimos(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_prestacoes_usuario ON prestacoes(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_prestacoes_status_venc ON prestacoes(usuario_id, status, data_vencimento);
  CREATE INDEX IF NOT EXISTS idx_renovacoes_usuario ON renovacoes(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_pagamentos_usuario ON pagamentos(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_pagamentos_data ON pagamentos(usuario_id, data_pagamento, estornado);
  CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id);
  CREATE INDEX IF NOT EXISTS idx_auditoria_usuario ON auditoria_eventos(usuario_id);
`);

function gerarTokenSessao() {
  return crypto.randomBytes(32).toString('hex');
}

db.gerarTokenSessao = gerarTokenSessao;

module.exports = db;