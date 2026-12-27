// services/authLicenseService.js
const crypto = require('crypto');

// Troca este segredo por uma string longa e privada tua antes de distribuir
const SEGREDO_MESTRE = process.env.LICENCA_SECRET || 'MC_PRO_30_SEGREDO_PRIVADO_2026_MZN';
const MENSALIDADE_MT = 230.0;
const DIAS_CICLO = 30;

function gerarInstanciaId() {
  return `MC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function hashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verificarSenha(senha, armazenado) {
  if (!armazenado || !armazenado.includes(':')) return false;
  const [salt, hashOriginal] = armazenado.split(':');
  const hashTentativa = crypto.scryptSync(String(senha), salt, 64);
  const hashBuf = Buffer.from(hashOriginal, 'hex');
  if (hashTentativa.length !== hashBuf.length) return false;
  return crypto.timingSafeEqual(hashTentativa, hashBuf);
}

function gerarCodigoRecuperacao() {
  return `REC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

// Gera chave de ativação vinculada ao ID da microcrédito e ao ciclo de 30 dias
function gerarChaveLicenca(instanciaId, cicloNumero = 1) {
  const base = `${String(instanciaId).trim().toUpperCase()}|CICLO:${Number(cicloNumero)}|DIAS:${DIAS_CICLO}|MT:${MENSALIDADE_MT}`;
  const hmac = crypto
    .createHmac('sha256', SEGREDO_MESTRE)
    .update(base)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();

  return `LIC-${String(instanciaId).replace(/[^A-Z0-9]/gi, '').toUpperCase()}-C${cicloNumero}-${hmac.slice(0, 4)}-${hmac.slice(4, 8)}-${hmac.slice(8, 12)}`;
}

// Valida se uma chave corresponde ao instancia_id e devolve o ciclo se for válida
function validarChaveLicenca(instanciaId, chaveDigitada) {
  const limpa = String(chaveDigitada || '').trim().toUpperCase();
  const idLimpo = String(instanciaId || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

  // Verifica até 120 ciclos (10 anos de mensalidades)
  for (let ciclo = 1; ciclo <= 120; ciclo++) {
    const esperada = gerarChaveLicenca(instanciaId, ciclo);
    if (limpa === esperada) {
      return { valida: true, ciclo, diasAdicionais: DIAS_CICLO };
    }
  }

  // Também aceita chave no formato curto LIC-<ID>-<8chars> para ciclo 1
  const matchCurto = limpa.match(new RegExp(`^LIC-${idLimpo}-([A-F0-9]{8})$`));
  if (matchCurto) {
    const hmacCurto = crypto
      .createHmac('sha256', SEGREDO_MESTRE)
      .update(`${String(instanciaId).trim().toUpperCase()}|CICLO:1|DIAS:${DIAS_CICLO}|MT:${MENSALIDADE_MT}`)
      .digest('hex')
      .slice(0, 8)
      .toUpperCase();
    if (matchCurto[1] === hmacCurto) {
      return { valida: true, ciclo: 1, diasAdicionais: DIAS_CICLO };
    }
  }

  return { valida: false };
}

function avaliarEstadoLicenca(licencaRow) {
  if (!licencaRow) {
    return {
      configurada: false,
      ativa: false,
      diasRestantes: 0,
      mensalidade_mt: MENSALIDADE_MT
    };
  }

  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);

  const fim = new Date(`${licencaRow.data_fim_acesso}T00:00:00`);
  const diffMs = fim.getTime() - hoje.getTime();
  const diasRestantes = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

  return {
    configurada: true,
    ativa: diasRestantes >= 0,
    diasRestantes: Math.max(0, diasRestantes),
    data_inicio_trial: licencaRow.data_inicio_trial,
    data_fim_acesso: licencaRow.data_fim_acesso,
    instancia_id: licencaRow.instancia_id,
    nome_microcredito: licencaRow.nome_microcredito,
    mensalidade_mt: Number(licencaRow.mensalidade_mt || MENSALIDADE_MT)
  };
}

module.exports = {
  MENSALIDADE_MT,
  DIAS_CICLO,
  gerarInstanciaId,
  hashSenha,
  verificarSenha,
  gerarCodigoRecuperacao,
  gerarChaveLicenca,
  validarChaveLicenca,
  avaliarEstadoLicenca
};