// gerar-chave.js (ferramenta do fornecedor)
const { gerarChaveLicenca, MENSALIDADE_MT, DIAS_CICLO } = require('./services/authLicenseService');

const [, , instanciaId, cicloArg] = process.argv;

if (!instanciaId) {
  console.log('Uso: node gerar-chave.js <INSTANCIA_ID> [CICLO]');
  console.log('Exemplo: node gerar-chave.js MC-9F4A2C10 1');
  process.exit(1);
}

const ciclo = Number(cicloArg) || 1;
const chave = gerarChaveLicenca(instanciaId, ciclo);

console.log('==============================================');
console.log(`Microcrédito ID : ${instanciaId.toUpperCase()}`);
console.log(`Ciclo / Mensal. : #${ciclo} (${MENSALIDADE_MT} MT / ${DIAS_CICLO} dias)`);
console.log(`Chave de Acesso : ${chave}`);
console.log('==============================================');