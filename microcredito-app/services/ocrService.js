// services/ocrService.js
const Tesseract = require('tesseract.js');
const fs = require('fs');
const path = require('path');

const TRAINEDDATA_PATH = path.join(__dirname, '..', 'ocr', 'por.traineddata');

function extrairCamposBI(texto) {
  const linhas = texto
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const textoLimpo = linhas.join(' ');

  // Número de BI: aceita sequências de 7 a 13 dígitos seguidos opcionalmente de 1-2 letras (ex: 110100123456A)
  // Também tenta apanhar casos onde o OCR troca 'O' por '0' ou 'I'/'l' por '1' colado a dígitos
  const candidatosBI = [
    ...textoLimpo.matchAll(/\b(?=[A-Z0-9]*\d)[A-Z0-9]{7,14}\b/gi)
  ]
    .map(m => m[0].toUpperCase())
    .filter(tok => {
      // ignora palavras comuns ou datas coladas
      if (/^\d{2}[\/\-]\d{2}[\/\-]\d{4}$/.test(tok)) return false;
      if (/^(REPUBLICA|MOCAMBIQUE|BILHETE|IDENTIDADE|NASCIMENTO|EMISSAO|VALIDADE|FILIACAO|MASCULINO|FEMININO)$/i.test(tok)) return false;
      const digitos = (tok.match(/\d/g) || []).length;
      return digitos >= 6;
    });

  // Prefere tokens que terminam em letra (padrão comum de BI) ou têm 9-13 caracteres
  candidatosBI.sort((a, b) => {
    const aLetraFim = /[A-Z]$/.test(a) ? 1 : 0;
    const bLetraFim = /[A-Z]$/.test(b) ? 1 : 0;
    if (bLetraFim !== aLetraFim) return bLetraFim - aLetraFim;
    return b.length - a.length;
  });

  const numero_bi = candidatosBI[0] || '';

  // Datas (DD/MM/AAAA ou DD-MM-AAAA)
  const datas = [...textoLimpo.matchAll(/\b(\d{2}[\/\-]\d{2}[\/\-]\d{4})\b/g)].map(m =>
    m[1].replace(/-/g, '/')
  );

  // Género
  let genero = '';
  if (/\bFEMININO\b/i.test(textoLimpo)) genero = 'Feminino';
  else if (/\bMASCULINO\b/i.test(textoLimpo)) genero = 'Masculino';

  // Nome completo: procura linha com 2 a 6 palavras de letras, evitando cabeçalhos
  let nome_completo = '';
  for (const linha of linhas) {
    const semRuido = linha.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const palavras = semRuido.split(' ').filter(p => p.length >= 2);
    if (
      palavras.length >= 2 &&
      palavras.length <= 6 &&
      !/\b(REPUBLICA|MOCAMBIQUE|MOZAMBIQUE|BILHETE|IDENTIDADE|NASCIMENTO|EMISSAO|EMISSÃO|VALIDADE|FILIACAO|FILIAÇÃO|PAI|MAE|MÃE|ASSINATURA|NATURALIDADE|PROVINCIA|DISTRITO|RESIDENCIA)\b/i.test(semRuido)
    ) {
      nome_completo = palavras
        .map(p => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
        .join(' ');
      break;
    }
  }

  return {
    nome_completo,
    numero_bi,
    data_nascimento: datas[0] || '',
    data_emissao_bi: datas[1] || '',
    data_validade_bi: datas[2] || '',
    genero,
    texto_bruto: texto
  };
}

async function reconhecerImagemUnica(imagePath) {
  const worker = await Tesseract.createWorker('por', 1, {
    langPath: path.join(__dirname, '..', 'ocr'),
    gzip: false,
    logger: () => {}
  });

  try {
    // PSM 6 = assume um bloco uniforme de texto (bom para documentos/cartões)
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    const { data } = await worker.recognize(imagePath);
    return data.text || '';
  } finally {
    await worker.terminate();
  }
}

async function lerFotosBI(caminhosImagens = []) {
  const temModeloLocal = fs.existsSync(TRAINEDDATA_PATH);
  const validos = caminhosImagens.filter(Boolean);

  if (!temModeloLocal) {
    return {
      ok: false,
      aviso: 'Ficheiro ocr/por.traineddata não encontrado. Coloque-o em ocr/por.traineddata para OCR 100% offline.',
      dados: {
        nome_completo: '',
        numero_bi: '',
        data_nascimento: '',
        data_emissao_bi: '',
        data_validade_bi: '',
        genero: '',
        texto_bruto: ''
      }
    };
  }

  let textoCombinado = '';
  for (const imgPath of validos) {
    const txt = await reconhecerImagemUnica(imgPath);
    textoCombinado += `\n${txt}`;
  }

  const dados = extrairCamposBI(textoCombinado);
  return {
    ok: true,
    dados
  };
}

module.exports = { lerFotosBI };