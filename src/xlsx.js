/* Gera arquivos .xlsx (Excel) com várias abas, cores, bordas, células mescladas e
   configuração de impressão, sem biblioteca externa. O .xlsx é um zip de arquivos XML. */

const enc = new TextEncoder();

/* ------------------------------------------------------------------ zip */

const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABELA_CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dataDos(d) {
  const hora = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const dia = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { hora, dia };
}

/* arquivos: [{ nome, dados: Uint8Array }] */
export function zipar(arquivos, tipo = "application/zip") {
  const { hora, dia } = dataDos(new Date());
  const partes = [];
  const central = [];
  let offset = 0;

  arquivos.forEach(({ nome, dados }) => {
    const nomeB = enc.encode(nome);
    const crc = crc32(dados);
    const cab = new DataView(new ArrayBuffer(30));
    cab.setUint32(0, 0x04034b50, true);
    cab.setUint16(4, 20, true);
    cab.setUint16(6, 0x0800, true); /* nomes em UTF-8 */
    cab.setUint16(8, 0, true); /* sem compressão */
    cab.setUint16(10, hora, true);
    cab.setUint16(12, dia, true);
    cab.setUint32(14, crc, true);
    cab.setUint32(18, dados.length, true);
    cab.setUint32(22, dados.length, true);
    cab.setUint16(26, nomeB.length, true);
    cab.setUint16(28, 0, true);
    partes.push(new Uint8Array(cab.buffer), nomeB, dados);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, hora, true);
    cd.setUint16(14, dia, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, dados.length, true);
    cd.setUint32(24, dados.length, true);
    cd.setUint16(28, nomeB.length, true);
    cd.setUint16(30, 0, true);
    cd.setUint16(32, 0, true);
    cd.setUint16(34, 0, true);
    cd.setUint16(36, 0, true);
    cd.setUint32(38, 0, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nomeB);

    offset += 30 + nomeB.length + dados.length;
  });

  const tamCentral = central.reduce((s, p) => s + p.length, 0);
  const fim = new DataView(new ArrayBuffer(22));
  fim.setUint32(0, 0x06054b50, true);
  fim.setUint16(4, 0, true);
  fim.setUint16(6, 0, true);
  fim.setUint16(8, arquivos.length, true);
  fim.setUint16(10, arquivos.length, true);
  fim.setUint32(12, tamCentral, true);
  fim.setUint32(16, offset, true);
  fim.setUint16(20, 0, true);

  return new Blob([...partes, ...central, new Uint8Array(fim.buffer)], { type: tipo });
}

/* --------------------------------------------------------------- estilos */

/* cores da Fabro */
const VERDE = "00843D", VERDE_ESCURO = "0A5C30", VERDE_CLARO = "E4F3E6", CINZA = "718078",
  LINHA = "D3DCCF", ZEBRA = "F5F8F2", VERMELHO = "B8372F", VERMELHO_CLARO = "FBE4E1", AMARELO_CLARO = "FFF4D1", MARROM = "7A5600";

const C = { h: "center", v: "center" };
const ESTILOS = {
  normal: {},
  cab: { font: { b: 1, cor: "FFFFFF" }, fill: VERDE, borda: "fina", align: { ...C, wrap: 1 } },
  grupo: { font: { b: 1, cor: "FFFFFF" }, fill: VERDE_ESCURO, borda: "fina", align: C },
  marca: { font: { b: 1, sz: 9, cor: VERDE } },
  titulo: { font: { b: 1, sz: 20, cor: VERDE_ESCURO }, align: { v: "center" } },
  subtitulo: { font: { sz: 11, cor: CINZA }, align: { v: "center" } },
  secao: { font: { b: 1, sz: 12, cor: VERDE_ESCURO }, borda: "base", align: { v: "bottom" } },
  rot: { font: { b: 1, sz: 9, cor: CINZA }, align: { v: "center" } },
  val: { font: { b: 1, sz: 11 }, align: { v: "center", wrap: 1 } },
  kpiRot: { font: { b: 1, sz: 9, cor: CINZA }, fill: ZEBRA, borda: "fina", align: C },
  kpi: { font: { b: 1, sz: 22, cor: VERDE_ESCURO }, fill: ZEBRA, borda: "fina", align: C },
  kpiPct: { font: { b: 1, sz: 22, cor: VERDE }, fill: VERDE_CLARO, borda: "fina", align: C, num: "pct" },
  kpiBom: { font: { b: 1, sz: 22, cor: VERDE }, fill: ZEBRA, borda: "fina", align: C },
  kpiRuim: { font: { b: 1, sz: 22, cor: VERMELHO }, fill: ZEBRA, borda: "fina", align: C },
  txt: { borda: "fina", align: { v: "center", wrap: 1 } },
  txtC: { borda: "fina", align: C },
  num: { borda: "fina", align: C },
  data: { borda: "fina", align: C, num: "data" },
  pct: { borda: "fina", align: C, num: "pct", font: { b: 1 } },
  animal: { borda: "fina", align: C, font: { b: 1 } },
  etapa: { borda: "fina", align: { v: "center" }, font: { b: 1, cor: VERDE_ESCURO } },
  prenha: { borda: "fina", fill: VERDE_CLARO, font: { b: 1, cor: VERDE }, align: C },
  vazia: { borda: "fina", fill: VERMELHO_CLARO, font: { b: 1, cor: VERMELHO }, align: C },
  feito: { borda: "fina", fill: VERDE_CLARO, font: { b: 1, cor: VERDE_ESCURO }, align: C },
  previsto: { borda: "fina", fill: AMARELO_CLARO, font: { cor: MARROM }, align: C },
  dataPrev: { borda: "fina", fill: AMARELO_CLARO, font: { cor: MARROM }, align: C, num: "data" },
  dataFeita: { borda: "fina", fill: VERDE_CLARO, font: { cor: VERDE_ESCURO }, align: C, num: "data" },
  nota: { font: { i: 1, sz: 9, cor: CINZA } },
  total: { borda: "fina", fill: VERDE_CLARO, font: { b: 1, cor: VERDE_ESCURO }, align: C },
  totalTxt: { borda: "fina", fill: VERDE_CLARO, font: { b: 1, cor: VERDE_ESCURO }, align: { v: "center" } },
};
/* versões zebradas das células de tabela */
["txt", "txtC", "num", "data", "pct", "animal", "etapa"].forEach((k) => { ESTILOS[k + "Z"] = { ...ESTILOS[k], fill: ZEBRA }; });

const FORMATOS = { data: 14, pct: 164 };

function montarEstilos() {
  const fontes = [], preench = [{ x: '<fill><patternFill patternType="none"/></fill>' }, { x: '<fill><patternFill patternType="gray125"/></fill>' }],
    bordas = [], xfs = [], indice = {};
  const achar = (lista, x) => { let i = lista.findIndex((e) => e.x === x); if (i < 0) { lista.push({ x }); i = lista.length - 1; } return i; };
  achar(fontes, '<font><sz val="11"/><color rgb="FF16231A"/><name val="Calibri"/><family val="2"/></font>');
  achar(bordas, "<border><left/><right/><top/><bottom/><diagonal/></border>");
  Object.entries(ESTILOS).forEach(([nome, e]) => {
    const f = e.font || {};
    const fonte = achar(fontes, `<font>${f.b ? "<b/>" : ""}${f.i ? "<i/>" : ""}<sz val="${f.sz || 11}"/><color rgb="FF${f.cor || "16231A"}"/><name val="Calibri"/><family val="2"/></font>`);
    const fill = e.fill ? achar(preench, `<fill><patternFill patternType="solid"><fgColor rgb="FF${e.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const lado = `style="thin"><color rgb="FF${LINHA}"/>`;
    const borda = e.borda === "fina"
      ? achar(bordas, `<border><left ${lado}</left><right ${lado}</right><top ${lado}</top><bottom ${lado}</bottom><diagonal/></border>`)
      : e.borda === "base"
        ? achar(bordas, `<border><left/><right/><top/><bottom style="medium"><color rgb="FF${VERDE}"/></bottom><diagonal/></border>`)
        : 0;
    const fmt = e.num ? FORMATOS[e.num] : 0;
    const a = e.align;
    const alinhar = a ? `<alignment${a.h ? ` horizontal="${a.h}"` : ""}${a.v ? ` vertical="${a.v}"` : ""}${a.wrap ? ' wrapText="1"' : ""}/>` : "";
    xfs.push(`<xf numFmtId="${fmt}" fontId="${fonte}" fillId="${fill}" borderId="${borda}" xfId="0"${fmt ? ' applyNumberFormat="1"' : ""} applyFont="1"${fill ? ' applyFill="1"' : ""}${borda ? ' applyBorder="1"' : ""}${a ? ' applyAlignment="1">' + alinhar + "</xf>" : "/>"}`);
    indice[nome] = xfs.length - 1;
  });
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0&quot;%&quot;"/></numFmts>
<fonts count="${fontes.length}">${fontes.map((x) => x.x).join("")}</fonts>
<fills count="${preench.length}">${preench.map((x) => x.x).join("")}</fills>
<borders count="${bordas.length}">${bordas.map((x) => x.x).join("")}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  return { xml, indice };
}

/* --------------------------------------------------------------- planilha */

const esc = (s) =>
  String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const coluna = (i) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/* nome de aba: até 31 letras, sem os caracteres que o Excel não aceita */
const nomeAba = (s, usados) => {
  const base = String(s).replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31) || "Aba";
  let nome = base, i = 2;
  while (usados.has(nome.toLowerCase())) nome = base.slice(0, 28) + " " + i++;
  usados.add(nome.toLowerCase());
  return nome;
};

/* tabela simples (primeira linha é o cabeçalho) vira aba já com o visual da Fabro */
function tabelaParaAba(a) {
  const celulas = a.linhas.map((linha, r) => linha.map((v) => {
    if (r === 0) return { v, e: "cab" };
    const z = r % 2 === 0 ? "Z" : "";
    if (v && typeof v === "object" && v.data) return { v, e: "data" + z };
    if (typeof v === "number") return { v, e: "num" + z };
    /* palavras que ganham cor: resultado do toque e situação da etapa */
    if (v === "prenha" || v === "vazia" || v === "feito" || v === "previsto") return { v, e: v };
    return { v, e: "txt" + z };
  }));
  const larguras = [];
  a.linhas.forEach((l) => l.forEach((v, i) => {
    const t = v === null || v === undefined ? 0 : typeof v === "object" ? 11 : String(v).length;
    larguras[i] = Math.min(48, Math.max(larguras[i] || 9, t + 3));
  }));
  const fim = coluna(Math.max(0, (a.linhas[0] || []).length - 1)) + Math.max(1, a.linhas.length);
  return { nome: a.nome, celulas, larguras, congelar: 1, filtro: a.linhas.length > 1 ? `A1:${fim}` : null, alturas: { 0: 30 }, paisagem: true, cor: a.cor };
}

function valorCelula(ref, cel, indice) {
  const c = cel && typeof cel === "object" && !cel.data && "v" in cel ? cel : { v: cel };
  const s = c.e !== undefined && indice[c.e] !== undefined ? ` s="${indice[c.e]}"` : "";
  const v = c.v;
  if (v === null || v === undefined || v === "") return s ? `<c r="${ref}"${s}/>` : "";
  if (typeof v === "number" && isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === "object" && v.data) {
    const [y, m, d] = v.data.split("-").map(Number);
    const serial = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
    const sd = s || ` s="${indice.data}"`;
    return `<c r="${ref}"${sd}><v>${serial}</v></c>`;
  }
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

function xmlAba(a, indice) {
  const cols = (a.larguras || []).map((w, i) => (w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : "")).join("");
  const alturas = a.alturas || {};
  const corpo = a.celulas.map((linha, r) => {
    const cels = (linha || []).map((cel, c) => valorCelula(coluna(c) + (r + 1), cel, indice)).join("");
    const ht = alturas[r] ? ` ht="${alturas[r]}" customHeight="1"` : "";
    return `<row r="${r + 1}"${ht}>${cels}</row>`;
  }).join("");
  const congL = a.congelar || 0, congC = a.congelarColunas || 0;
  let pane = "";
  if (congL || congC) {
    const topo = coluna(congC) + (congL + 1);
    const ativo = congL && congC ? "bottomRight" : congL ? "bottomLeft" : "topRight";
    pane = `<pane${congC ? ` xSplit="${congC}"` : ""}${congL ? ` ySplit="${congL}"` : ""} topLeftCell="${topo}" activePane="${ativo}" state="frozen"/>`;
  }
  const merges = (a.mesclar || []).length ? `<mergeCells count="${a.mesclar.length}">${a.mesclar.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr>${a.cor ? `<tabColor rgb="FF${a.cor}"/>` : ""}<pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0"${a.grade ? "" : ' showGridLines="0"'}>${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18" customHeight="1"/>
${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${corpo}</sheetData>${a.filtro ? `<autoFilter ref="${a.filtro}"/>` : ""}${merges}
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
<pageSetup paperSize="9" orientation="${a.paisagem ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

/* monta o pacote .xlsx e devolve os bytes (para baixar ou para pôr dentro de um zip) */
export function bytesXlsx(abasEntrada) {
  const usados = new Set();
  const { xml: estilos, indice } = montarEstilos();
  const abas = abasEntrada.map((a) => {
    const aba = a.celulas ? a : tabelaParaAba(a);
    return { ...aba, nome: nomeAba(aba.nome, usados) };
  });
  const arquivos = [
    {
      nome: "[Content_Types].xml",
      xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${abas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("\n")}
</Types>`,
    },
    {
      nome: "_rels/.rels",
      xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      nome: "xl/workbook.xml",
      xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${abas.map((a, i) => `<sheet name="${esc(a.nome)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
${abas.some((a) => a.filtro) ? `<definedNames>${abas.map((a, i) => (a.filtro
        ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(a.nome).replace(/'/g, "''")}'!${a.filtro.split(":").map((p) => p.replace(/([A-Z]+)(\d+)/, "$$$1$$$2")).join(":")}</definedName>` : "")).join("")}</definedNames>` : ""}
</workbook>`,
    },
    {
      nome: "xl/_rels/workbook.xml.rels",
      xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${abas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("\n")}
<Relationship Id="rId${abas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    { nome: "xl/styles.xml", xml: estilos },
    ...abas.map((a, i) => ({ nome: `xl/worksheets/sheet${i + 1}.xml`, xml: xmlAba(a, indice) })),
  ];
  return arquivos.map((a) => ({ nome: a.nome, dados: enc.encode(a.xml) }));
}

const TIPO_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/* abas: tabelas simples { nome, linhas } ou abas desenhadas { nome, celulas, larguras, mesclar, ... } */
export function gerarXlsx(abas) {
  return zipar(bytesXlsx(abas), TIPO_XLSX);
}

/* vários arquivos .xlsx dentro de um .zip: [{ nome: "PM2.xlsx", abas }] */
export async function gerarZipDePlanilhas(planilhas) {
  const arquivos = await Promise.all(planilhas.map(async (p) => ({
    nome: p.nome,
    dados: new Uint8Array(await zipar(bytesXlsx(p.abas), TIPO_XLSX).arrayBuffer()),
  })));
  return zipar(arquivos);
}
