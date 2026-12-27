// services/reciboService.js
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

function fmtMT(v) {
  return `${Number(v || 0).toLocaleString('pt-MZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })} MT`;
}

function gerarReciboPDF({
  codigoRecibo,
  tipoOperacao,
  emprestimo,
  cliente,
  valorPago,
  metodoPagamento,
  referenciaPagamento,
  saldoAposOperacao
}) {
  return new Promise((resolve, reject) => {
    try {
      const pastaRecibos = path.join(__dirname, '..', 'recibos');
      fs.mkdirSync(pastaRecibos, { recursive: true });

      const nomeArquivo = `${codigoRecibo}.pdf`;
      const caminhoCompleto = path.join(pastaRecibos, nomeArquivo);
      const caminhoRelativo = `/recibos/${nomeArquivo}`;

      const doc = new PDFDocument({ margin: 45, size: 'A4' });
      const stream = fs.createWriteStream(caminhoCompleto);
      doc.pipe(stream);

      doc.fontSize(15).font('Helvetica-Bold').text('RECIBO DE OPERAÇÃO — MICROCRÉDITO', { align: 'center' });
      doc.moveDown(0.3).fontSize(10).font('Helvetica')
        .text(`Nº do Recibo: ${codigoRecibo} | Data: ${new Date().toLocaleString('pt-PT')}`, { align: 'center' });

      doc.moveDown(1);
      doc.moveTo(45, doc.y).lineTo(550, doc.y).stroke();
      doc.moveDown(1);

      doc.fontSize(11).font('Helvetica-Bold').text('DADOS DO CLIENTE E CONTRATO');
      doc.moveDown(0.3).fontSize(10).font('Helvetica');
      doc.text(`Cliente: ${cliente.nome_completo} (BI: ${cliente.numero_bi})`);
      doc.text(`Telefone: ${cliente.telefone_principal}`);
      doc.text(`Contrato: ${emprestimo.codigo_contrato} | Vencimento Atual: ${emprestimo.data_vencimento || '-'}`);

      doc.moveDown(0.8);
      doc.fontSize(11).font('Helvetica-Bold').text('DETALHES DO PAGAMENTO');
      doc.moveDown(0.3).fontSize(10).font('Helvetica');
      doc.text(`Tipo de Operação: ${tipoOperacao}`);
      doc.text(`Valor Pago: ${fmtMT(valorPago)}`);
      doc.text(`Método de Pagamento: ${metodoPagamento}`);
      doc.text(`Referência / Comprovativo: ${referenciaPagamento || 'Não informada'}`);
      doc.text(`Saldo Devedor Restante: ${fmtMT(saldoAposOperacao)}`);

      doc.moveDown(1.5);
      doc.text('____________________________________', 45, doc.y);
      doc.text('Assinatura / Carimbo da Microcrédito', 45, doc.y + 15);

      doc.end();
      stream.on('finish', () => resolve(caminhoRelativo));
      stream.on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = { gerarReciboPDF };