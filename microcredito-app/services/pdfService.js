// services/pdfService.js
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

function formatarMoeda(valor) {
  return `${Number(valor || 0).toLocaleString('pt-MZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })} MT`;
}

function adicionarDiasStr(dataBaseStr, dias) {
  const base = dataBaseStr ? new Date(`${dataBaseStr}T00:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return '';
  base.setDate(base.getDate() + Number(dias || 0));
  return base.toISOString().split('T')[0];
}

function montarListaParcelas(emprestimo, prestacoes = []) {
  if (Array.isArray(prestacoes) && prestacoes.length > 0) {
    return prestacoes.map((p, idx) => ({
      numero_parcela: p.numero_parcela || idx + 1,
      valor_parcela: Number(p.valor_parcela || 0),
      data_vencimento: p.data_vencimento || emprestimo.data_vencimento || 'A definir'
    }));
  }

  if (emprestimo.modalidade_pagamento !== 'PRESTACOES') {
    return [];
  }

  const qtd = Math.max(2, Number(emprestimo.num_prestacoes) || 2);
  const total = Number(emprestimo.valor_total_devido || 0);
  const diasTotais = Math.max(qtd, Number(emprestimo.prazo_dias) || qtd * 30);
  const intervalo = Math.max(1, Math.round(diasTotais / qtd));
  const inicioStr = emprestimo.data_vencimento
    ? adicionarDiasStr(emprestimo.data_vencimento, -diasTotais)
    : new Date().toISOString().split('T')[0];

  const baseParcela = Number((total / qtd).toFixed(2));
  let acumulado = 0;
  const lista = [];

  for (let i = 1; i <= qtd; i++) {
    const valorParcela = i === qtd
      ? Number((total - acumulado).toFixed(2))
      : baseParcela;
    acumulado = Number((acumulado + valorParcela).toFixed(2));

    const dataVenc = i === qtd
      ? (emprestimo.data_vencimento || adicionarDiasStr(inicioStr, diasTotais))
      : adicionarDiasStr(inicioStr, intervalo * i);

    lista.push({
      numero_parcela: i,
      valor_parcela: valorParcela,
      data_vencimento: dataVenc
    });
  }

  return lista;
}

function gerarContratoPDF(emprestimo, cliente, penhor, prestacoes = []) {
  return new Promise((resolve, reject) => {
    try {
      const pastaContratos = path.join(__dirname, '..', 'contratos');
      fs.mkdirSync(pastaContratos, { recursive: true });

      const nomeArquivo = `${emprestimo.codigo_contrato}.pdf`;
      const caminhoCompleto = path.join(pastaContratos, nomeArquivo);
      const caminhoRelativo = `/contratos/${nomeArquivo}`;

      const doc = new PDFDocument({ margin: 45, size: 'A4' });
      const stream = fs.createWriteStream(caminhoCompleto);

      doc.pipe(stream);

      // Cabeçalho
      doc
        .fontSize(16)
        .font('Helvetica-Bold')
        .text('CONTRATO DE MÚTUO COM GARANTIA DE PENHOR', { align: 'center' });

      doc
        .fontSize(10)
        .font('Helvetica')
        .moveDown(0.4)
        .text(`Código do Contrato: ${emprestimo.codigo_contrato}`, { align: 'center' })
        .text(`Data de Emissão: ${new Date().toLocaleDateString('pt-PT')}`, { align: 'center' });

      doc.moveDown(1);
      doc.moveTo(45, doc.y).lineTo(550, doc.y).stroke();
      doc.moveDown(1);

      // 1. Identificação das partes
      doc.fontSize(12).font('Helvetica-Bold').text('1. IDENTIFICAÇÃO DO MUTUÁRIO (CLIENTE)');
      doc.moveDown(0.3).fontSize(10).font('Helvetica');
      doc.text(`Nome Completo: ${cliente.nome_completo}`);
      doc.text(`Número do BI: ${cliente.numero_bi}`);
      doc.text(`Telefone: ${cliente.telefone_principal}${cliente.telefone_alternativo ? ` / ${cliente.telefone_alternativo}` : ''}`);
      doc.text(`Endereço: ${cliente.endereco}`);
      doc.moveDown(0.8);

      // 2. Bem dado em penhor
      doc.fontSize(12).font('Helvetica-Bold').text('2. BEM DADO EM PENHOR (GARANTIA)');
      doc.moveDown(0.3).fontSize(10).font('Helvetica');
      doc.text(`Descrição do Bem: ${penhor.descricao_bem}`);
      doc.text(`Categoria / Marca-Modelo: ${penhor.categoria || 'N/D'} ${penhor.marca_modelo ? `- ${penhor.marca_modelo}` : ''}`);
      doc.text(`Número de Série / Estado: ${penhor.numero_serie || 'N/D'} | Estado: ${penhor.estado_conservacao || 'N/D'}`);
      doc.text(`Valor Avaliado em Garantia: ${formatarMoeda(penhor.valor_avaliado)}`);
      doc.moveDown(0.8);

      // 3. Condições financeiras e prazo
      const listaParcelas = montarListaParcelas(emprestimo, prestacoes);
      const isParcelado = emprestimo.modalidade_pagamento === 'PRESTACOES' || listaParcelas.length > 0;
      const qtdParcelas = isParcelado ? (listaParcelas.length || Number(emprestimo.num_prestacoes) || 1) : 1;
      const valorMediaParcela = isParcelado
        ? Number((Number(emprestimo.valor_total_devido || 0) / qtdParcelas).toFixed(2))
        : Number(emprestimo.valor_total_devido || 0);

      const modalidadeTexto = isParcelado
        ? `Parcelado (${qtdParcelas} prestações — média de ${formatarMoeda(valorMediaParcela)} / parcela)`
        : 'Pagamento Único';

      doc.fontSize(12).font('Helvetica-Bold').text('3. CONDIÇÕES FINANCEIRAS, PARCELAMENTO E PRAZO');
      doc.moveDown(0.3).fontSize(10).font('Helvetica');
      doc.text(`Valor Desembolsado (Capital): ${formatarMoeda(emprestimo.valor_solicitado)}`);
      doc.text(`Taxa de Juros Aplicada: ${emprestimo.taxa_juros}%`);
      doc.text(`Valor dos Juros: ${formatarMoeda(emprestimo.valor_juros)}`);
      doc.text(`Valor Total Devido: ${formatarMoeda(emprestimo.valor_total_devido)}`);
      doc.text(`Modalidade de Pagamento: ${modalidadeTexto}`);
      doc.text(`Prazo Total: ${emprestimo.prazo_dias} dias | Vencimento Final: ${emprestimo.data_vencimento || 'A definir'}`);
      doc.moveDown(0.8);

      // Quadro de prestações quando parcelado
      if (isParcelado && listaParcelas.length > 0) {
        if (doc.y > 650) doc.addPage();
        doc.fontSize(12).font('Helvetica-Bold').text('QUADRO DE PRESTAÇÕES PREVISTAS');
        doc.moveDown(0.4).fontSize(9.5).font('Helvetica-Bold');

        const colParcela = 45;
        const colVenc = 165;
        const colValor = 340;
        const headerY = doc.y;

        doc.text('Prestação', colParcela, headerY);
        doc.text('Data de Vencimento', colVenc, headerY);
        doc.text('Valor da Prestação', colValor, headerY, { width: 170, align: 'right' });

        doc.moveTo(45, headerY + 14).lineTo(520, headerY + 14).stroke();
        doc.y = headerY + 20;
        doc.font('Helvetica').fontSize(9.5);

        for (const p of listaParcelas) {
          if (doc.y > 730) {
            doc.addPage();
            doc.font('Helvetica').fontSize(9.5);
          }
          const yAtual = doc.y;
          doc.text(`${p.numero_parcela}ª de ${listaParcelas.length}`, colParcela, yAtual);
          doc.text(String(p.data_vencimento || '-'), colVenc, yAtual);
          doc.text(formatarMoeda(p.valor_parcela), colValor, yAtual, { width: 170, align: 'right' });
          doc.y = yAtual + 16;
        }

        doc.moveDown(0.8);
      }

      // 4. Cláusulas contratuais
      if (doc.y > 620) doc.addPage();
      doc.fontSize(12).font('Helvetica-Bold').text('4. CLÁUSULAS CONTRATUAIS');
      doc.moveDown(0.4).fontSize(10).font('Helvetica');

      const clausulaParcelas = isParcelado
        ? `Cláusula 2ª-A (Do Parcelamento): O pagamento do valor total devido será efetuado em ${qtdParcelas} prestações conforme o quadro discriminado neste contrato, mantendo-se o bem em penhor retido até a quitação integral do saldo devedor.`
        : null;

      const clausulas = [
        `Cláusula 1ª (Do Objeto e Desembolso): O credor concede ao mutuário o valor indicado na Secção 3, ficando o bem descrito na Secção 2 retido como garantia real de penhor até à liquidação integral da dívida.`,
        `Cláusula 2ª (Dos Juros): Sobre a operação incide a taxa de juros indicada na Secção 3 (${emprestimo.taxa_juros}%), conforme discriminado neste contrato.`,
        ...(clausulaParcelas ? [clausulaParcelas] : []),
        `Cláusula 3ª (Da Renovação do Empréstimo): Caso o mutuário não liquide o valor devido até à data de vencimento, poderá solicitar a renovação do prazo mediante o pagamento obrigatório dos juros correspondentes a 30% do capital, estendendo o prazo por novo ciclo acordado.`,
        `Cláusula 4ª (Do Vencimento e Execução do Penhor): Esgotado o prazo de vencimento sem que haja quitação integral ou renovação regular com o pagamento dos 30% de juros, o bem dado em penhor passa a ficar sujeito à execução/apropriação ou venda pelo credor para amortização e satisfação do crédito em dívida, sem prejuízo de eventuais encargos adicionais.`,
        `Cláusula 5ª (Da Devolução do Bem): Cumpridas integralmente todas as obrigações financeiras previstas neste contrato, o bem penhorado será devolvido ao mutuário mediante registo de quitação.`
      ];

      for (const c of clausulas) {
        if (doc.y > 710) doc.addPage();
        doc.text(c, { align: 'justify' });
        doc.moveDown(0.45);
      }

      if (doc.y > 680) doc.addPage();
      doc.moveDown(1.2);

      // Assinaturas
      const yAssinaturas = doc.y;
      doc.text('____________________________________', 45, yAssinaturas);
      doc.text('Assinatura do Credor / Responsável', 45, yAssinaturas + 15);

      doc.text('____________________________________', 320, yAssinaturas);
      doc.text('Assinatura do Mutuário (Cliente)', 320, yAssinaturas + 15);

      doc.end();

      stream.on('finish', () => resolve(caminhoRelativo));
      stream.on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = { gerarContratoPDF };