(function () {
  const STORAGE_KEY = 'mc_proto_db_v1';

  const estadoInicial = () => ({
    sessao: {
      autenticado: false,
      nome: 'Operador Local',
      email: 'local@microcredito.mz',
      roleView: 'operador' // 'operador' | 'dono'
    },
    licenca: {
      instancia_id: 'MC-LOCAL-PROTO',
      ativa: true,
      diasRestantes: 30
    },
    clientes: [],
    emprestimos: [],
    pagamentos: []
  });

  function lerDB() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const init = estadoInicial();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(init));
        return init;
      }
      const parsed = JSON.parse(raw);
      return { ...estadoInicial(), ...parsed };
    } catch (_) {
      return estadoInicial();
    }
  }

  function guardarDB(db) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  }

  function gerarId(prefixo) {
    return `${prefixo}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  window.LocalProtoDB = {
    getState() {
      return lerDB();
    },

    loginLocal({ email, roleView = 'operador' }) {
      const db = lerDB();
      const limpo = String(email || 'local@microcredito.mz').trim().toLowerCase();
      db.sessao = {
        autenticado: true,
        nome: limpo.split('@')[0] || 'Operador',
        email: limpo,
        roleView: roleView === 'dono' ? 'dono' : 'operador'
      };
      guardarDB(db);
      return db.sessao;
    },

    logoutLocal() {
      const db = lerDB();
      db.sessao.autenticado = false;
      guardarDB(db);
    },

    addCliente(dados) {
      const db = lerDB();
      const novo = {
        id: gerarId('cli'),
        nome: String(dados.nome || '').trim(),
        bi: String(dados.bi || '').trim().toUpperCase(),
        telefone: String(dados.telefone || '').trim(),
        endereco: String(dados.endereco || '').trim(),
        criado_em: new Date().toISOString()
      };
      db.clientes.unshift(novo);
      guardarDB(db);
      return novo;
    },

    addEmprestimo(dados) {
      const db = lerDB();
      const principal = Number(dados.valor_principal || 0);
      const taxa = Number(dados.taxa_juro ?? 30);
      const total = Number((principal * (1 + taxa / 100)).toFixed(2));
      const hoje = new Date();
      const venc = new Date(hoje.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

      const novo = {
        id: gerarId('emp'),
        cliente_id: dados.cliente_id,
        tipo: dados.tipo || 'penhor',
        descricao_penhor: String(dados.descricao_penhor || '').trim(),
        valor_principal: principal,
        taxa_juro: taxa,
        valor_total: total,
        data_vencimento: dados.data_vencimento || venc,
        status: 'ativo',
        criado_em: hoje.toISOString()
      };
      db.emprestimos.unshift(novo);
      guardarDB(db);
      return novo;
    },

    addPagamento({ emprestimo_id, valor, metodo = 'dinheiro' }) {
      const db = lerDB();
      const pag = {
        id: gerarId('pag'),
        emprestimo_id,
        valor: Number(valor || 0),
        metodo,
        pago_em: new Date().toISOString()
      };
      db.pagamentos.unshift(pag);

      const emp = db.emprestimos.find(e => e.id === emprestimo_id);
      if (emp) {
        const pagoTotal = db.pagamentos
          .filter(p => p.emprestimo_id === emprestimo_id)
          .reduce((s, p) => s + Number(p.valor || 0), 0);
        if (pagoTotal >= Number(emp.valor_total || 0) - 0.01) {
          emp.status = 'pago';
        }
      }

      guardarDB(db);
      return pag;
    },

    exportarJSON() {
      const blob = new Blob([JSON.stringify(lerDB(), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `microcredito-proto-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    },

    async importarJSON(file) {
      const texto = await file.text();
      const dados = JSON.parse(texto);
      if (!Array.isArray(dados.clientes) || !Array.isArray(dados.emprestimos)) {
        throw new Error('Ficheiro JSON inválido para o protótipo.');
      }
      guardarDB({ ...estadoInicial(), ...dados });
    },

    limparTudo() {
      localStorage.removeItem(STORAGE_KEY);
      guardarDB(estadoInicial());
    }
  };
})();