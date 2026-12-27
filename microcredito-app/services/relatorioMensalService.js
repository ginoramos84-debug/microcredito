// services/relatorioMensalService.js
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

function fmtMT(v) {
  return `${Number(v || 0).toLocaleString('pt-MZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })} MT`;
}

function gerarRelatorioMensalPDF({
  mesReferencia,
  nomeMicrocredito,
  resumo,
  pagamentosMes,
  emprestimosMes
}) {
  return new Promise((resolve, reject) => {
    try {
      const pastaRelatorios = path.join(__dirname, '..', 'relatorios');
      fs.mkdirSync(pastaRelatorios, { recursive: true });

      const nomeArquivo = `REL-MENSAL-${mesReferencia}-${Date.now().toString().slice(-5)}.pdf`;
      const caminhoCompleto = path.join(pastaRelatorios, nomeArquivo);
      const caminhoRelativo = `/relatorios/${nomeArquivo}`;

      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const stream = fs.createWriteStream(caminhoCompleto);
      doc.pipe(stream);

      doc.fontSize(15).font('Helvetica-Bold').text('RELATÓRIO MENSAL DE OPERAÇÕES — MICROCRÉDITO', { align: 'center' });
      doc.moveDown(0.3).fontSize(10).font('Helvetica')
        .text(`${nomeMicrocredito || 'Microcrédito'} | Mês de Referência: ${mesReferencia} | Emitido em: ${new Date().toLocaleString('pt-PT')}`, { align: 'center' });

      doc.moveDown(0.9);
      doc.moveTo(40, doc.y).lineTo(555, doc.y).stroke();
      doc.moveDown(0.9);

      doc.fontSize(11).font('Helvetica-Bold').text('1. RESUMO DO MÊS');
      doc.moveDown(0.3).fontSize(10).font('Helvetica');
      doc.text(`Novos Clientes Cadastrados: ${resumo.novos_clientes}`);
      doc.text(`Empréstimos Aprovados no Mês: ${resumo.emprestimos_aprovados} | Capital Libertado: ${fmtMT(resumo.capital_aprovado)}`);
      doc.text(`Total Recebido no Mês (Sem Estornos): ${fmtMT(resumo.total_recebido_mes)}`);
      doc.text(`Penhores Executados no Mês: ${resumo.penhores_executados}`);

      doc.moveDown(0.9);
      doc.fontSize(11).font('Helvetica-Bold').text('2. ENTRADAS / PAGAMENTOS NO MÊS');
      doc.moveDown(0.3).fontSize(9.5).font('Helvetica');

      if (!pagamentosMes.length) {
        doc.text('Nenhum pagamento ou renovação registado neste mês.');
      } else {
        for (const p of pagamentosMes) {
          const refTxt = p.referencia_pagamento ? ` | Ref: ${p.referencia_pagamento}` : '';
          doc.text(
            `• ${String(p.data_pagamento || '').slice(0, 10)} | ${p.codigo_contrato} | ${p.cliente_nome} | ${p.tipo_pagamento} | ${fmtMT(p.valor_pago)} (${p.metodo_pagamento || 'Numerário'}${refTxt})`
          );
        }
      }

      doc.moveDown(0.9);
      doc.fontSize(11).font('Helvetica-Bold').text('3. CONTRATOS APROVADOS NO MÊS');
      doc.moveDown(0.3).fontSize(9.5).font('Helvetica');

      if (!emprestimosMes.length) {
        doc.text('Nenhum empréstimo aprovado neste mês.');
      } else {
        for (const e of emprestimosMes) {
          doc.text(
            `• ${e.codigo_contrato} | ${e.cliente_nome} | Capital: ${fmtMT(e.valor_solicitado)} | Total: ${fmtMT(e.valor_total_devido)} | Saldo: ${fmtMT(e.saldo_devedor)} | Estado: ${e.status}`
          );
        }
      }

      doc.end();
      stream.on('finish', () => resolve(caminhoRelativo));
      stream.on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = { gerarRelatorioMensalPDF };