import { useState, useEffect, useMemo, useRef } from "react";
import { api, local } from "./api.js";
import { gerarXlsx, gerarZipDePlanilhas, coluna } from "./xlsx.js";

/* ------------------------------------------------------------------ datas */

const hojeISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const somaDias = (iso, n) => {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
};
const curto = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "—");
const longo = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "—");
const emDias = (iso) => {
  if (!iso) return 0;
  const [y, m, d] = iso.split("-").map(Number);
  const a = new Date(y, m - 1, d), b = new Date();
  b.setHours(0, 0, 0, 0);
  return Math.round((a - b) / 86400000);
};
const quando = (n) => (n < -1 ? `${-n} dias atrás` : n === -1 ? "ontem" : n === 0 ? "hoje" : n === 1 ? "amanhã" : `em ${n} dias`);

/* ------------------------------------------------------------------ dados */

const ETAPAS = [
  { k: "d0", nome: "Protocolo", verbo: "Protocolar", cor: "var(--e-d0)" },
  { k: "retirada", nome: "Retirada", verbo: "Retirar o implante", cor: "var(--e-ret)" },
  { k: "iatf", nome: "Inseminação", verbo: "Inseminar", cor: "var(--e-ia)" },
  { k: "dg", nome: "Toque", verbo: "Dar o toque", cor: "var(--e-dg)" },
];

const PADRAO = {
  fazendas: [
    { id: "ara", nome: "Arara", sigla: "PA" },
    { id: "ran", nome: "Ranieri", sigla: "PR" },
    { id: "mbe", nome: "Monte Belo", sigla: "PM" },
  ],
  cfg: {
    vaca: { retirada: 9, iatf: 11 },
    novilha: { retirada: 7, iatf: 9 },
    dg: 30,
    gestacao: 285,
  },
  lotes: [],
};

const PENDENTE = "lotes:pendente";
const CACHE = "lotes:cache";
const RESGATE = "lotes:resgate";

/* dados salvos antes da separação por categoria viram configuração de vacas */
function migrar(x) {
  if (!x) return x;
  let y = x;
  if (y.cfg && !y.cfg.vaca) {
    const { retirada, iatf, ...resto } = y.cfg;
    y = {
      ...y,
      cfg: {
        ...resto,
        vaca: { retirada: retirada != null ? retirada : 9, iatf: iatf != null ? iatf : 11 },
        novilha: { retirada: 7, iatf: 9 },
      },
    };
  }
  /* liga cada lote de vazias ao lote de onde veio (IATF 1, 2, 3), uma vez só */
  if (Array.isArray(y.lotes) && y.lotes.some((l) => !ehPrenhas(l) && !Array.isArray(l.de))) {
    y = { ...y, lotes: y.lotes.map((l) => (ehPrenhas(l) || Array.isArray(l.de) ? l : { ...l, de: paisAntigos(l, y.lotes) })) };
  }
  return y;
}

const CATEGORIAS = [
  { k: "vaca", nome: "Vacas", uma: "vaca" },
  { k: "novilha", nome: "Novilhas", uma: "novilha" },
];
const catDe = (l) => (l && l.categoria === "novilha" ? "novilha" : "vaca");

/* dias do protocolo da categoria do lote, com recuo para a configuração antiga */
const proto = (cfg, cat) => {
  const p = cfg[cat === "novilha" ? "novilha" : "vaca"];
  if (p && p.retirada != null) return p;
  if (cat === "novilha") return { retirada: 7, iatf: 9 };
  return { retirada: cfg.retirada != null ? cfg.retirada : 9, iatf: cfg.iatf != null ? cfg.iatf : 11 };
};

/* rótulo D de cada etapa, contado a partir do dia do protocolo */
const diaD = (lote, cfg, k) => {
  const p = proto(cfg, catDe(lote));
  if (k === "d0") return "D0";
  if (k === "retirada") return "D" + p.retirada;
  if (k === "iatf") return "D" + p.iatf;
  return "D" + (p.iatf + (cfg.dg != null ? cfg.dg : 30));
};

/* previsões: cada etapa se ancora na anterior quando ela já foi feita */
function previsoes(lote, cfg) {
  const base = lote.datas.d0.feito || lote.datas.d0.prev;
  if (!base) return { d0: null, retirada: null, iatf: null, dg: null };
  const dias = proto(cfg, catDe(lote));
  const pRet = somaDias(base, dias.retirada);
  const ret = lote.datas.retirada.feito;
  const pIatf = ret ? somaDias(ret, Math.max(1, dias.iatf - dias.retirada)) : somaDias(base, dias.iatf);
  const ia = lote.datas.iatf.feito;
  const pDg = somaDias(ia || pIatf, cfg.dg != null ? cfg.dg : 30);
  return { d0: base, retirada: pRet, iatf: pIatf, dg: pDg };
}
const proximaEtapa = (lote) => ETAPAS.find((e) => !lote.datas[e.k].feito) || null;

/* Grupos de animais dentro de um lote. Só o grupo "protocolo" é trabalhado: conta como
   protocolado, desconta estoque e entra na taxa de prenhez. As prenhas e o refugo só estão
   no lote, junto no pasto, e ninguém mexe nelas. */
const GRUPOS = [
  { k: "protocolo", nome: "IATF", curto: "IATF", uma: "da IATF", acao: "fazer", cor: "var(--e-d0)" },
  { k: "prenha", nome: "Prenhas no lote", curto: "Prenhas", uma: "prenha do lote", acao: "não mexer", cor: "var(--bom)" },
  { k: "refugo", nome: "Refugo", curto: "Refugo", uma: "refugo", acao: "não mexer", cor: "var(--tinta-3)" },
];
const grupoDe = (a) => (a && (a.grupo === "prenha" || a.grupo === "refugo") ? a.grupo : "protocolo");
const grupoInfo = (k) => GRUPOS.find((g) => g.k === k) || GRUPOS[0];
const doProtocolo = (l) => l.animais.filter((a) => grupoDe(a) === "protocolo");
const doGrupo = (l, g) => l.animais.filter((a) => grupoDe(a) === g && a.s !== "fora");
const semNumeroDo = (l, g) => Number(g === "protocolo" ? l.cabecas : g === "prenha" ? l.cabecasPrenhas : l.cabecasRefugo) || 0;
const qtdGrupo = (l, g) => doGrupo(l, g).length + semNumeroDo(l, g);
/* tudo o que está no lote, protocolo, prenhas e refugo, com e sem número */
const totalLote = (l) => l.animais.filter((a) => a.s !== "fora").length + semNumeroDo(l, "protocolo") + semNumeroDo(l, "prenha") + semNumeroDo(l, "refugo");

/* resultado do lote: usa o número por número quando existe, senão o total lançado */
function resultado(lote) {
  const animais = doProtocolo(lote);
  const pr = animais.filter((a) => a.s === "prenha").length;
  const vz = animais.filter((a) => a.s === "vazia").length;
  if (pr + vz > 0) return { prenhas: pr, vazias: vz, avaliadas: pr + vz, modo: "individual" };
  const t = lote.dgTotal;
  if (t && t.prenhas + t.vazias > 0)
    return { prenhas: t.prenhas, vazias: t.vazias, avaliadas: t.prenhas + t.vazias, modo: "total" };
  return { prenhas: 0, vazias: 0, avaliadas: 0, modo: null };
}
const taxa = (pr, av) => (av > 0 ? Math.round((pr / av) * 1000) / 10 : null);

/* lote de prenhas: vacas já confirmadas prenhas, apartadas de um ou mais lotes de IATF */
const ehPrenhas = (l) => l && l.tipo === "prenhas";
/* só os lotes de IATF entram nas taxas, para a mesma vaca não contar duas vezes */
const lotesIATF = (lotes) => lotes.filter((l) => !ehPrenhas(l));

/* histórico de um número em todos os lotes de todas as fazendas */
function ficha(n, d) {
  return d.lotes
    .filter((l) => l.animais.some((a) => a.n === n))
    .map((l) => {
      const a = l.animais.find((x) => x.n === n);
      const p = previsoes(l, d.cfg);
      return {
        lote: l,
        fazenda: (d.fazendas.find((f) => f.id === l.fazendaId) || {}).nome,
        protocolo: ehPrenhas(l) ? a.entrou || l.criadoEm : l.datas.d0.feito || p.d0,
        ia: a.dataIA || (ehPrenhas(l) ? null : l.datas.iatf.feito),
        touro: a.touro || l.touro || "",
        toque: ehPrenhas(l) ? null : l.datas.dg.feito,
        s: a.s,
        prenhas: ehPrenhas(l),
        origem: a.origem || "",
        inseminador: a.inseminador || "",
        grupo: ehPrenhas(l) ? "protocolo" : grupoDe(a),
      };
    })
    .sort((x, y) => (x.protocolo < y.protocolo ? 1 : -1));
}

/* uma linha da ficha, igual em todas as telas */
function LinhaFicha({ h, cfg }) {
  if (h.prenhas) {
    return (
      <>
        <strong>{h.lote.codigo}</strong>, {h.fazenda}, lote de prenhas desde {longo(h.protocolo)}
        {h.origem ? `, veio do ${h.origem}` : ""}<br />
        {h.ia ? `inseminada ${longo(h.ia)}${h.touro ? ` com ${h.touro}` : ""}, parto previsto ${longo(somaDias(h.ia, GEST(cfg)))}` : "sem data de inseminação"}
      </>
    );
  }
  if (h.grupo !== "protocolo") {
    return (
      <>
        <strong>{h.lote.codigo}</strong>, {h.fazenda}<br />
        estava no lote como <b>{grupoInfo(h.grupo).uma}</b>, sem protocolo
      </>
    );
  }
  return (
    <>
      <strong>{h.lote.codigo}</strong>, {h.fazenda}{h.origem ? `, veio do ${h.origem}` : ""}<br />
      protocolo {longo(h.protocolo)}<br />
      {h.ia ? `inseminada ${longo(h.ia)}${h.touro ? ` com ${h.touro}` : ""}${h.inseminador ? `, por ${h.inseminador}` : ""}` : "ainda não inseminada"}<br />
      {h.s === "prenha" ? `prenha${h.toque ? `, toque ${longo(h.toque)}` : ""}` : h.s === "vazia" ? `vazia${h.toque ? `, toque ${longo(h.toque)}` : ""}` : h.s === "fora" ? "fora do lote" : "toque ainda não lançado"}
      {h.s === "prenha" && h.ia && <><br />parto previsto {longo(somaDias(h.ia, GEST(cfg)))}</>}
    </>
  );
}

/* gestação, parto previsto e repetidoras */
const GEST = (cfg) => cfg.gestacao || 285;

const dataIAde = (a, l) => a.dataIA || l.datas.iatf.feito || null;
/* animais do protocolo: é o número que importa para protocolo, estoque e taxa */
const cab = (l) => doProtocolo(l).length + (Number(l.cabecas) || 0);
const semNumeros = (l) => (Number(l.cabecas) || 0) > 0;
const entradaDe = (a, l) => a.entrou || l.criadoEm || l.datas.d0.feito || l.datas.d0.prev || null;
const SITUACAO = { "": "sem resultado", prenha: "prenha", vazia: "vazia", fora: "fora do lote" };

function partoDe(a, l, cfg) {
  if (a.s !== "prenha") return null;
  const ia = dataIAde(a, l);
  return ia ? somaDias(ia, GEST(cfg)) : null;
}

/* todas as prenhas com data de parto, ordenadas; a vaca que está no lote de origem e no
   lote de prenhas conta uma vez só, no lote mais recente */
function partos(lotes, cfg) {
  const porVaca = {};
  lotes.forEach((l) =>
    l.animais.forEach((a) => {
      const p = partoDe(a, l, cfg);
      if (!p) return;
      const ia = dataIAde(a, l);
      const atual = porVaca[a.n];
      if (!atual || ia > atual.ia || (ia === atual.ia && ehPrenhas(l))) {
        porVaca[a.n] = { n: a.n, lote: l, data: p, ia, touro: a.touro || l.touro || "" };
      }
    })
  );
  return Object.values(porVaca).sort((x, y) => x.data.localeCompare(y.data));
}

const MES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const MES_C = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const nomeMes = (iso) => {
  const m = MES[Number(iso.slice(5, 7)) - 1];
  return m[0].toUpperCase() + m.slice(1) + " de " + iso.slice(0, 4);
};
const DA_ETAPA = { d0: "do protocolo", retirada: "da retirada", iatf: "da inseminação", dg: "do toque" };

/* vacas que deram vazia mais de uma vez, em qualquer lote */
function repetidoras(lotes) {
  const m = {};
  lotesIATF(lotes).forEach((l) =>
    l.animais.forEach((a) => {
      if (a.s !== "vazia") return;
      m[a.n] = m[a.n] || { n: a.n, vezes: 0, lotes: [] };
      m[a.n].vezes++;
      m[a.n].lotes.push(l.codigo);
    })
  );
  return Object.values(m).filter((x) => x.vezes >= 2).sort((a, b) => b.vezes - a.vezes);
}

/* --------------------------------------------- juntar e apartar lotes */

/* o lote de origem deixa de existir e os animais passam para o destino, cada um com o que já tinha */
function juntarLotes(d, destinoId, origemId) {
  const de = d.lotes.find((l) => l.id === destinoId);
  const o = d.lotes.find((l) => l.id === origemId);
  if (!de || !o || de.id === o.id) return d;
  const tem = new Set(de.animais.map((a) => a.n));
  const vindos = o.animais.filter((a) => !tem.has(a.n)).map((a) => ({ ...a, origem: a.origem || o.codigo }));
  const soma = (k) => ((de.dgTotal && de.dgTotal[k]) || 0) + ((o.dgTotal && o.dgTotal[k]) || 0);
  const novo = {
    ...de,
    animais: [...de.animais, ...vindos],
    cabecas: (Number(de.cabecas) || 0) + (Number(o.cabecas) || 0),
    dgTotal: de.dgTotal || o.dgTotal ? { prenhas: soma("prenhas"), vazias: soma("vazias") } : de.dgTotal,
    touro: de.touro || o.touro,
    juncoes: [...(de.juncoes || []), { data: hojeISO(), codigo: o.codigo, qtd: cab(o), copia: o }],
    ...(Array.isArray(de.de) || Array.isArray(o.de) ? { de: [...new Set([...(de.de || []), ...(o.de || [])])].filter((id) => id !== de.id && id !== o.id) } : {}),
  };
  /* quem veio das vazias do lote juntado passa a vir do lote que ficou, para o ciclo não se perder */
  const religar = (l) => (Array.isArray(l.de) && l.de.includes(origemId) ? { ...l, de: [...new Set(l.de.map((id) => (id === origemId ? destinoId : id)))].filter((id) => id !== l.id) } : l);
  return { ...d, lotes: d.lotes.filter((l) => l.id !== origemId).map((l) => (l.id === destinoId ? novo : religar(l))) };
}

/* próximo nome livre: pula os que já existem, mesmo que algum lote tenha sido apagado ou juntado */
const proximoNome = (d, prefixo, inicio) => {
  const usados = new Set(d.lotes.map((l) => semAcento(l.codigo)));
  let n = Math.max(1, inicio);
  while (usados.has(semAcento(prefixo + n))) n++;
  return prefixo + n;
};
const sugerirCodigo = (d, fazendaId, categoria) => {
  const f = d.fazendas.find((x) => x.id === fazendaId) || d.fazendas[0];
  const n = d.lotes.filter((l) => !ehPrenhas(l) && l.fazendaId === fazendaId && catDe(l) === categoria).length + 1;
  return proximoNome(d, `${categoria === "novilha" ? "N" : ""}${f.sigla}`, n);
};
const sugerirCodigoPrenhas = (d, fazendaId) => {
  const f = d.fazendas.find((x) => x.id === fazendaId) || d.fazendas[0];
  return proximoNome(d, `Prenhas ${f.sigla}`, d.lotes.filter((l) => ehPrenhas(l) && l.fazendaId === fazendaId).length + 1);
};

function novoLotePrenhas({ codigo, fazendaId, pasto, data, animais, cabecas, obs }) {
  return {
    id: String(Date.now()) + "p",
    tipo: "prenhas",
    fazendaId,
    codigo,
    pasto: pasto || "",
    criadoEm: data,
    categoria: "vaca",
    ecc: null,
    animais,
    cabecas: cabecas || 0,
    /* as etapas ficam fechadas: lote de prenhas não entra na agenda nem desconta estoque */
    datas: { d0: { prev: null, feito: data }, retirada: { feito: data }, iatf: { feito: data }, dg: { feito: data } },
    movs: pasto ? [{ data, pasto }] : [],
    conf: {},
    manejos: {},
    obs: obs || "",
  };
}

/* separa as prenhas e as vazias de um ou mais lotes já tocados */
function apartarLotes(d, op) {
  const fontes = d.lotes.filter((l) => op.loteIds.includes(l.id));
  const data = op.data || hojeISO();
  const prenhas = [], vazias = [];
  let prenhasSemNumero = 0, vaziasSemNumero = 0;
  fontes.forEach((l) => {
    const r = resultado(l);
    /* prenhas que já estavam no lote, fora do protocolo, vão junto para o lote de prenhas */
    doGrupo(l, "prenha").forEach((a) => {
      prenhas.push({ n: a.n, entrou: data, origem: l.codigo, s: "prenha", obs: [a.obs, "já estava prenha, sem IATF"].filter(Boolean).join(" · ") });
    });
    prenhasSemNumero += semNumeroDo(l, "prenha");
    if (r.modo === "total") { prenhasSemNumero += r.prenhas; vaziasSemNumero += r.vazias; return; }
    doProtocolo(l).forEach((a) => {
      const base = { n: a.n, entrou: data, origem: l.codigo, ...(a.obs ? { obs: a.obs } : {}) };
      if (a.s === "prenha") {
        prenhas.push({ ...base, s: "prenha", dataIA: dataIAde(a, l), touro: a.touro || l.touro || "", ...(a.inseminador ? { inseminador: a.inseminador } : {}) });
      } else if (a.s === "vazia") {
        vazias.push({ ...base, s: "" });
      }
    });
  });

  let lotes = d.lotes;
  const criados = [];
  const para = [];
  const unicos = (lista) => { const v = new Set(); return lista.filter((a) => (v.has(a.n) ? false : (v.add(a.n), true))); };

  if (op.prenhas.modo === "novo" && (prenhas.length || prenhasSemNumero)) {
    const nl = novoLotePrenhas({
      codigo: op.prenhas.codigo, fazendaId: op.prenhas.fazendaId, pasto: op.prenhas.pasto, data,
      animais: unicos(prenhas), cabecas: prenhasSemNumero,
      obs: `Prenhas de ${fontes.map((l) => l.codigo).join(", ")}`,
    });
    lotes = [...lotes, nl];
    criados.push(nl.id);
    para.push(nl.codigo);
  } else if (op.prenhas.modo === "existente" && op.prenhas.destinoId) {
    lotes = lotes.map((l) => {
      if (l.id !== op.prenhas.destinoId) return l;
      const tem = new Set(l.animais.map((a) => a.n));
      para.push(l.codigo);
      return { ...l, animais: [...l.animais, ...unicos(prenhas).filter((a) => !tem.has(a.n))], cabecas: (Number(l.cabecas) || 0) + prenhasSemNumero };
    });
  }

  if (op.vazias.modo === "novo" && (vazias.length || vaziasSemNumero)) {
    const id = String(Date.now()) + "v";
    const nl = {
      id, fazendaId: op.vazias.fazendaId, codigo: op.vazias.codigo, pasto: op.vazias.pasto || "",
      criadoEm: data, categoria: op.vazias.categoria, ecc: null,
      animais: unicos(vazias), cabecas: vaziasSemNumero || null,
      /* liga ao lote de onde as vazias vieram: é assim que vira IATF 2, IATF 3 */
      de: fontes.filter((l) => !ehPrenhas(l)).map((l) => l.id),
      datas: { d0: { prev: op.vazias.dataProtocolo || null, feito: null }, retirada: { feito: null }, iatf: { feito: null }, dg: { feito: null } },
      movs: op.vazias.pasto ? [{ data, pasto: op.vazias.pasto }] : [],
      obs: `Vazias de ${fontes.map((l) => l.codigo).join(", ")}`,
    };
    lotes = [...lotes, nl];
    criados.push(id);
    para.push(nl.codigo);
  }

  lotes = lotes.map((l) => (op.loteIds.includes(l.id) ? { ...l, apartadoEm: data, apartadoPara: para } : l));
  return { d: { ...d, lotes }, criados, prenhas: prenhas.length + prenhasSemNumero, vazias: vazias.length + vaziasSemNumero };
}

/* --------------------------------------------- ciclo de IATF: IATF 1, 2, 3 e DG final */

/* O lote de vazias guarda de quais lotes veio (l.de). Daí sai a rodada (IATF 1, 2, 3...)
   e o ciclo inteiro, que soma as prenhas de todas as rodadas para a taxa final. */
const RODADAS_DO_CICLO = 3;
const COR_RODADA = ["var(--fabro)", "var(--e-d0)", "var(--e-ia)", "var(--e-ret)"];
const corRodada = (n) => COR_RODADA[Math.min(n, COR_RODADA.length) - 1];
const naIATF = (l) => doProtocolo(l).filter((a) => a.s !== "fora").length + (Number(l.cabecas) || 0);

/* lotes antigos, de antes de guardar a ligação: descobre pelo apartar ou pela observação "Vazias de ..." */
function paisAntigos(l, lotes) {
  const outros = lotes.filter((o) => o.id !== l.id && !ehPrenhas(o));
  const peloApartar = outros.filter((o) => (o.apartadoPara || []).includes(l.codigo));
  if (peloApartar.length) return peloApartar.map((o) => o.id);
  const m = /^vazias d[oe]s? (.+)$/i.exec(String(l.obs || "").split("\n")[0].trim());
  if (!m) return [];
  const codigos = m[1].replace(/[,.]? juntadas.*$/i, "").split(/,| e /).map((x) => semAcento(x.trim())).filter(Boolean);
  return outros.filter((o) => codigos.includes(semAcento(o.codigo))).map((o) => o.id);
}

function montarCiclos(lotes) {
  const iatf = lotesIATF(lotes);
  const porId = Object.fromEntries(iatf.map((l) => [l.id, l]));
  const pais = (l) => [...new Set((l.de || []).filter((id) => id !== l.id && porId[id]))];

  const rodada = {};
  const calc = (l, caminho) => {
    if (rodada[l.id]) return rodada[l.id];
    if (caminho.has(l.id)) return 1;
    caminho.add(l.id);
    const ps = pais(l);
    const r = ps.length ? 1 + Math.max(...ps.map((id) => calc(porId[id], caminho))) : 1;
    caminho.delete(l.id);
    return (rodada[l.id] = r);
  };
  iatf.forEach((l) => calc(l, new Set()));

  /* lotes ligados entre si formam um ciclo */
  const chefe = {};
  const raiz = (id) => (chefe[id] && chefe[id] !== id ? (chefe[id] = raiz(chefe[id])) : id);
  iatf.forEach((l) => pais(l).forEach((p) => { const a = raiz(l.id), b = raiz(p); if (a !== b) chefe[a] = b; }));
  const temFilho = new Set(iatf.flatMap((l) => pais(l)));
  const grupos = {};
  iatf.forEach((l) => (grupos[raiz(l.id)] = grupos[raiz(l.id)] || []).push(l));

  const ciclos = Object.values(grupos).map((ls) => {
    const rodadas = [];
    ls.forEach((l) => {
      const n = rodada[l.id];
      const r = resultado(l);
      const ps = pais(l).map((id) => porId[id]);
      /* quem já estava nas rodadas anteriores (vazia ou sem resultado) não conta de novo no ciclo */
      const jaEstava = new Set(ps.flatMap((p) => doProtocolo(p).filter((a) => a.s !== "prenha" && a.s !== "fora").map((a) => a.n)));
      const herdNum = doProtocolo(l).filter((a) => a.s !== "fora" && jaEstava.has(a.n)).length;
      const vaziasPais = ps.reduce((s, p) => s + resultado(p).vazias, 0);
      const herdSemNum = Math.min(Number(l.cabecas) || 0, Math.max(0, vaziasPais - herdNum));
      const entram = naIATF(l);
      const x = (rodadas[n - 1] = rodadas[n - 1] || { n, lotes: [], protocoladas: 0, novas: 0, prenhas: 0, vazias: 0, avaliadas: 0, pendentes: 0 });
      x.lotes.push(l);
      x.protocoladas += entram;
      x.novas += Math.max(0, entram - herdNum - herdSemNum);
      x.prenhas += r.prenhas;
      x.vazias += r.vazias;
      x.avaliadas += r.avaliadas;
      if (!l.datas.dg.feito) x.pendentes += entram;
    });
    const lista = rodadas.filter(Boolean);
    let acumPr = 0, acumEntraram = 0;
    lista.forEach((x) => {
      acumPr += x.prenhas;
      acumEntraram += x.novas;
      x.taxa = taxa(x.prenhas, x.avaliadas);
      x.acumulada = taxa(acumPr, acumEntraram);
      x.lotes.sort((a, b) => a.codigo.localeCompare(b.codigo));
    });
    const entraram = lista.reduce((s, x) => s + x.novas, 0);
    const prenhas = lista.reduce((s, x) => s + x.prenhas, 0);
    const pendentes = lista.reduce((s, x) => s + x.pendentes, 0);
    const folhas = ls.filter((l) => !temFilho.has(l.id));
    const ultima = lista[lista.length - 1];
    const aguardando = !pendentes && folhas.some((l) => resultado(l).vazias > 0 && !l.apartadoEm && rodada[l.id] < RODADAS_DO_CICLO);
    const status = pendentes ? "andamento" : aguardando ? "aguardando" : "concluido";
    const primeiros = lista[0].lotes;
    const inicio = primeiros.map((l) => l.datas.d0.feito || l.datas.d0.prev || l.criadoEm || "").filter(Boolean).sort()[0] || "";
    const fim = status === "concluido" ? ls.map((l) => l.datas.dg.feito).filter(Boolean).sort().pop() : null;
    return {
      id: primeiros[0].id,
      nome: primeiros.map((l) => l.codigo).join(" + "),
      fazendaId: primeiros[0].fazendaId,
      categoria: catDe(primeiros[0]),
      lotes: ls,
      rodadas: lista,
      entraram,
      prenhas,
      pendentes,
      vaziasFinais: Math.max(0, entraram - prenhas - pendentes),
      taxaFinal: lista.some((x) => x.avaliadas > 0) ? taxa(prenhas, entraram) : null,
      status,
      proxima: ultima.n + 1,
      folhas: folhas.filter((l) => resultado(l).vazias > 0 && !l.apartadoEm),
      inicio,
      fim,
    };
  });
  return { ciclos, rodada };
}

/* --------------------------------------------- relatório do toque */

/* lotes que tiveram o toque num dia */
const lotesDoToque = (d, data) =>
  lotesIATF(d.lotes).filter((l) => l.datas.dg.feito === data || (l.conf && l.conf.dg && l.conf.dg.data === data));

/* dias em que houve toque, do mais recente para o mais antigo */
const diasDeToque = (d) =>
  [...new Set(lotesIATF(d.lotes).filter((l) => l.datas.dg.feito && resultado(l).avaliadas > 0).map((l) => l.datas.dg.feito))]
    .sort((a, b) => b.localeCompare(a));

/* monta tudo o que o relatório mostra; fica pronto para virar link (sem depender do resto do sistema) */
function montarRelatorioToque(d, data, autor) {
  const lotes = lotesDoToque(d, data);
  const nomeFaz = (id) => (d.fazendas.find((f) => f.id === id) || {}).nome || "";
  const grupos = { touro: {}, inseminador: {}, categoria: {}, ecc: {} };
  const somar = (g, k, p, v) => { const x = (grupos[g][k] = grupos[g][k] || { p: 0, v: 0 }); x.p += p; x.v += v; };
  const partos = {};

  const rl = lotes.map((l) => {
    const r = resultado(l);
    const cat = catDe(l) === "novilha" ? "Novilhas" : "Vacas";
    const ecc = l.ecc ? `Escore ${l.ecc}` : "Sem escore";
    const prenhas = [], vazias = [];
    if (r.modo === "individual") {
      doProtocolo(l).forEach((a) => {
        if (a.s !== "prenha" && a.s !== "vazia") return;
        const p = a.s === "prenha" ? 1 : 0;
        (p ? prenhas : vazias).push(a.n);
        somar("touro", a.touro || l.touro || "Sem touro", p, 1 - p);
        somar("inseminador", a.inseminador || "Não informado", p, 1 - p);
        somar("categoria", cat, p, 1 - p);
        somar("ecc", ecc, p, 1 - p);
        const ia = dataIAde(a, l);
        if (p && ia) { const k = somaDias(ia, GEST(d.cfg)).slice(0, 7); partos[k] = (partos[k] || 0) + 1; }
      });
    } else if (r.modo === "total") {
      somar("touro", l.touro || "Sem touro", r.prenhas, r.vazias);
      somar("inseminador", "Não informado", r.prenhas, r.vazias);
      somar("categoria", cat, r.prenhas, r.vazias);
      somar("ecc", ecc, r.prenhas, r.vazias);
      if (l.datas.iatf.feito && r.prenhas) { const k = somaDias(l.datas.iatf.feito, GEST(d.cfg)).slice(0, 7); partos[k] = (partos[k] || 0) + r.prenhas; }
    }
    const ia = l.datas.iatf.feito;
    const m = (l.manejos || {}).dg;
    return {
      id: l.id, codigo: l.codigo, fazenda: nomeFaz(l.fazendaId), categoria: cat, pasto: l.pasto || "",
      ecc: l.ecc || "", touro: l.touro || "", ia, diasGestacao: ia ? entreDias(ia, data) : null,
      animais: cab(l), tocadas: r.avaliadas, prenhas: r.prenhas, vazias: r.vazias,
      semResultado: r.modo === "individual" ? doProtocolo(l).filter((a) => !a.s).length : Math.max(0, cab(l) - r.avaliadas),
      taxa: taxa(r.prenhas, r.avaliadas), listaPrenhas: prenhas, listaVazias: vazias, modo: r.modo,
      prenhasNoLote: qtdGrupo(l, "prenha"), refugo: qtdGrupo(l, "refugo"), totalLote: totalLote(l),
      horario: m && m.inicio && m.fim ? `${m.inicio} às ${m.fim}` : "",
    };
  });

  const t = rl.reduce((a, x) => ({ tocadas: a.tocadas + x.tocadas, prenhas: a.prenhas + x.prenhas, vazias: a.vazias + x.vazias, semResultado: a.semResultado + x.semResultado, animais: a.animais + x.animais }),
    { tocadas: 0, prenhas: 0, vazias: 0, semResultado: 0, animais: 0 });
  const lista = (g) => Object.entries(grupos[g])
    .map(([nome, x]) => ({ nome, p: x.p, v: x.v, t: x.p + x.v, taxa: taxa(x.p, x.p + x.v) }))
    .sort((a, b) => b.t - a.t || a.nome.localeCompare(b.nome));

  return {
    tipo: "toque",
    versao: 1,
    data,
    emitidoEm: new Date().toISOString(),
    autor: autor || "",
    gestacao: GEST(d.cfg),
    fazendas: [...new Set(rl.map((x) => x.fazenda))],
    lotes: rl,
    totais: { ...t, taxa: taxa(t.prenhas, t.tocadas) },
    grupos: { touro: lista("touro"), inseminador: lista("inseminador"), categoria: lista("categoria"), ecc: lista("ecc") },
    partos: Object.entries(partos).sort().map(([mes, qtd]) => ({ mes, qtd })),
  };
}

/* texto curto para o WhatsApp */
function textoRelatorioToque(r) {
  let t = `*RELATÓRIO DE TOQUE*\n_${diaSemana(r.data)} ${longo(r.data)} · ${r.fazendas.join(", ")}_\n\n`;
  t += `🎯 *Prenhez geral: ${r.totais.taxa === null ? "—" : r.totais.taxa + "%"}*\n`;
  t += `🐄 ${r.totais.tocadas} tocadas · ✅ ${r.totais.prenhas} prenhas · ❌ ${r.totais.vazias} vazias\n`;
  r.lotes.forEach((l) => {
    t += `\n*${l.codigo}* (${l.fazenda}, ${l.categoria.toLowerCase()})\n`;
    t += `${l.prenhas} prenhas de ${l.tocadas} · *${l.taxa === null ? "—" : l.taxa + "%"}*`;
    if (l.touro) t += ` · ${l.touro}`;
    t += "\n";
    if (l.listaVazias.length) t += `Vazias: ${l.listaVazias.join(", ")}\n`;
  });
  if (r.grupos.touro.length > 1) {
    t += `\n*Por touro*\n` + r.grupos.touro.map((g) => `• ${g.nome}: ${g.taxa}% (${g.p}/${g.t})`).join("\n") + "\n";
  }
  if (r.partos.length) {
    t += `\n*Partos previstos*\n` + r.partos.map((p) => `• ${nomeMes(p.mes + "-01")}: ${p.qtd}`).join("\n") + "\n";
  }
  return t.trim();
}

/* --------------------------------------------- estoque de medicamentos */

const UNIDADES = { un: "un", ml: "ml", dose: "doses", frasco: "frascos" };
const ETAPAS_USO = ["d0", "retirada", "iatf"];
const ESTOQUE_PADRAO = {
  produtos: [
    { id: "p-implante", nome: "Implante de progesterona", unidade: "un" },
    { id: "p-be", nome: "Benzoato de estradiol", unidade: "ml" },
    { id: "p-pgf", nome: "Prostaglandina (PGF)", unidade: "ml" },
    { id: "p-ecg", nome: "eCG", unidade: "ml" },
    { id: "p-ce", nome: "Cipionato de estradiol", unidade: "ml" },
    { id: "p-semen", nome: "Sêmen", unidade: "dose" },
  ],
  /* quanto cada etapa usa por animal; vaca e novilha podem ter doses diferentes */
  uso: [
    { id: "u1", produtoId: "p-implante", etapa: "d0", vaca: 1, novilha: 1 },
    { id: "u2", produtoId: "p-semen", etapa: "iatf", vaca: 1, novilha: 1 },
  ],
  movs: [],
};
const estoqueDe = (d) => d.estoque || ESTOQUE_PADRAO;
const fmtQtd = (n) => {
  const v = Math.round(Number(n || 0) * 100) / 100;
  return v.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
};
const usoDaEtapa = (est, etapa, cat) =>
  est.uso
    .filter((u) => u.etapa === etapa)
    .map((u) => ({ produtoId: u.produtoId, qtd: Number(cat === "novilha" ? u.novilha : u.vaca) || 0 }))
    .filter((u) => u.qtd > 0);
/* efeito de cada movimentação no saldo: entrada soma, saída tira; correção e estorno já vêm com o sinal */
const efeitoMov = (m) => (m.tipo === "entrada" ? 1 : m.tipo === "saida" ? -1 : 1) * Number(m.qtd || 0);
const saldoDe = (est, produtoId) =>
  est.movs.filter((m) => m.produtoId === produtoId).reduce((s, m) => s + efeitoMov(m), 0);

/* nada sai do histórico: desfazer um lançamento cria um estorno com o efeito contrário */
function estornar(m, obs) {
  return {
    id: `${Date.now()}-e-${m.id}`, produtoId: m.produtoId, data: hojeISO(), tipo: "estorno",
    qtd: -efeitoMov(m), ref: m.id, fazendaId: m.fazendaId || null,
    loteId: m.loteId || null, loteCodigo: m.loteCodigo || "", etapa: m.etapa || null, auto: !!m.auto, obs,
  };
}
const fazendaDoMov = (d, m) => m.fazendaId || (d.lotes.find((l) => l.id === m.loteId) || {}).fazendaId || null;

/* quando uma etapa passa a feita, sai do estoque o que o protocolo usa; quando é desfeita, volta */
function sincronizarEstoque(antes, depois) {
  const est = estoqueDe(depois);
  if (!est.uso.length) return depois;
  let movs = est.movs;
  let mudou = false;
  const mapa = {};
  antes.lotes.forEach((l) => { mapa[l.id] = l; });
  depois.lotes.forEach((l) => {
    const a = mapa[l.id];
    if (ehPrenhas(l)) return; /* lote de prenhas não passa por protocolo */
    if (!a && l.separadoEm) return; /* lote que voltou de uma junção desfeita já foi descontado */
    ETAPAS_USO.forEach((k) => {
      const feitoAntes = a ? !!a.datas[k].feito : false;
      const feitoDepois = !!l.datas[k].feito;
      if (!feitoAntes && feitoDepois) {
        const animais = cab(l);
        if (!animais) return;
        usoDaEtapa(est, k, catDe(l)).forEach((u, i) => {
          movs = [...movs, {
            id: `${Date.now()}-${l.id}-${k}-${i}`, produtoId: u.produtoId, data: l.datas[k].feito, tipo: "saida",
            qtd: u.qtd * animais, animais, loteId: l.id, loteCodigo: l.codigo, etapa: k, auto: true,
            fazendaId: l.fazendaId,
          }];
          mudou = true;
        });
      } else if (feitoAntes && !feitoDepois) {
        /* etapa desfeita: as saídas dela ficam no histórico, estornadas */
        const hoje = hojeISO();
        const alvo = movs.filter((m) => m.auto && m.tipo === "saida" && m.loteId === l.id && m.etapa === k && !m.estornadoEm);
        if (alvo.length) {
          const ids = new Set(alvo.map((m) => m.id));
          movs = [
            ...movs.map((m) => (ids.has(m.id) ? { ...m, estornadoEm: hoje } : m)),
            ...alvo.map((m) => estornar(m, `${NOME_ETAPA[k] || k} desfeita no ${l.codigo}`)),
          ];
          mudou = true;
        }
      }
    });
  });
  return mudou ? { ...depois, estoque: { ...est, movs } } : depois;
}

/* quanto ainda vai precisar: etapas que faltam nos lotes + projeções */
function necessidade(d) {
  const est = estoqueDe(d);
  const nec = {};
  const soma = (pid, q, origem) => {
    nec[pid] = nec[pid] || { lotes: 0, projecoes: 0 };
    nec[pid][origem] += q;
  };
  lotesIATF(d.lotes).forEach((l) => {
    const animais = cab(l);
    if (!animais) return;
    ETAPAS_USO.forEach((k) => {
      if (l.datas[k].feito) return;
      usoDaEtapa(est, k, catDe(l)).forEach((u) => soma(u.produtoId, u.qtd * animais, "lotes"));
    });
  });
  (d.projecoes || []).forEach((p) => {
    ETAPAS_USO.forEach((k) =>
      usoDaEtapa(est, k, p.categoria).forEach((u) => soma(u.produtoId, u.qtd * (Number(p.qtd) || 0), "projecoes"))
    );
  });
  return nec;
}

const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const DIAS_LONGO = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const diaSemana = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return DIAS[new Date(y, m - 1, d).getDay()];
};

/* tempos de manejo */
const minutos = (i, f) => {
  if (!i || !f) return null;
  const [hi, mi] = i.split(":").map(Number), [hf, mf] = f.split(":").map(Number);
  const t = hf * 60 + mf - (hi * 60 + mi);
  return t > 0 ? t : null;
};
const entreDias = (a, b) => {
  if (!a || !b) return null;
  const [y1, m1, d1] = a.split("-").map(Number), [y2, m2, d2] = b.split("-").map(Number);
  return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
};
const duracao = (t) => (t === null ? "" : `${Math.floor(t / 60)}h${String(t % 60).padStart(2, "0")}`);
const ritmo = (qtd, t) => (t && qtd ? Math.round((qtd / t) * 60) : null);

/* --------------------------------------------------------- navegação/ícones */

const lerRota = () => (window.location.hash || "#/").slice(1).split("/").filter(Boolean);
const ir = (h) => { window.location.hash = h; };

const ICONES = {
  casa: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></>,
  brinco: <><path d="M12 2.5 19.5 8v11a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 19V8z" /><circle cx="12" cy="8" r="1.4" /><path d="M9 15h6" /></>,
  curral: <><path d="M5 3v18M12 3v18M19 3v18" /><path d="M2 8h20M2 15h20" /></>,
  grafico: <><path d="M3 21h18" /><path d="M6 17v-6" /><path d="M11 17V6" /><path d="M16 17v-4" /><path d="M21 17V9" /></>,
  conversa: <path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z" />,
  baixar: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M4 21h16" /></>,
  ajustes: <><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>,
  pontos: <><circle cx="5" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="19" cy="12" r="1.3" /></>,
  mais: <path d="M12 5v14M5 12h14" />,
  voltar: <path d="m15 18-6-6 6-6" />,
  sair: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5" /><path d="M21 12H9" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  nuvem: <path d="M17.5 19H7a5 5 0 1 1 1.2-9.86A6 6 0 0 1 19.5 11 4 4 0 0 1 17.5 19z" />,
  semNuvem: <><path d="M17.5 19H7a5 5 0 0 1-1.6-9.74M9.5 6.3A6 6 0 0 1 19.5 11a4 4 0 0 1 1.8 6.1" /><path d="m3 3 18 18" /></>,
  seta: <path d="m9 18 6-6-6-6" />,
  alerta: <><path d="M12 3 2 20h20z" /><path d="M12 10v4" /><path d="M12 17h.01" /></>,
  frasco: <><path d="M9 3h6" /><path d="M10 3v4l-4 6v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6l-4-6V3" /><path d="M7 15h10" /></>,
  lapis: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>,
  lista: <><path d="M9 6h12M9 12h12M9 18h12" /><circle cx="4" cy="6" r="1.3" /><circle cx="4" cy="12" r="1.3" /><circle cx="4" cy="18" r="1.3" /></>,
  coracao: <path d="M12 21s-7-4.35-7-10a4 4 0 0 1 7-2.65A4 4 0 0 1 19 11c0 5.65-7 10-7 10z" />,
  desfazer: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>,
  separar: <><path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="M21 3l-7 7" /><path d="M3 3l7 7" /><path d="M12 22v-8.3" /></>,
  ciclo: <><path d="M21 12a9 9 0 0 1-15.5 6.2" /><path d="M3 12A9 9 0 0 1 18.5 5.8" /><path d="M18 2v4h-4" /><path d="M6 22v-4h4" /></>,
};
function Icone({ n, t = 20 }) {
  return (
    <svg width={t} height={t} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONES[n]}
    </svg>
  );
}

const NAV = [
  { r: "", h: "#/", nome: "Início", ic: "casa" },
  { r: "animais", h: "#/animais", nome: "Animais", ic: "brinco" },
  { r: "manejo", h: "#/manejo", nome: "Manejo", ic: "curral" },
  { r: "situacao", h: "#/situacao", nome: "Situação", ic: "lista" },
  { r: "prenhas", h: "#/prenhas", nome: "Prenhas", ic: "coracao" },
  { r: "indices", h: "#/indices", nome: "Índices", ic: "grafico" },
  { r: "ciclos", h: "#/ciclos", nome: "Ciclos", ic: "ciclo" },
  { r: "estoque", h: "#/estoque", nome: "Estoque", ic: "frasco" },
  { r: "resumo", h: "#/resumo", nome: "Resumo", ic: "conversa" },
  { r: "exportar", h: "#/exportar", nome: "Planilhas", ic: "baixar" },
  { r: "ajustes", h: "#/ajustes", nome: "Ajustes", ic: "ajustes" },
];
const NAV_CEL = [NAV[0], NAV[1], NAV[2], NAV[3], { r: "mais", h: "#/mais", nome: "Mais", ic: "pontos" }];

function Pagina({ titulo, sub, voltar, acoes, children, estreita }) {
  return (
    <div className={"pagina" + (estreita ? " estreita" : "")}>
      {voltar && (
        <a className="voltar" href={voltar.h}>
          <Icone n="voltar" t={18} />{voltar.nome}
        </a>
      )}
      <div className="pagina-topo">
        <div>
          <h1>{titulo}</h1>
          {sub && <p className="sub">{sub}</p>}
        </div>
        {acoes && <div className="acoes">{acoes}</div>}
      </div>
      {children}
    </div>
  );
}

function Abas({ itens, valor, mudar }) {
  return (
    <div className="abas" role="tablist">
      {itens.map((x) => (
        <button key={x.id} type="button" role="tab" aria-selected={valor === x.id}
          className={"aba" + (valor === x.id ? " on" : "")} onClick={() => mudar(x.id)}>
          {x.nome}
        </button>
      ))}
    </div>
  );
}

const ESCORES = ["1", "1.5", "2", "2.5", "3", "3.5", "4", "4.5", "5"];

/* ------------------------------------------------------------------- app  */

export default function App({ eu, sair, expirou }) {
  const [d, setD] = useState(null);
  const [erro, setErro] = useState("");
  const [leu, setLeu] = useState(false);
  const [estado, setEstado] = useState("ok"); // ok | salvando | offline
  const [aba, setAba] = useState("todas");
  const [rota, setRota] = useState(lerRota());
  const [resgate, setResgate] = useState(null);
  const [semVolume, setSemVolume] = useState(false);
  const [curralLotes, setCurralLotes] = useState(null); // ids dos lotes no modo curral

  /* avisa o administrador se o servidor estiver gravando fora do volume */
  useEffect(() => {
    if (!eu.admin) return;
    api.status().then((r) => { if (r.ok && r.j && r.j.risco) setSemVolume(true); }).catch(() => {});
  }, [eu.admin]);

  const versao = useRef(0);
  const pendente = useRef(null);
  const enviando = useRef(false);

  useEffect(() => {
    const mudou = () => { setRota(lerRota()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", mudou);
    return () => window.removeEventListener("hashchange", mudou);
  }, []);

  /* manda para o servidor o que está pendente, uma gravação por vez */
  const descarregar = async () => {
    if (enviando.current) return;
    enviando.current = true;
    try {
      while (pendente.current) {
        const dados = pendente.current;
        setEstado("salvando");
        let r;
        try {
          r = await api.gravar(dados, versao.current);
        } catch {
          setEstado("offline");
          break;
        }
        if (r.status === 401) { setEstado("offline"); expirou(); break; }
        if (r.status === 409) {
          versao.current = r.j.versao;
          pendente.current = null;
          local.apagar(PENDENTE);
          if (r.j.dados) local.gravar(CACHE, { dados: r.j.dados, versao: r.j.versao });
          setD(migrar(r.j.dados) || PADRAO);
          setEstado("ok");
          setErro("Outra pessoa salvou uma mudança antes de você. A tela foi atualizada com o que está no sistema: confira e refaça a sua última alteração.");
          break;
        }
        if (!r.ok) {
          setEstado("offline");
          setErro("O servidor não aceitou a gravação agora. Vou tentar de novo sozinho.");
          break;
        }
        versao.current = r.j.versao;
        local.gravar(CACHE, { dados, versao: r.j.versao });
        if (pendente.current === dados) {
          pendente.current = null;
          local.apagar(PENDENTE);
        } else {
          local.gravar(PENDENTE, { dados: pendente.current, base: versao.current });
        }
        setEstado("ok");
        setErro("");
      }
    } finally {
      enviando.current = false;
    }
  };

  useEffect(() => {
    let vivo = true;
    (async () => {
      const pend = local.ler(PENDENTE);
      const cache = local.ler(CACHE);
      let r = null;
      try { r = await api.ler(); } catch { /* sem internet */ }
      if (!vivo) return;
      if (r && r.status === 401) { expirou(); return; }
      if (r && r.ok) {
        versao.current = r.j.versao;
        if (r.j.dados) local.gravar(CACHE, { dados: r.j.dados, versao: r.j.versao });
        /* servidor vazio mas o aparelho tem lotes guardados: o servidor perdeu os dados
           (deploy sem volume, banco novo). Guarda a cópia à parte e oferece recuperar. */
        const copia = (pend && pend.dados) || (cache && cache.dados);
        if (!r.j.dados && copia && Array.isArray(copia.lotes) && copia.lotes.length) {
          local.gravar(RESGATE, { dados: copia, guardadoEm: new Date().toISOString() });
        }
        const resg = local.ler(RESGATE);
        if (!r.j.dados && resg && resg.dados && resg.dados.lotes && resg.dados.lotes.length) setResgate(resg);
        if (pend && pend.base === r.j.versao) {
          const dados = migrar(pend.dados);
          pendente.current = dados;
          setD(dados);
          setLeu(true);
          descarregar();
        } else {
          if (pend) {
            local.apagar(PENDENTE);
            setErro("Este aparelho tinha mudanças feitas sem internet, mas o sistema já foi alterado por outra pessoa. Ficou valendo o que está no sistema.");
          }
          setD(r.j.dados ? migrar(r.j.dados) : PADRAO);
          setLeu(true);
        }
      } else if (pend || cache) {
        versao.current = pend ? pend.base : cache.versao;
        const dados = migrar(pend ? pend.dados : cache.dados);
        if (pend) pendente.current = dados;
        setD(dados);
        setLeu(true);
        setEstado("offline");
      } else {
        setD(PADRAO);
        setLeu(false);
        setErro("Não consegui falar com o servidor. Confira a internet e abra de novo. Não cadastre nada ainda, para não perder.");
      }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* tenta de novo quando a internet volta */
  useEffect(() => {
    const tentar = () => { if (pendente.current) descarregar(); };
    window.addEventListener("online", tentar);
    const t = setInterval(tentar, 15000);
    return () => { window.removeEventListener("online", tentar); clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* grava como está, sem mexer no estoque (usado para restaurar backup) */
  const salvarDireto = (novo) => {
    if (!leu) {
      setErro("Não vou salvar enquanto não conseguir ler o que já existe, para não apagar seus lotes. Feche e abra de novo.");
      return;
    }
    setD(novo);
    pendente.current = novo;
    local.gravar(PENDENTE, { dados: novo, base: versao.current });
    descarregar();
  };
  /* toda gravação normal passa pelo estoque: etapa marcada desconta, etapa desfeita devolve */
  const salvar = (novo) => salvarDireto(sincronizarEstoque(d, novo));

  /* troca o número de uma vaca no lote e, se pedir, no histórico dela nos outros lotes */
  const trocarNumero = (loteId, de, para, emTodos) => {
    const novoN = String(para || "").trim();
    if (!novoN || novoN === de) return "Escreva o número novo.";
    const lote = d.lotes.find((l) => l.id === loteId);
    if (lote.animais.some((a) => a.n === novoN)) return `O número ${novoN} já está no ${lote.codigo}.`;
    const troca = (l) => ({
      ...l,
      animais: l.animais.map((a) => (a.n === de ? { ...a, n: novoN, numeroAntigo: a.numeroAntigo || de } : a)),
      conf: Object.fromEntries(Object.entries(l.conf || {}).map(([k, c]) => [k, {
        ...c,
        presentes: (c.presentes || []).map((x) => (x === de ? novoN : x)),
        ausentes: (c.ausentes || []).map((x) => (x === de ? novoN : x)),
      }])),
    });
    salvar({
      ...d,
      lotes: d.lotes.map((l) =>
        l.id === loteId || (emTodos && l.animais.some((a) => a.n === de) && !l.animais.some((a) => a.n === novoN)) ? troca(l) : l
      ),
    });
    return null;
  };

  const juntar = (destinoId, origemId) => salvar(juntarLotes(d, destinoId, origemId));
  /* junta vários lotes num só de uma vez */
  const juntarVarios = (destinoId, origemIds) =>
    salvar(origemIds.filter((id) => id !== destinoId).reduce((acc, id) => juntarLotes(acc, destinoId, id), d));
  const apartar = (op) => {
    const r = apartarLotes(d, op);
    salvar(r.d);
    return r;
  };
  /* aplica a mesma mudança em vários lotes numa gravação só (curral com vários lotes) */
  const mudarLotes = (fn) => salvar({ ...d, lotes: d.lotes.map((l) => fn(l)) });

  const desfazer = (destinoId, indice) => {
    const de = d.lotes.find((l) => l.id === destinoId);
    if (!de) return;
    const j = (de.juncoes || [])[indice];
    if (!j) return;
    const voltam = de.animais.filter((a) => a.origem === j.codigo).map(({ origem, ...r }) => r);
    const base = j.copia || {
      fazendaId: de.fazendaId,
      pasto: de.pasto,
      criadoEm: de.criadoEm,
      ecc: de.ecc,
      touro: de.touro,
      datas: JSON.parse(JSON.stringify(de.datas)),
      movs: [],
      conf: {},
      manejos: {},
      dgTotal: null,
      obs: `Separado do ${de.codigo} em ${longo(hojeISO())}. Confira as datas.`,
    };
    const restaurado = {
      ...base,
      id: String(Date.now()),
      codigo: j.codigo,
      animais: voltam,
      cabecas: Math.max(0, Number(j.qtd || 0) - voltam.length),
      juncoes: [],
      separadoEm: hojeISO(),
    };
    const sobra = {
      ...de,
      animais: de.animais.filter((a) => a.origem !== j.codigo),
      cabecas: Math.max(0, (Number(de.cabecas) || 0) - Math.max(0, Number(j.qtd || 0) - voltam.length)),
      juncoes: (de.juncoes || []).filter((_, i) => i !== indice),
    };
    salvar({ ...d, lotes: [...d.lotes.map((l) => (l.id === destinoId ? sobra : l)), restaurado] });
  };

  const mudarLote = (id, fn) =>
    salvar({ ...d, lotes: d.lotes.map((l) => (l.id === id ? fn(l) : l)) });

  const agenda = useMemo(() => {
    if (!d) return [];
    return d.lotes
      .map((l) => {
        const e = proximaEtapa(l);
        if (!e) return null;
        const p = previsoes(l, d.cfg);
        if (!p[e.k]) return null;
        return { lote: l, etapa: e, data: p[e.k], dias: emDias(p[e.k]) };
      })
      .filter(Boolean)
      .sort((a, b) => a.data.localeCompare(b.data));
  }, [d]);

  if (!d) return <div className="carregando">Abrindo o caderno…</div>;

  const faz = (id) => d.fazendas.find((f) => f.id === id) || { nome: "?", sigla: "?" };
  const r0 = rota[0] || "";

  let tela;
  if (r0 === "lote") {
    const lote = d.lotes.find((l) => l.id === rota[1]);
    tela = lote ? (
      <Detalhe
        key={lote.id}
        lote={lote}
        d={d}
        faz={faz}
        mudar={(fn) => mudarLote(lote.id, fn)}
        apagar={() => { salvar({ ...d, lotes: d.lotes.filter((x) => x.id !== lote.id) }); ir("#/"); }}
        juntar={juntar}
        desfazer={desfazer}
        trocarNumero={trocarNumero}
        abrirCurral={() => setCurralLotes([lote.id])}
      />
    ) : (
      <Pagina titulo="Lote não encontrado" voltar={{ h: "#/", nome: "Início" }}>
        <p className="vazio">Esse lote foi apagado ou juntado em outro.</p>
      </Pagina>
    );
  } else if (r0 === "novo") {
    const herdar = rota[1] === "vazias" ? d.lotes.find((l) => l.id === rota[2]) : null;
    const projecao = rota[1] === "projecao" ? (d.projecoes || []).find((p) => p.id === rota[2]) : null;
    tela = (
      <NovoLote
        key={rota.join("/")}
        d={d}
        herdar={herdar}
        projecao={projecao}
        criar={(l) => {
          /* a projeção que virou lote sai da lista */
          const projecoes = projecao ? (d.projecoes || []).filter((p) => p.id !== projecao.id) : d.projecoes;
          salvar({ ...d, projecoes, lotes: [...d.lotes, l] });
          ir("#/lote/" + l.id);
        }}
      />
    );
  } else if (r0 === "animais") tela = <Animais d={d} faz={faz} mudarLote={mudarLote} trocarNumero={trocarNumero} />;
  else if (r0 === "estoque") tela = <Estoque d={d} salvar={salvar} eu={eu} />;
  else if (r0 === "manejo") tela = <Manejo d={d} faz={faz} mudarLote={mudarLote} abrirCurral={setCurralLotes} />;
  else if (r0 === "resumo") tela = <Resumo d={d} faz={faz} />;
  else if (r0 === "indices") tela = <Indices d={d} faz={faz} />;
  else if (r0 === "ciclos") tela = <Ciclos key={rota[1] || ""} d={d} faz={faz} loteId={rota[1]} />;
  else if (r0 === "situacao") tela = <Situacao d={d} faz={faz} />;
  else if (r0 === "relatorio-toque") tela = <PaginaRelatorioToque key={rota[1] || ""} d={d} eu={eu} dataRota={rota[1]} />;
  else if (r0 === "prenhas") tela = <Prenhas d={d} faz={faz} salvar={salvar} juntarVarios={juntarVarios} />;
  else if (r0 === "apartar") tela = <Apartar key={rota.join("/")} d={d} faz={faz} apartar={apartar} inicial={rota[1] ? rota[1].split(",") : []} />;
  else if (r0 === "exportar" || r0 === "importar") tela = <Exportar d={d} faz={faz} salvar={salvarDireto} salvarComEstoque={salvar} importar={r0 === "importar"} />;
  else if (r0 === "ajustes") tela = <Ajustes d={d} salvar={salvar} eu={eu} sair={sair} />;
  else if (r0 === "mais") tela = <Mais sair={sair} eu={eu} />;
  else tela = <Inicio d={d} faz={faz} agenda={agenda} aba={aba} setAba={setAba} salvar={salvar} />;

  const ativo = (r) => (r === "mais"
    ? ["mais", "prenhas", "apartar", "indices", "ciclos", "estoque", "resumo", "exportar", "importar", "ajustes"].includes(r0)
    : r === r0 || (r === "" && ["lote", "novo"].includes(r0)) || (r === "exportar" && r0 === "importar") || (r === "prenhas" && r0 === "apartar") || (r === "manejo" && r0 === "relatorio-toque"));

  return (
    <div className="app">
      <header className="barra-topo">
        <div className="barra-dentro">
          <a href="#/" className="marca">
            <img src="/logo.png" alt="" className="marca-logo" width="40" height="40" />
            <span className="marca-texto">
              <b>FABRO</b>
              <small>Controle de Lotes</small>
            </span>
          </a>
          <nav className="nav-topo" aria-label="Principal">
            {NAV.map((n) => (
              <a key={n.h} href={n.h} className={"nav-item" + (ativo(n.r) ? " on" : "")}>{n.nome}</a>
            ))}
          </nav>
          <span className={"estado " + estado} title={estado === "offline" ? "Sem internet: as mudanças ficam guardadas neste aparelho e sobem quando a conexão voltar." : ""}>
            <Icone n={estado === "offline" ? "semNuvem" : "nuvem"} t={16} />
            <span>{estado === "salvando" ? "Salvando…" : estado === "offline" ? "Sem internet" : "Salvo"}</span>
          </span>
        </div>
      </header>

      {erro && (
        <div className="faixa-erro" role="alert">
          <Icone n="alerta" t={18} />
          <span>{erro}</span>
          <button type="button" className="fantasma mini" onClick={() => setErro("")}>Ok</button>
        </div>
      )}
      {estado === "offline" && !erro && (
        <div className="faixa-aviso">
          <Icone n="semNuvem" t={18} />
          <span>Sem internet. Pode continuar: o que você mudar fica guardado neste aparelho e sobe sozinho quando o sinal voltar.</span>
        </div>
      )}

      {resgate && (
        <div className="faixa-erro" role="alert">
          <Icone n="alerta" t={18} />
          <span>
            O sistema está vazio, mas este aparelho guardou uma cópia com {resgate.dados.lotes.length} lotes.
            Isso acontece quando o servidor perde os dados. Quer trazer essa cópia de volta?
          </span>
          <button type="button" className="mini" onClick={() => {
            salvarDireto(migrar(resgate.dados));
            local.apagar(RESGATE);
            setResgate(null);
          }}>Recuperar</button>
          <button type="button" className="fantasma mini" onClick={() => {
            if (window.confirm("Descartar a cópia deste aparelho? Ela não vai poder ser recuperada depois.")) { local.apagar(RESGATE); setResgate(null); }
          }}>Descartar</button>
        </div>
      )}
      {semVolume && (
        <div className="faixa-aviso">
          <Icone n="alerta" t={18} />
          <span>
            Atenção, administrador: o servidor está gravando fora de um volume da Railway. No próximo deploy os dados somem.
            Ligue um volume em /data e crie a variável DATA_DIR=/data. Enquanto isso, baixe um backup em Exportar.
          </span>
        </div>
      )}

      <main className="conteudo">{tela}</main>

      {curralLotes && (
        <Curral
          key={curralLotes.join(",")}
          loteIds={curralLotes}
          d={d}
          mudarLotes={mudarLotes}
          trocarNumero={trocarNumero}
          fechar={() => setCurralLotes(null)}
        />
      )}

      <nav className="nav-baixo" aria-label="Principal">
        {NAV_CEL.map((n) => (
          <a key={n.h} href={n.h} className={"nav-baixo-item" + (ativo(n.r) ? " on" : "")}>
            <Icone n={n.ic} t={22} />
            <span>{n.nome}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}

/* ----------------------------------------------------------------- início */

function Inicio({ d, faz, agenda, aba, setAba, salvar }) {
  const [tudo, setTudo] = useState(false);
  const { rodada } = useMemo(() => montarCiclos(d.lotes), [d.lotes]);
  const vizinhos = (l) =>
    d.lotes
      .filter((x) => x.id !== l.id && x.fazendaId === l.fazendaId && x.pasto && x.pasto === l.pasto)
      .map((x) => x.codigo);
  const visiveis = aba === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === aba);
  const chave = (l) => previsoes(l, d.cfg).d0 || l.criadoEm || "";
  const ordenados = [...visiveis].sort((a, b) => (chave(a) < chave(b) ? 1 : -1));
  const deIATF = ordenados.filter((l) => !ehPrenhas(l));
  const dePrenhas = ordenados.filter(ehPrenhas);
  const naFila = deIATF.filter((l) => !l.datas.d0.feito);
  const andando = deIATF.filter((l) => l.datas.d0.feito && proximaEtapa(l));
  const concluidos = deIATF.filter((l) => l.datas.d0.feito && !proximaEtapa(l));

  const hoje = hojeISO();
  const [y, m, dd] = hoje.split("-").map(Number);
  const diaHoje = DIAS_LONGO[new Date(y, m - 1, dd).getDay()];

  const atrasadas = agenda.filter((a) => a.dias < 0).length;
  const paraHoje = agenda.filter((a) => a.dias === 0).length;
  const semana = agenda.filter((a) => a.dias > 0 && a.dias <= 7).length;
  const emCurso = d.lotes.filter((l) => l.datas.d0.feito && proximaEtapa(l));
  const animaisEmCurso = emCurso.reduce((s, l) => s + cab(l), 0);
  const geral = lotesIATF(d.lotes).reduce((a, l) => {
    const r = resultado(l);
    return { pr: a.pr + r.prenhas, av: a.av + r.avaliadas };
  }, { pr: 0, av: 0 });
  const txGeral = taxa(geral.pr, geral.av);

  const cartao = (l) => {
    if (ehPrenhas(l)) return <CartaoPrenhas key={l.id} l={l} d={d} faz={faz} />;
    const p = previsoes(l, d.cfg);
    const prox = proximaEtapa(l);
    const fila = !l.datas.d0.feito;
    const r = resultado(l);
    const tx = taxa(r.prenhas, r.avaliadas);
    return (
      <a key={l.id} href={"#/lote/" + l.id} className={"lote" + (fila ? " fila" : "") + (!prox ? " concluido" : "")}
        style={{ "--cor": fila ? "var(--linha-forte)" : prox ? prox.cor : "var(--tinta-3)" }}>
        <div className="lote-topo">
          <span className="codigo">{l.codigo}</span>
          <span className={"etiqueta " + catDe(l)}>{catDe(l) === "novilha" ? "Novilhas" : "Vacas"}</span>
          {rodada[l.id] > 1 && <span className="etiqueta" style={{ "--cor": corRodada(rodada[l.id]) }}>IATF {rodada[l.id]}</span>}
          {!prox && tx !== null && <span className="etiqueta ok">{tx}% prenhez</span>}
          {!prox && <span className="etiqueta neutra">{l.apartadoEm ? "apartado" : "concluído"}</span>}
          <Icone n="seta" t={18} />
        </div>
        <p className="meta">
          {faz(l.fazendaId).nome} · <strong>{l.pasto || "sem local"}</strong>
        </p>
        <ContagemLote l={l} />
        {l.apartadoEm && <p className="meta">Apartado em {longo(l.apartadoEm)}{(l.apartadoPara || []).length ? ` para ${l.apartadoPara.join(" e ")}` : ""}</p>}
        {!prox && !l.apartadoEm && r.avaliadas > 0 && <p className="meta alerta-texto">Toque feito, falta apartar prenhas e vazias</p>}
        {vizinhos(l).length > 0 && <p className="meta alerta-texto">No mesmo local que {vizinhos(l).join(", ")}</p>}
        {semNumeros(l) && (
          <p className="meta alerta-texto">
            Faltam lançar os números de {l.cabecas} {l.cabecas === 1 ? "animal" : "animais"}
          </p>
        )}
        {!fila && l.obs && <p className="meta">{l.obs}</p>}
        {fila ? (
          <p className="meta">
            {l.obs ? l.obs + ". " : ""}
            {p.d0
              ? `Protocolo marcado para ${longo(p.d0)}, ${quando(emDias(p.d0))}.`
              : `Formado ${l.criadoEm ? "em " + longo(l.criadoEm) : "há pouco"}, ainda sem data de protocolo.`}
          </p>
        ) : (
          <ol className="trilha">
            {ETAPAS.map((e, i) => {
              const feito = l.datas[e.k].feito;
              const atual = prox && prox.k === e.k;
              return (
                <li key={e.k} className={"t-passo" + (feito ? " feito" : "") + (atual ? " atual" : "")} style={{ "--cor": e.cor }}>
                  <span className="bolinha">{feito ? <Icone n="check" t={12} /> : i + 1}</span>
                  <span className="t-nome">{e.nome} <em>{diaD(l, d.cfg, e.k)}</em></span>
                  <span className="t-data">{curto(feito || p[e.k])}</span>
                </li>
              );
            })}
          </ol>
        )}
      </a>
    );
  };

  const lista = tudo ? agenda : agenda.slice(0, 12);

  return (
    <div className="pagina">
      <div className="pagina-topo">
        <div>
          <p className="sobretitulo">Hoje é {diaHoje}, {longo(hoje)}</p>
          <h1>Controle de lotes</h1>
        </div>
        <div className="acoes">
          <button type="button" onClick={() => ir("#/novo")}><Icone n="mais" t={18} />Novo lote</button>
        </div>
      </div>

      <div className="numeros">
        <div className={"numero" + (atrasadas ? " ruim" : "")}>
          <span className="numero-rot">Para hoje</span>
          <span className="numero-val">{paraHoje}</span>
          <span className="numero-sub">{atrasadas ? `${atrasadas} atrasada${atrasadas > 1 ? "s" : ""}` : "nada atrasado"}</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Próximos 7 dias</span>
          <span className="numero-val">{semana}</span>
          <span className="numero-sub">{semana === 1 ? "manejo marcado" : "manejos marcados"}</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Em protocolo</span>
          <span className="numero-val">{animaisEmCurso}</span>
          <span className="numero-sub">animais em {emCurso.length} {emCurso.length === 1 ? "lote" : "lotes"}</span>
        </div>
        <div className="numero destaque">
          <span className="numero-rot">Prenhez geral</span>
          <span className="numero-val">{txGeral === null ? "—" : txGeral + "%"}</span>
          <span className="numero-sub">{geral.av ? `${geral.pr} de ${geral.av} avaliadas` : "sem toque lançado"}</span>
        </div>
      </div>

      {(() => {
        const ultimo = diasDeToque(d)[0];
        if (!ultimo || emDias(ultimo) < -7) return null;
        const r = montarRelatorioToque(d, ultimo);
        return (
          <a className="aviso-relatorio" href={"#/relatorio-toque/" + ultimo}>
            <span className="aviso-relatorio-n">{pctTxt(r.totais.taxa)}</span>
            <span className="aviso-relatorio-txt">
              <b>Relatório do toque de {emDias(ultimo) === 0 ? "hoje" : emDias(ultimo) === -1 ? "ontem" : `${diaSemana(ultimo)} ${curto(ultimo)}`}</b>
              <span>{r.lotes.map((l) => l.codigo).join(", ")} · {r.totais.prenhas} prenhas em {r.totais.tocadas} tocadas · gerar link para mandar</span>
            </span>
            <Icone n="seta" t={20} />
          </a>
        );
      })()}

      <section className="cartao agenda">
        <div className="cartao-topo">
          <h2>O que vence</h2>
          {agenda.length > 12 && (
            <button type="button" className="fantasma mini" onClick={() => setTudo(!tudo)}>
              {tudo ? "Mostrar menos" : `Ver todos (${agenda.length})`}
            </button>
          )}
        </div>
        {agenda.length === 0 && (
          <p className="vazio">
            Nada em aberto. Cadastre o lote que você protocolou e as datas de retirada, inseminação e toque
            aparecem aqui sozinhas.
          </p>
        )}
        {lista.map((a) => (
          <a key={a.lote.id} href={"#/lote/" + a.lote.id} className="ag-item" style={{ "--cor": a.etapa.cor }}>
            <span className="ag-dia">
              <b>{a.data.slice(8, 10)}</b>
              <small>{MES_C[Number(a.data.slice(5, 7)) - 1]}</small>
              <small>{diaSemana(a.data)}</small>
            </span>
            <span className="ag-txt">
              <span className="ag-acao">
                {a.etapa.verbo} <b>{a.lote.codigo}</b> <span className="dlabel">{diaD(a.lote, d.cfg, a.etapa.k)}</span>
              </span>
              <span className="ag-loc">
                {faz(a.lote.fazendaId).nome} · {a.lote.pasto || "sem local"} · {cab(a.lote)} animais
              </span>
            </span>
            <span className={"quando" + (a.dias < 0 ? " atraso" : a.dias === 0 ? " hoje" : "")}>{quando(a.dias)}</span>
          </a>
        ))}
      </section>

      <Projecoes d={d} faz={faz} salvar={salvar} />

      <div className="secao-topo">
        <h2>Lotes</h2>
        <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={aba} mudar={setAba} />
      </div>

      {ordenados.length === 0 && <p className="vazio">Nenhum lote aqui ainda.</p>}

      {andando.length > 0 && (
        <>
          <h3 className="grupo-titulo">Em andamento <span>{andando.length}</span></h3>
          <div className="lotes-grade">{andando.map(cartao)}</div>
        </>
      )}
      {naFila.length > 0 && (
        <>
          <h3 className="grupo-titulo">Formados, esperando protocolo <span>{naFila.length}</span></h3>
          <div className="lotes-grade">{naFila.map(cartao)}</div>
        </>
      )}
      {concluidos.length > 0 && (
        <>
          <h3 className="grupo-titulo">
            Ciclo concluído <span>{concluidos.length}</span>
            {concluidos.some((l) => !l.apartadoEm && resultado(l).avaliadas > 0) && (
              <a className="link grupo-acao" href={"#/apartar/" + concluidos.filter((l) => !l.apartadoEm && resultado(l).avaliadas > 0).map((l) => l.id).join(",")}>
                Apartar prenhas e vazias
              </a>
            )}
          </h3>
          <div className="lotes-grade">{concluidos.map(cartao)}</div>
        </>
      )}
      {dePrenhas.length > 0 && (
        <>
          <h3 className="grupo-titulo">Lotes de prenhas <span>{dePrenhas.length}</span></h3>
          <div className="lotes-grade">{dePrenhas.map(cartao)}</div>
        </>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- detalhe  */

/* em que IATF do ciclo o lote está; deixa ligar à mão quando as vazias não passaram pelo apartar */
function LinhaCiclo({ lote, d, mudar }) {
  const [ligando, setLigando] = useState(false);
  const { ciclos, rodada } = useMemo(() => montarCiclos(d.lotes), [d.lotes]);
  const n = rodada[lote.id] || 1;
  const c = ciclos.find((x) => x.lotes.some((l) => l.id === lote.id));
  const pais = (lote.de || []).map((id) => d.lotes.find((l) => l.id === id)).filter(Boolean);
  /* não pode ligar a um lote que veio deste (daria volta) */
  const descende = (l, visto = new Set()) => {
    if (visto.has(l.id)) return false;
    visto.add(l.id);
    return (l.de || []).some((id) => id === lote.id || (() => { const p = d.lotes.find((x) => x.id === id); return p ? descende(p, visto) : false; })());
  };
  const opcoes = lotesIATF(d.lotes)
    .filter((l) => l.id !== lote.id && l.datas.dg.feito && !descende(l))
    .sort((a, b) => (a.fazendaId === lote.fazendaId ? 0 : 1) - (b.fazendaId === lote.fazendaId ? 0 : 1) || (b.datas.dg.feito || "").localeCompare(a.datas.dg.feito || ""));
  return (
    <div className="ci-linha">
      <span className="ci-chip" style={{ "--cor": corRodada(n) }}>IATF {n}</span>
      <span>
        {pais.length ? <>vazias do {pais.map((p, i) => <span key={p.id}>{i > 0 && " e "}<a className="link" href={"#/lote/" + p.id}>{p.codigo}</a></span>)}</> : "começo do ciclo"}
        {c && c.lotes.length > 1 && <> · <a className="link" href={"#/ciclos/" + lote.id}>ver o ciclo{c.taxaFinal !== null ? ` (${c.taxaFinal}% ${c.status === "concluido" ? "final" : "até agora"})` : ""}</a></>}
      </span>
      {!ligando && <button type="button" className="fantasma mini" onClick={() => setLigando(true)}>{pais.length ? "Mudar" : "Veio de outro lote?"}</button>}
      {ligando && (
        <span className="ci-ligar">
          <select aria-label="Estas vacas são as vazias de qual lote" defaultValue={pais[0] ? pais[0].id : ""}
            onChange={(e) => { const v = e.target.value; mudar((l) => ({ ...l, de: v ? [v] : [] })); setLigando(false); }}>
            <option value="">Não veio de outro lote (IATF 1)</option>
            {opcoes.map((l) => <option key={l.id} value={l.id}>Vazias do {l.codigo} (toque {curto(l.datas.dg.feito)})</option>)}
          </select>
          <button type="button" className="fantasma mini" onClick={() => setLigando(false)}>Fechar</button>
        </span>
      )}
    </div>
  );
}

function Detalhe({ lote, d, faz, mudar, apagar, juntar, desfazer, trocarNumero, abrirCurral }) {
  const [editNome, setEditNome] = useState(false);
  const prenhasLote = ehPrenhas(lote);
  const est = estoqueDe(d);
  const nomeProd = (pid) => { const p = est.produtos.find((x) => x.id === pid); return p ? p : { nome: "produto apagado", unidade: "un" }; };
  /* o que saiu do estoque em cada etapa deste lote, ou o que vai sair */
  const estoqueDaEtapa = (k) => {
    if (!ETAPAS_USO.includes(k)) return null;
    if (lote.datas[k].feito) {
      const ms = est.movs.filter((m) => m.auto && m.tipo === "saida" && !m.estornadoEm && m.loteId === lote.id && m.etapa === k);
      if (!ms.length) return null;
      return "Saiu do estoque: " + ms.map((m) => `${fmtQtd(m.qtd)} ${UNIDADES[nomeProd(m.produtoId).unidade]} de ${nomeProd(m.produtoId).nome.toLowerCase()}`).join(", ");
    }
    const uso = usoDaEtapa(est, k, catDe(lote));
    if (!uso.length || !cab(lote)) return null;
    return "Ao marcar, desconta: " + uso.map((u) => `${fmtQtd(u.qtd * cab(lote))} ${UNIDADES[nomeProd(u.produtoId).unidade]} de ${nomeProd(u.produtoId).nome.toLowerCase()}`).join(", ");
  };
  const p = previsoes(lote, d.cfg);
  const [pasto, setPasto] = useState("");
  const [dataMov, setDataMov] = useState(hojeISO());
  const [add, setAdd] = useState("");
  const [grupoAdd, setGrupoAdd] = useState("protocolo");
  const [sel, setSel] = useState(null);
  const [alvo, setAlvo] = useState("");
  const [touro, setTouro] = useState(lote.touro || "");
  const [tPr, setTPr] = useState("");
  const [tVz, setTVz] = useState("");
  const [nome, setNome] = useState(lote.codigo);
  const [obs, setObs] = useState(lote.obs || "");
  const [cabecas, setCabecas] = useState(lote.cabecas ? String(lote.cabecas) : "");

  useEffect(() => { setNome(lote.codigo); }, [lote.codigo]);
  useEffect(() => { setObs(lote.obs || ""); }, [lote.obs]);
  useEffect(() => { setCabecas(lote.cabecas ? String(lote.cabecas) : ""); }, [lote.cabecas]);

  const movs = lote.movs || [];

  const marcar = (k, data) =>
    mudar((l) => ({ ...l, datas: { ...l.datas, [k]: { ...l.datas[k], feito: data } } }));

  const resultadoAnimal = (n, s) =>
    mudar((l) => ({ ...l, animais: l.animais.map((a) => (a.n === n ? { ...a, s: a.s === s ? "" : s } : a)) }));

  const inseminarLote = () => {
    const data = lote.datas.iatf.feito || previsoes(lote, d.cfg).iatf;
    mudar((l) => ({
      ...l,
      touro: touro.trim(),
      /* só quem é do protocolo recebe inseminação; prenhas e refugo do lote ficam como estão */
      animais: l.animais.map((a) => (grupoDe(a) === "protocolo" ? { ...a, dataIA: a.dataIA || data, touro: a.touro || touro.trim() } : a)),
      datas: { ...l.datas, iatf: { ...l.datas.iatf, feito: l.datas.iatf.feito || data } },
    }));
  };

  const lancarToque = () => {
    const pr = parseInt(tPr, 10) || 0, vz = parseInt(tVz, 10) || 0;
    if (pr + vz === 0) return;
    mudar((l) => ({
      ...l,
      dgTotal: { prenhas: pr, vazias: vz },
      datas: { ...l.datas, dg: { ...l.datas.dg, feito: l.datas.dg.feito || hojeISO() } },
    }));
    setTPr(""); setTVz("");
  };

  const mover = () => {
    if (!pasto.trim()) return;
    mudar((l) => ({
      ...l,
      pasto: pasto.trim(),
      movs: [...(l.movs || []), { data: dataMov, pasto: pasto.trim() }],
    }));
    setPasto("");
  };

  const campoSemNumero = { protocolo: "cabecas", prenha: "cabecasPrenhas", refugo: "cabecasRefugo" };
  const incluir = () => {
    const novos = add.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!novos.length) return;
    const campo = campoSemNumero[grupoAdd];
    mudar((l) => {
      const tem = new Set(l.animais.map((a) => a.n));
      const entram = novos.filter((n) => !tem.has(n));
      return {
        ...l,
        animais: [...l.animais, ...entram.map((n) => ({ n, s: "", entrou: hojeISO(), ...(grupoAdd !== "protocolo" ? { grupo: grupoAdd } : {}) }))],
        [campo]: Math.max(0, (Number(l[campo]) || 0) - entram.length),
      };
    });
    setAdd("");
  };
  const mudarGrupo = (n, g) =>
    mudar((l) => ({ ...l, animais: l.animais.map((a) => (a.n === n ? (g === "protocolo" ? (({ grupo, ...r }) => r)(a) : { ...a, grupo: g, s: a.s === "fora" ? "fora" : "" }) : a)) }));
  const mudarSemNumero = (g, v) => {
    const campo = campoSemNumero[g];
    const n = Math.max(0, Number(v) || 0);
    if (n !== (Number(lote[campo]) || 0)) mudar((l) => ({ ...l, [campo]: n }));
  };

  const res = resultado(lote);
  const vazias = res.vazias;
  const tx = taxa(res.prenhas, res.avaliadas);
  const prox = proximaEtapa(lote);

  return (
    <div className="pagina">
      <a className="voltar" href="#/"><Icone n="voltar" t={18} />Lotes</a>
      <div className="pagina-topo">
        <div>
          <div className="titulo-linha">
            {editNome ? (
              <form className="renomear" onSubmit={(e) => {
                e.preventDefault();
                if (nome.trim() && nome.trim() !== lote.codigo) mudar((l) => ({ ...l, codigo: nome.trim() }));
                setEditNome(false);
              }}>
                <input aria-label="Nome do lote" value={nome} onChange={(e) => setNome(e.target.value)} autoFocus />
                <button type="submit" className="mini">Salvar</button>
                <button type="button" className="fantasma mini" onClick={() => { setNome(lote.codigo); setEditNome(false); }}>Cancelar</button>
              </form>
            ) : (
              <>
                <h1>{lote.codigo}</h1>
                <button type="button" className="fantasma mini" onClick={() => setEditNome(true)} aria-label="Mudar o nome do lote">
                  <Icone n="lapis" t={15} />Mudar nome
                </button>
              </>
            )}
            {prenhasLote ? (
              <span className="etiqueta ok">Lote de prenhas</span>
            ) : (
              <>
                <span className={"etiqueta " + catDe(lote)}>{catDe(lote) === "novilha" ? "Novilhas" : "Vacas"}</span>
                {prox
                  ? <span className="etiqueta" style={{ "--cor": prox.cor }}>próximo: {prox.nome.toLowerCase()}</span>
                  : <span className="etiqueta neutra">{lote.apartadoEm ? "apartado" : "concluído"}</span>}
              </>
            )}
          </div>
          <p className="sub">
            {faz(lote.fazendaId).nome} · {lote.pasto || "sem local"}
            {lote.criadoEm && ` · criado em ${longo(lote.criadoEm)}`}
            {semNumeros(lote) && <span className="alerta-texto"> · faltam {lote.cabecas} números</span>}
          </p>
          <ContagemLote l={lote} grande />
          {!prenhasLote && <LinhaCiclo lote={lote} d={d} mudar={mudar} />}
          {lote.apartadoEm && (
            <p className="sub">Apartado em {longo(lote.apartadoEm)}{(lote.apartadoPara || []).length ? ` para ${lote.apartadoPara.join(" e ")}` : ""}.</p>
          )}
        </div>
        <div className="acoes">
          <button type="button" className="fantasma" onClick={() => baixarArquivo(gerarXlsx(montarPlanilhaLote(d, faz, lote)), nomeArquivoLote(lote))}>
            <Icone n="baixar" t={18} />Planilha do lote
          </button>
          {!prenhasLote && res.avaliadas > 0 && lote.datas.dg.feito && (
            <button type="button" className="fantasma" onClick={() => ir("#/relatorio-toque/" + lote.datas.dg.feito)}>
              <Icone n="grafico" t={18} />Relatório do toque
            </button>
          )}
          {!prenhasLote && res.avaliadas > 0 && (
            <button type="button" className="fantasma" onClick={() => ir("#/apartar/" + lote.id)}>
              <Icone n="separar" t={18} />Apartar prenhas e vazias
            </button>
          )}
          <button type="button" onClick={abrirCurral} disabled={lote.animais.length === 0}>
            <Icone n="curral" t={18} />Conferir no curral
          </button>
        </div>
      </div>

      {prenhasLote && <ResumoPrenhas lote={lote} d={d} />}

      {!prenhasLote && res.avaliadas > 0 && (
        <div className="numeros tres">
          <div className="numero destaque">
            <span className="numero-rot">Taxa de prenhez</span>
            <span className="numero-val">{tx}%</span>
            <span className="numero-sub">{res.modo === "total" ? "lançado no total" : "número por número"}</span>
          </div>
          <div className="numero bom">
            <span className="numero-rot">Prenhas</span>
            <span className="numero-val">{res.prenhas}</span>
            <span className="numero-sub">de {res.avaliadas} avaliadas</span>
          </div>
          <div className="numero ruim">
            <span className="numero-rot">Vazias</span>
            <span className="numero-val">{res.vazias}</span>
            <span className="numero-sub">de {res.avaliadas} avaliadas</span>
          </div>
        </div>
      )}

      <div className="colunas">
        <div className="coluna">
          {!prenhasLote && <>
          <section className="cartao">
            <h2>Etapas</h2>
            {!lote.datas.d0.feito && (
              <div className="campo">
                <label htmlFor="prev-d0">Quando vai protocolar</label>
                <input
                  id="prev-d0"
                  type="date"
                  value={lote.datas.d0.prev || ""}
                  onChange={(e) =>
                    mudar((l) => ({ ...l, datas: { ...l.datas, d0: { ...l.datas.d0, prev: e.target.value || null } } }))
                  }
                />
                <p className="aviso">
                  Marcou a data, o lote sai da fila de espera e entra na agenda com retirada, inseminação e toque já
                  calculados.
                </p>
              </div>
            )}
            <ol className="passos">
              {ETAPAS.map((e, i) => {
                const feito = lote.datas[e.k].feito;
                return (
                  <li key={e.k} className={"passo" + (feito ? " feito" : "")} style={{ "--cor": e.cor }}>
                    <span className="bolinha">{feito ? <Icone n="check" t={13} /> : i + 1}</span>
                    <div className="passo-corpo">
                      <span className="passo-nome">
                        {e.nome} <em>{diaD(lote, d.cfg, e.k)}</em>
                      </span>
                      <span className="passo-data">
                        {feito ? `feito em ${longo(feito)}` : `previsto ${longo(p[e.k])}`}
                      </span>
                      {estoqueDaEtapa(e.k) && (
                        <span className={"passo-estoque" + (feito ? " saiu" : "")}>
                          <Icone n="frasco" t={13} />{estoqueDaEtapa(e.k)}
                        </span>
                      )}
                    </div>
                    <div className="passo-acoes">
                      {feito ? (
                        <button type="button" className="fantasma mini" onClick={() => marcar(e.k, null)}>Desfazer</button>
                      ) : (
                        <>
                          <input
                            type="date"
                            aria-label={`Data em que fez: ${e.nome}`}
                            defaultValue={p[e.k] || ""}
                            onChange={(ev) => ev.target.value && marcar(e.k, ev.target.value)}
                          />
                          <button type="button" className="mini" onClick={() => marcar(e.k, hojeISO())}>Feito hoje</button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            <p className="aviso">
              {catDe(lote) === "novilha" ? "Novilhas" : "Vacas"}: retirada em {proto(d.cfg, catDe(lote)).retirada} dias,
              inseminação em {proto(d.cfg, catDe(lote)).iatf} e toque {d.cfg.dg} dias depois da inseminação. Quando você
              confirma uma etapa fora da data, as seguintes andam junto.
            </p>
          </section>

          <section className="cartao">
            <h2>Inseminação e toque</h2>
            <div className="linha-form">
              <div className="campo cresce">
                <label htmlFor="touro-lote">Touro usado no lote</label>
                <input id="touro-lote" value={touro} onChange={(e) => setTouro(e.target.value)} placeholder="ex.: Camarada FIV" />
              </div>
              <button type="button" onClick={inseminarLote} disabled={!touro.trim()}>Lote inteiro inseminado</button>
            </div>
            <p className="aviso">
              Isso lança a inseminação em todos os {cab(lote)} animais de uma vez, com esse touro. Quem já tiver
              touro próprio, lançado no curral, fica com o dele.
            </p>

            <div className="linha-form" style={{ marginTop: 16 }}>
              <div className="campo cresce">
                <label htmlFor="t-pr">Prenhas no toque</label>
                <input id="t-pr" inputMode="numeric" value={tPr} onChange={(e) => setTPr(e.target.value)} placeholder="0" />
              </div>
              <div className="campo cresce">
                <label htmlFor="t-vz">Vazias</label>
                <input id="t-vz" inputMode="numeric" value={tVz} onChange={(e) => setTVz(e.target.value)} placeholder="0" />
              </div>
              <button type="button" onClick={lancarToque}>Lançar total</button>
            </div>
            {res.avaliadas > 0 && (
              <p className="hist">
                {res.prenhas} prenhas e {res.vazias} vazias de {res.avaliadas} avaliadas, taxa de {tx}%
                {res.modo === "total" ? " (lançado no total)" : " (número por número)"}
              </p>
            )}
            {(() => {
              const ps = partos([lote], d.cfg);
              if (!ps.length) return null;
              const ini = ps[0].data, fim = ps[ps.length - 1].data;
              return (
                <p className="hist">
                  Parição prevista {ini === fim ? `para ${longo(ini)}` : `entre ${longo(ini)} e ${longo(fim)}`}, {ps.length} vacas.
                </p>
              );
            })()}
            <p className="aviso">Se você conferir número por número no curral, o sistema usa esses e ignora o total.</p>
          </section>
          </>}

          <section className="cartao">
            <h2>Animais <span className="contador">{totalLote(lote)} no lote</span></h2>
            {(semNumeros(lote) || lote.animais.length === 0) && (
              <div className="campo">
                <label htmlFor="cabecas">Cabeças da IATF sem número lançado</label>
                <input id="cabecas" inputMode="numeric" value={cabecas} placeholder="ex.: 50"
                  onChange={(e) => setCabecas(e.target.value)}
                  onBlur={() => {
                    const n = Number(cabecas) || 0;
                    if (n !== (Number(lote.cabecas) || 0)) mudar((l) => ({ ...l, cabecas: n }));
                  }} />
                <p className="aviso">
                  Este lote está só na cabeçada. Inclua os números abaixo quando puder, e aí valem a conferência no
                  curral, a ficha de cada vaca e a lista de repetidoras.
                </p>
              </div>
            )}
            {ETAPAS.filter((e) => (lote.conf || {})[e.k]).map((e) => {
              const c = lote.conf[e.k];
              return (
                <p key={e.k} className="hist">
                  {e.nome}, conferido em {longo(c.data)}: {c.presentes.length} de {c.total}
                  {c.ausentes.length > 0 && `, faltaram ${c.ausentes.join(", ")}`}
                </p>
              );
            })}
            {!prenhasLote && (
              <div className="campo" style={{ marginBottom: 8 }}>
                <label>Incluir em</label>
                <Abas itens={GRUPOS.map((g) => ({ id: g.k, nome: g.curto }))} valor={grupoAdd} mudar={setGrupoAdd} />
              </div>
            )}
            <div className="linha-form">
              <div className="campo cresce">
                <label htmlFor="incluir">Números {prenhasLote ? "" : `(${grupoInfo(grupoAdd).nome.toLowerCase()})`}</label>
                <input id="incluir" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="112 118 240"
                  onKeyDown={(e) => e.key === "Enter" && incluir()} />
              </div>
              <button type="button" onClick={incluir}>Incluir</button>
            </div>
            {(prenhasLote ? GRUPOS.slice(0, 1) : GRUPOS).map((g) => {
              const lista = lote.animais.filter((a) => grupoDe(a) === g.k);
              const sn = semNumeroDo(lote, g.k);
              if (g.k !== "protocolo" && !lista.length && !sn) return null;
              return (
                <div className={"grupo-animais g-" + g.k} key={g.k}>
                  <div className="grupo-animais-topo">
                    <b>{prenhasLote ? "Prenhas" : g.nome}</b>
                    <span className="contador">{qtdGrupo(lote, g.k)}</span>
                    {g.k !== "protocolo" && <span className="grupo-animais-dica">{g.acao}</span>}
                    {g.k !== "protocolo" && (
                      <label className="grupo-sem-numero">
                        sem número
                        <input inputMode="numeric" defaultValue={sn || ""} aria-label={`${g.nome} sem número`} placeholder="0"
                          onBlur={(e) => mudarSemNumero(g.k, e.target.value)} />
                      </label>
                    )}
                  </div>
                  <div className="animais">
                    {lista.map((a) => (
                      <button type="button" key={a.n} className={"animal " + (g.k === "protocolo" ? a.s : "grupo-" + g.k + (a.s === "fora" ? " fora" : "")) + (sel === a.n ? " sel" : "")}
                        onClick={() => setSel(sel === a.n ? null : a.n)}>
                        {a.n}
                      </button>
                    ))}
                    {!lista.length && <span className="vazio">Nenhum número lançado.</span>}
                  </div>
                </div>
              );
            })}
            {lote.animais.length > 0 && (
              <p className="legenda">
                <span className="ponto prenha" /> prenha <span className="ponto vazia" /> vazia <span className="ponto fora" /> fora do lote
                <span className="legenda-dica">· toque no número para ver a ficha e trocar de grupo</span>
              </p>
            )}

            {sel && (
              <div className="ficha">
                <div className="ficha-topo">
                  <div>
                    <h3>Vaca {sel}</h3>
                    <p className="sub">{ficha(sel, d).length} passagem(ns) registrada(s)</p>
                  </div>
                  <button type="button" className="fantasma mini" onClick={() => setSel(null)}>Fechar</button>
                </div>
                {ficha(sel, d).map((h, i) => (
                  <p key={i} className="hist ficha-linha"><LinhaFicha h={h} cfg={d.cfg} /></p>
                ))}
                <ObsAnimal key={"o" + sel} lote={lote} numero={sel} mudar={mudar} />
                {!prenhasLote && (
                  <div className="campo" style={{ margin: "10px 0" }}>
                    <label>Grupo no lote</label>
                    <Abas itens={GRUPOS.map((g) => ({ id: g.k, nome: g.curto }))}
                      valor={grupoDe(lote.animais.find((a) => a.n === sel))} mudar={(g) => mudarGrupo(sel, g)} />
                  </div>
                )}
                <div className="botoes">
                  {grupoDe(lote.animais.find((a) => a.n === sel)) === "protocolo" && <>
                    <button type="button" className="mini bom" onClick={() => resultadoAnimal(sel, "prenha")}>Prenha</button>
                    <button type="button" className="mini ruim" onClick={() => resultadoAnimal(sel, "vazia")}>Vazia</button>
                  </>}
                  <button type="button" className="fantasma mini" onClick={() => resultadoAnimal(sel, "fora")}>Fora do lote</button>
                  <button type="button" className="fantasma mini perigo"
                    onClick={() => { mudar((l) => ({ ...l, animais: l.animais.filter((a) => a.n !== sel) })); setSel(null); }}>
                    Excluir do lote
                  </button>
                </div>
                <TrocaNumero key={sel} d={d} loteId={lote.id} numero={sel} trocar={trocarNumero} depois={(n) => setSel(n)} />
              </div>
            )}

            {!prenhasLote && vazias > 0 && res.modo === "individual" && (
              <div className="botoes" style={{ marginTop: 14 }}>
                <button type="button" onClick={() => ir("#/apartar/" + lote.id)}>
                  <Icone n="separar" t={16} />Apartar prenhas e vazias
                </button>
                <button type="button" className="fantasma" onClick={() => ir("#/novo/vazias/" + lote.id)}>
                  Só montar lote com as {vazias} vazias
                </button>
              </div>
            )}
          </section>
        </div>

        <div className="coluna">
          <section className="cartao">
            <h2>Onde está</h2>
            <div className="linha-form">
              <div className="campo cresce">
                <label htmlFor="mudar-para">Mudar para</label>
                <input id="mudar-para" value={pasto} onChange={(e) => setPasto(e.target.value)} placeholder="ex.: pasto 8, piquete 10" />
              </div>
              <div className="campo">
                <label htmlFor="data-mov">Quando</label>
                <input id="data-mov" type="date" value={dataMov} onChange={(e) => setDataMov(e.target.value)} />
              </div>
              <button type="button" onClick={mover}>Registrar</button>
            </div>
            {(movs.length > 0 || lote.criadoEm || (lote.juncoes || []).length > 0) && (
              <ul className="linha-tempo">
                {lote.criadoEm && <li><b>{longo(lote.criadoEm)}</b> lote criado</li>}
                {(lote.juncoes || []).map((j, i) => (
                  <li key={"j" + i}><b>{longo(j.data)}</b> juntou o {j.codigo}, {j.qtd} animais</li>
                ))}
                {movs.map((m, i) => (
                  <li key={i}><b>{longo(m.data)}</b> {m.pasto}</li>
                ))}
              </ul>
            )}
            {ETAPAS.filter((e) => (lote.manejos || {})[e.k]).map((e) => {
              const m = lote.manejos[e.k];
              const t = minutos(m.inicio, m.fim);
              return (
                <p key={e.k} className="hist">
                  {e.nome}: {longo(m.data)}
                  {m.inicio && m.fim ? `, ${m.inicio} às ${m.fim} (${duracao(t)})` : ""}
                  {m.qtd ? `, ${m.qtd} animais` : ""}
                  {m.de || m.para ? `, ${m.de || "sem origem"} para ${m.para || "o mesmo lugar"}` : ""}
                </p>
              );
            })}
          </section>

          <section className="cartao">
            <h2>Categoria e escore</h2>
            <div className="campo">
              <label>Categoria</label>
              <Abas itens={CATEGORIAS.map((c) => ({ id: c.k, nome: c.nome }))} valor={catDe(lote)}
                mudar={(k) => mudar((l) => ({ ...l, categoria: k }))} />
              <p className="aviso">Trocar a categoria recalcula as datas que ainda não foram confirmadas.</p>
              {(() => {
                const novilha = catDe(lote) === "novilha";
                const temN = lote.codigo.toUpperCase().startsWith("N");
                if (novilha === temN) return null;
                const novo = novilha ? "N" + lote.codigo : lote.codigo.slice(1);
                return (
                  <button type="button" className="fantasma mini" style={{ marginTop: 8 }} onClick={() => mudar((l) => ({ ...l, codigo: novo }))}>
                    Renomear para {novo}
                  </button>
                );
              })()}
            </div>
            <div className="campo" style={{ marginBottom: 0 }}>
              <label>Escore de condição corporal do lote</label>
              <div className="escores">
                {ESCORES.map((v) => (
                  <button type="button" key={v} className={"escore" + (lote.ecc === v ? " on" : "")}
                    onClick={() => mudar((l) => ({ ...l, ecc: l.ecc === v ? null : v }))}>{v}</button>
                ))}
              </div>
            </div>
          </section>

          <section className="cartao">
            <h2>Nome e observação</h2>
            <div className="campo">
              <label htmlFor="nome-lote">Nome do lote</label>
              <input id="nome-lote" value={nome} placeholder="ex.: PM1"
                onChange={(e) => setNome(e.target.value)}
                onBlur={() => { if (nome.trim() && nome !== lote.codigo) mudar((l) => ({ ...l, codigo: nome.trim() })); else setNome(lote.codigo); }} />
            </div>
            <div className="campo" style={{ marginBottom: 0 }}>
              <label htmlFor="obs-lote">Observação</label>
              <textarea id="obs-lote" rows={3} value={obs} onChange={(e) => setObs(e.target.value)}
                onBlur={() => { if (obs !== (lote.obs || "")) mudar((l) => ({ ...l, obs })); }} />
            </div>
          </section>

          <section className="cartao">
            <h2>Juntar outro lote neste</h2>
            {(lote.juncoes || []).length > 0 && (
              <div style={{ marginBottom: 14 }}>
                {(lote.juncoes || []).map((j, i) => (
                  <div className="linha-lista" key={i}>
                    <span className="linha-nome">{j.codigo}</span>
                    <span className="linha-info">juntado em {longo(j.data)}, {j.qtd} animais</span>
                    <button type="button" className="fantasma mini perigo" onClick={() => desfazer(lote.id, i)}>Desfazer</button>
                  </div>
                ))}
                <p className="aviso">
                  Desfazer separa de volta os animais que vieram, com a data de inseminação, o touro e o resultado de
                  cada um.
                </p>
              </div>
            )}
            {(() => {
              /* lote de prenhas junta com lote de prenhas; lote de IATF junta com lote de IATF da mesma fazenda */
              const cands = d.lotes.filter((l) => l.id !== lote.id && ehPrenhas(l) === prenhasLote && (prenhasLote || l.fazendaId === lote.fazendaId));
              if (!cands.length) return <p className="vazio">{prenhasLote ? "Não há outro lote de prenhas para juntar." : "Não há outro lote nesta fazenda para juntar."}</p>;
              const esc = cands.find((l) => l.id === alvo);
              return (
                <>
                  <div className="linha-form">
                    <div className="campo cresce">
                      <label htmlFor="absorver">Lote que vai ser absorvido</label>
                      <select id="absorver" value={alvo} onChange={(e) => setAlvo(e.target.value)}>
                        <option value="">escolha</option>
                        {cands.map((l) => (
                          <option key={l.id} value={l.id}>{l.codigo} ({cab(l)} animais)</option>
                        ))}
                      </select>
                    </div>
                    <button type="button" disabled={!alvo} onClick={() => { juntar(lote.id, alvo); setAlvo(""); }}>Juntar</button>
                  </div>
                  {esc && (
                    <p className="hist">
                      O {esc.codigo} deixa de existir e seus {cab(esc)} animais passam para o {lote.codigo}, que fica com{" "}
                      {cab(lote) + cab(esc)}. Cada vaca mantém a data de inseminação, o touro e o resultado que já tinha, e
                      a ficha dela guarda de que lote veio. As datas e os manejos que valem daqui pra frente são os do{" "}
                      {lote.codigo}.
                    </p>
                  )}
                </>
              );
            })()}
          </section>

          <button type="button" className="fantasma perigo"
            onClick={() => { if (window.confirm(`Apagar o lote ${lote.codigo}? Isso não tem volta.`)) apagar(); }}>
            Apagar este lote
          </button>
        </div>
      </div>

    </div>
  );
}

/* observações de um animal, guardadas nele e vistas no curral e na ficha */
function ObsAnimal({ lote, numero, mudar }) {
  const a = lote.animais.find((x) => x.n === numero);
  const [txt, setTxt] = useState((a && a.obs) || "");
  const [ok, setOk] = useState(false);
  if (!a) return null;
  return (
    <div className="campo obs-animal">
      <label htmlFor={"obs-" + numero}>Observações da vaca {numero}</label>
      <textarea id={"obs-" + numero} rows={2} value={txt} placeholder="ex.: perdeu o implante, casco ruim, parto difícil"
        onChange={(e) => { setTxt(e.target.value); setOk(false); }}
        onBlur={() => {
          if (txt !== (a.obs || "")) {
            mudar((l) => ({ ...l, animais: l.animais.map((x) => (x.n === numero ? { ...x, obs: txt.trim() } : x)) }));
            setOk(true);
          }
        }} />
      {ok && <p className="ok-texto">Guardado.</p>}
    </div>
  );
}

/* resumo do lote de prenhas: parto previsto mês a mês e lista das vacas */
function ResumoPrenhas({ lote, d }) {
  const ps = lote.animais
    .map((a) => ({ a, ia: a.dataIA, parto: a.dataIA ? somaDias(a.dataIA, GEST(d.cfg)) : null }))
    .sort((x, y) => String(x.parto || "9999").localeCompare(String(y.parto || "9999")));
  const meses = {};
  ps.forEach((x) => { if (x.parto) { const k = x.parto.slice(0, 7); meses[k] = (meses[k] || 0) + 1; } });
  const origens = [...new Set(lote.animais.map((a) => a.origem).filter(Boolean))];
  const comData = ps.filter((x) => x.parto);
  return (
    <>
      <div className="numeros tres">
        <div className="numero destaque">
          <span className="numero-rot">Prenhas</span>
          <span className="numero-val">{cab(lote)}</span>
          <span className="numero-sub">{origens.length ? `vindas de ${origens.join(", ")}` : "no lote"}</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Primeiro parto</span>
          <span className="numero-val">{comData.length ? curto(comData[0].parto) : "—"}</span>
          <span className="numero-sub">{comData.length ? quando(emDias(comData[0].parto)) : "sem data de inseminação"}</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Último parto</span>
          <span className="numero-val">{comData.length ? curto(comData[comData.length - 1].parto) : "—"}</span>
          <span className="numero-sub">{comData.length ? quando(emDias(comData[comData.length - 1].parto)) : ""}</span>
        </div>
      </div>
      <section className="cartao">
        <h2>Previsão de parto</h2>
        {Object.keys(meses).length === 0 && <p className="vazio">As vacas deste lote ainda não têm data de inseminação.</p>}
        {Object.entries(meses).sort().map(([k, v]) => (
          <div className="mes" key={k}>
            <span className="mes-nome">{nomeMes(k + "-01")}</span>
            <span className="mes-n">{v} <small>vacas</small></span>
          </div>
        ))}
        {ps.length > 0 && (
          <details className="lista-dobra">
            <summary>Ver vaca por vaca</summary>
            <div className="tabela-rolar">
              <table className="tabela">
                <thead><tr><th>Vaca</th><th>Veio do</th><th>Inseminada</th><th>Touro</th><th>Parto previsto</th></tr></thead>
                <tbody>
                  {ps.map((x) => (
                    <tr key={x.a.n}>
                      <td><b>{x.a.n}</b></td><td>{x.a.origem || "—"}</td><td>{x.ia ? curto(x.ia) : "—"}</td>
                      <td>{x.a.touro || "—"}</td><td>{x.parto ? longo(x.parto) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
        <p className="aviso">Contado em {GEST(d.cfg)} dias a partir da inseminação de cada vaca.</p>
      </section>
    </>
  );
}

/* cartão do lote de prenhas na tela inicial e na aba Prenhas */
function CartaoPrenhas({ l, d, faz, marcado, marcar }) {
  const ps = l.animais.filter((a) => a.dataIA).map((a) => somaDias(a.dataIA, GEST(d.cfg))).sort();
  const origens = [...new Set(l.animais.map((a) => a.origem).filter(Boolean))];
  return (
    <div className={"lote prenhas-lote" + (marcado ? " marcado" : "")} style={{ "--cor": "var(--bom)" }}>
      <a href={"#/lote/" + l.id} className="lote-link">
        <div className="lote-topo">
          <span className="codigo">{l.codigo}</span>
          <span className="etiqueta ok">{cab(l)} prenhas</span>
          <Icone n="seta" t={18} />
        </div>
        <p className="meta">{faz(l.fazendaId).nome} · <strong>{l.pasto || "sem local"}</strong>{origens.length ? ` · de ${origens.join(", ")}` : ""}</p>
        <p className="meta">
          {ps.length ? `Partos ${ps[0] === ps[ps.length - 1] ? `em ${longo(ps[0])}` : `de ${longo(ps[0])} a ${longo(ps[ps.length - 1])}`}` : "Sem data de inseminação"}
        </p>
      </a>
      {marcar && (
        <label className="marcador marcar-lote">
          <input type="checkbox" checked={!!marcado} onChange={(e) => marcar(e.target.checked)} />
          Selecionar para juntar
        </label>
      )}
    </div>
  );
}

/* quantas da IATF, em destaque, e o total do lote com prenhas e refugo */
function ContagemLote({ l, grande }) {
  const p = cab(l), pr = qtdGrupo(l, "prenha"), rf = qtdGrupo(l, "refugo"), tot = totalLote(l);
  const cat = catDe(l) === "novilha" ? "novilhas" : "vacas";
  return (
    <div className={"contagem" + (grande ? " grande" : "")}>
      <span className="contagem-prot"><b>{p}</b> {ehPrenhas(l) ? "prenhas" : `${cat} na IATF`}</span>
      {(pr > 0 || rf > 0) && (
        <span className="contagem-total">
          <b>{tot}</b> no lote
          {pr > 0 && <span className="contagem-g prenha">{pr} prenhas</span>}
          {rf > 0 && <span className="contagem-g refugo">{rf} refugo</span>}
        </span>
      )}
    </div>
  );
}

/* troca o número (brinco) de uma vaca que já está no sistema */
function TrocaNumero({ d, loteId, numero, trocar, depois }) {
  const [novo, setNovo] = useState("");
  const [todos, setTodos] = useState(true);
  const [erro, setErro] = useState("");
  const outros = d.lotes.filter((l) => l.id !== loteId && l.animais.some((a) => a.n === numero));

  const enviar = (e) => {
    e.preventDefault();
    const r = trocar(loteId, numero, novo, todos);
    if (r) setErro(r);
    else depois && depois(novo.trim());
  };

  return (
    <form className="troca-numero" onSubmit={enviar}>
      <label htmlFor={"troca-" + numero}>Trocar o número {numero} por</label>
      <div className="linha-form">
        <div className="campo cresce">
          <input id={"troca-" + numero} value={novo} onChange={(e) => { setNovo(e.target.value); setErro(""); }} placeholder="número novo" autoCapitalize="characters" />
        </div>
        <button type="submit" className="mini" disabled={!novo.trim()}>Trocar número</button>
      </div>
      {outros.length > 0 && (
        <label className="marcador">
          <input type="checkbox" checked={todos} onChange={(e) => setTodos(e.target.checked)} />
          Trocar também em {outros.map((l) => l.codigo).join(", ")}
        </label>
      )}
      {erro && <p className="erro-texto">{erro}</p>}
    </form>
  );
}

/* ----------------------------------------------------------- modo curral  */

/* observações rápidas de cada etapa, um toque e fica gravado na vaca */
const NOTAS_RAPIDAS = {
  d0: ["magra", "machucada", "bezerro ao pé", "em cio", "reaproveitou implante"],
  retirada: ["perdeu o implante", "implante quebrado", "em cio", "machucada"],
  iatf: ["sem cio", "cio forte", "difícil de inseminar", "repasse"],
  dg: ["prenhez inicial", "reavaliar", "possível aborto", "cisto"],
  conf: ["magra", "machucada", "perto de parir", "bezerro ao pé"],
};
/* 0505 e 505 são a mesma vaca; maiúscula e minúscula também */
const normalizarN = (s) => String(s || "").trim().toUpperCase().replace(/^0+(?=.)/, "");

const preferencia = {
  ler: (k, padrao) => { try { const v = localStorage.getItem("curral:" + k); return v === null ? padrao : JSON.parse(v); } catch { return padrao; } },
  gravar: (k, v) => { try { localStorage.setItem("curral:" + k, JSON.stringify(v)); } catch { /* sem espaço */ } },
};

/* bip diferente para cada caso, para trabalhar olhando para a vaca */
function bip(tipo) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = bip.ctx || (bip.ctx = new Ctx());
    const tons = tipo === "ok" ? [[880, 0.08]] : tipo === "prenha" ? [[880, 0.07], [1175, 0.09]] : tipo === "vazia" ? [[440, 0.12]]
      : tipo === "estranha" ? [[330, 0.12], [262, 0.18]] : [[523, 0.2]];
    let t = ctx.currentTime;
    tons.forEach(([f, dur]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + dur);
      t += dur + 0.04;
    });
  } catch { /* aparelho sem som */ }
}
const vibrar = (padrao) => { try { if (navigator.vibrate) navigator.vibrate(padrao); } catch { /* sem vibração */ } };

/* Conferência no curral de um ou mais lotes ao mesmo tempo, pensada para o celular:
   teclado grande na tela, toque com um toque só (número + Prenha/Vazia), bip e vibração,
   tela sempre acesa. Cada passada fica guardada no aparelho para continuar depois, e tudo
   o que muda nos animais pode ser voltado. */
function Curral({ loteIds, d, mudarLotes, trocarNumero, fechar }) {
  const lotes = loteIds.map((id) => d.lotes.find((l) => l.id === id)).filter(Boolean);
  const principal = lotes[0];
  const varios = lotes.length > 1;
  const soPrenhas = lotes.every(ehPrenhas);
  const chave = "curral:" + loteIds.join(",");
  const etapasCurral = soPrenhas ? [{ k: "conf", nome: "Conferência", cor: "var(--bom)" }] : ETAPAS;

  const [sessao] = useState(() => {
    const s = local.ler(chave);
    return s && Date.now() - new Date(s.salvoEm).getTime() < 7 * 86400000 ? s : null;
  });
  const etapaInicial = soPrenhas ? "conf" : (principal && proximaEtapa(principal) ? proximaEtapa(principal).k : "dg");
  const [etapa, setEtapa] = useState(sessao ? sessao.etapa : etapaInicial);
  const [lidos, setLidos] = useState(sessao ? sessao.lidos : []);
  const [tirados, setTirados] = useState(sessao ? sessao.tirados : []);
  const [acoes, setAcoes] = useState(sessao ? sessao.acoes : []);
  const [touro, setTouro] = useState(sessao ? sessao.touro : (principal && principal.touro) || "");
  const [inseminador, setInseminador] = useState(sessao ? sessao.inseminador || "" : "");
  const [inicio, setInicio] = useState(sessao ? sessao.inicio || null : null);
  const [incluirEm, setIncluirEm] = useState(principal ? principal.id : "");
  const [retomada, setRetomada] = useState(sessao && sessao.lidos.length ? sessao.salvoEm : null);
  const [ultimo, setUltimo] = useState(null);
  const [txt, setTxt] = useState("");
  const [teclado, setTeclado] = useState(() => preferencia.ler("teclado",
    typeof window !== "undefined" && window.matchMedia && window.matchMedia("(pointer: coarse)").matches ? "grande" : "celular"));
  const [letras, setLetras] = useState(false);
  const [som, setSom] = useState(() => preferencia.ler("som", true));
  const [fichaN, setFichaN] = useState(null);
  const [aba, setAba] = useState("passaram");
  const [busca, setBusca] = useState("");
  const [acaoN, setAcaoN] = useState(null);
  const [trocarEtapa, setTrocarEtapa] = useState(false);
  /* painel de touro e inseminador: começa aberto se ainda não tem touro e só fecha quando a pessoa fecha */
  const [verConfig, setVerConfig] = useState(() => !(sessao ? sessao.touro : principal && principal.touro));
  const [resumo, setResumo] = useState(false);
  const [marcarFora, setMarcarFora] = useState(false);
  const [abrirRelatorio, setAbrirRelatorio] = useState(true);
  const [agora, setAgora] = useState(Date.now());
  const campo = useRef(null);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  /* tela sempre acesa enquanto o curral estiver aberto */
  useEffect(() => {
    let trava = null, vivo = true;
    const pedir = async () => {
      try { if (navigator.wakeLock && document.visibilityState === "visible") trava = await navigator.wakeLock.request("screen"); } catch { /* sem suporte */ }
      if (!vivo && trava) trava.release().catch(() => {});
    };
    pedir();
    const voltou = () => { if (document.visibilityState === "visible") pedir(); };
    document.addEventListener("visibilitychange", voltou);
    return () => { vivo = false; document.removeEventListener("visibilitychange", voltou); if (trava) trava.release().catch(() => {}); };
  }, []);

  /* relógio do manejo */
  useEffect(() => { const t = setInterval(() => setAgora(Date.now()), 10000); return () => clearInterval(t); }, []);

  /* guarda a conferência no aparelho a cada passada */
  useEffect(() => {
    local.gravar(chave, { etapa, lidos, tirados, acoes, touro, inseminador, inicio, salvoEm: new Date().toISOString() });
  }, [chave, etapa, lidos, tirados, acoes, touro, inseminador, inicio]);

  useEffect(() => { preferencia.gravar("teclado", teclado); }, [teclado]);
  useEffect(() => { preferencia.gravar("som", som); }, [som]);

  if (!principal) return null;

  const loteDe = (n) => lotes.find((l) => l.animais.some((a) => a.n === n)) || null;
  const animalDe = (n) => { const l = loteDe(n); return l ? l.animais.find((a) => a.n === n) : null; };
  /* números esperados de cada grupo; só o protocolo é trabalhado */
  const nomesDo = (g) => lotes.flatMap((l) => l.animais.filter((a) => a.s !== "fora" && (soPrenhas ? g === "protocolo" : grupoDe(a) === g)).map((a) => a.n));
  const nomes = nomesDo("protocolo");
  const nomesPrenha = soPrenhas ? [] : nomesDo("prenha");
  const nomesRefugo = soPrenhas ? [] : nomesDo("refugo");
  const temOutros = nomesPrenha.length + nomesRefugo.length > 0;
  const grupoAnimal = (n) => (soPrenhas ? "protocolo" : grupoDe(animalDe(n)));
  const passou = lidos.filter((x) => x.tipo === "ok" || x.tipo === "incluida");
  const okN = passou.map((x) => x.n);
  const passouProt = passou.filter((x) => nomes.includes(x.n));
  const estranhas = lidos.filter((x) => x.tipo === "estranha");
  const faltam = nomes.filter((n) => !okN.includes(n));
  const faltamPrenha = nomesPrenha.filter((n) => !okN.includes(n));
  const faltamRefugo = nomesRefugo.filter((n) => !okN.includes(n));
  const etapaAtual = etapasCurral.find((e) => e.k === etapa) || etapasCurral[0];
  const corEtapa = etapaAtual.cor;
  const nomeEtapa = soPrenhas ? "da conferência" : DA_ETAPA[etapa];

  /* placar do toque, só com quem é do protocolo */
  const sit = passouProt.map((x) => { const a = animalDe(x.n); return a ? a.s || "" : ""; });
  const pr = sit.filter((s) => s === "prenha").length;
  const vz = sit.filter((s) => s === "vazia").length;
  const semRes = sit.length - pr - vz;
  const txDg = taxa(pr, pr + vz);

  /* tempo e ritmo */
  const minutosPassados = inicio ? Math.max(0, (agora - new Date(inicio).getTime()) / 60000) : 0;
  const porHora = minutosPassados >= 2 && passou.length ? Math.round(passou.length / (minutosPassados / 60)) : null;
  const faltaMin = porHora && faltam.length ? Math.round((faltam.length / porHora) * 60) : null;
  const fmtMin = (m) => (m < 1 ? "agora" : m >= 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, "0")}` : `${Math.round(m)} min`);

  /* touros já usados no sistema, para trocar com um toque */
  const tourosUsados = [...new Set(d.lotes.flatMap((l) => [l.touro, ...l.animais.map((a) => a.touro)]).filter(Boolean))].slice(0, 8);
  const contaTouro = {};
  passou.forEach((x) => { const a = animalDe(x.n); if (a && a.touro && etapa === "iatf") contaTouro[a.touro] = (contaTouro[a.touro] || 0) + 1; });

  const mudarAnimal = (loteId, n, fn) =>
    mudarLotes((l) => (l.id === loteId ? { ...l, animais: l.animais.map((a) => (a.n === n ? fn(a) : a)) } : l));
  const focar = () => { if (teclado === "celular") setTimeout(() => campo.current && campo.current.focus(), 0); };
  const sinal = (tipo) => {
    if (som) bip(tipo);
    vibrar(tipo === "estranha" ? [90, 60, 90] : tipo === "repetida" ? [200] : tipo === "vazia" ? [60, 40, 60] : [40]);
  };

  /* o que se sabe da vaca: aparece no cartão do último animal e na ficha */
  const infoDe = (n) => {
    const l = loteDe(n);
    const a = animalDe(n);
    const hist = ficha(n, d);
    const vaziasAntes = hist.filter((h) => !h.prenhas && h.s === "vazia" && (!l || h.lote.id !== l.id)).length;
    const ia = a ? a.dataIA || (l && !ehPrenhas(l) ? l.datas.iatf.feito : null) : null;
    return { l, a, ia, dias: ia ? entreDias(ia, hojeISO()) : null, vaziasAntes, passagens: hist.length, grupo: a ? grupoAnimal(n) : null };
  };

  /* acha o número digitado, mesmo com zero na frente ou letra minúscula */
  const resolver = (bruto) => {
    if (loteDe(bruto)) return bruto;
    const alvo = normalizarN(bruto);
    return [...nomes, ...nomesPrenha, ...nomesRefugo].find((x) => normalizarN(x) === alvo) || bruto;
  };

  /* passa um animal; devolve o que aconteceu para quem chamou decidir o resto */
  const passar = (entrada) => {
    const bruto = String(entrada !== undefined ? entrada : txt).trim();
    setTxt("");
    setAcaoN(null);
    focar();
    if (!bruto) return null;
    setRetomada(null);
    if (!inicio) setInicio(new Date().toISOString());
    const n = resolver(bruto);
    if (lidos.some((x) => x.n === n)) {
      sinal("repetida");
      const r = { n, tipo: "repetida", msg: "essa já passou agora há pouco" };
      setUltimo(r);
      return r;
    }
    const l = loteDe(n);
    if (l) {
      const antes = l.animais.find((a) => a.n === n);
      setLidos([{ n, tipo: "ok", loteId: l.id, antes, hora: new Date().toISOString() }, ...lidos]);
      setAcoes([...acoes, { tipo: "passou", n }]);
      const g = grupoAnimal(n);
      /* prenha ou refugo do lote: só confere, ninguém mexe */
      if (g !== "protocolo") {
        const r = { n, tipo: "ok", grupo: g, msg: `${g === "prenha" ? "já está prenha" : "é refugo"}, não mexer${varios ? ` · ${l.codigo}` : ""}`, corrigido: n !== bruto ? bruto : null };
        setUltimo(r);
        return r;
      }
      let msg = `do protocolo, fazer${varios ? ` · ${l.codigo}` : ""}`;
      if (etapa === "iatf") {
        const t = touro.trim() || l.touro || "";
        mudarAnimal(l.id, n, (a) => ({ ...a, dataIA: hojeISO(), touro: t, ...(inseminador.trim() ? { inseminador: inseminador.trim() } : {}) }));
        msg = t ? `inseminada com ${t}` : msg;
      }
      const r = { n, tipo: "ok", grupo: "protocolo", msg, corrigido: n !== bruto ? bruto : null };
      setUltimo(r);
      return r;
    }
    const outros = d.lotes.filter((x) => !loteIds.includes(x.id) && x.animais.some((a) => a.n === n));
    const outro = outros.find((x) => !x.apartadoEm) || outros[0];
    setLidos([{ n, tipo: "estranha", loteId: null, antes: null, hora: new Date().toISOString() }, ...lidos]);
    setAcoes([...acoes, { tipo: "passou", n }]);
    sinal("estranha");
    const r = { n, tipo: "estranha", msg: outro ? `não é deste lote, essa é do ${outro.codigo}` : `não é ${varios ? "destes lotes" : "deste lote"} e não está em nenhum outro` };
    setUltimo(r);
    return r;
  };

  const darResultado = (n, s) => {
    const l = loteDe(n);
    if (!l || grupoAnimal(n) !== "protocolo") return;
    mudarAnimal(l.id, n, (a) => ({ ...a, s }));
    sinal(s);
    if (ultimo && ultimo.n === n) setUltimo({ ...ultimo, resultado: s });
  };

  /* toque com um toque só: número + Prenha ou Vazia */
  const passarComResultado = (s, entrada) => {
    const r = passar(entrada);
    if (!r) return;
    if (r.tipo === "ok" && r.grupo !== "protocolo") {
      sinal("ok"); /* prenha ou refugo do lote: o resultado do toque não vale para ela */
    } else if (r.tipo === "ok") {
      const l = loteDe(r.n);
      mudarAnimal(l.id, r.n, (a) => ({ ...a, s }));
      sinal(s);
      setUltimo({ ...r, resultado: s });
    } else if (r.tipo === "estranha") {
      setUltimo({ ...r, resultadoPedido: s });
    } else if (r.tipo === "repetida") {
      setUltimo({ ...r, msg: `já passou; quer trocar o resultado para ${s}?`, trocarPara: s });
    }
  };

  const passarSimples = () => { const r = passar(); if (r && r.tipo === "ok") sinal("ok"); };

  /* coloca no lote um animal que passou e não era dele; no toque, já com o resultado */
  const incluir = (n, s) => {
    const destino = lotes.find((l) => l.id === incluirEm) || principal;
    const novo = {
      n, s: s || "", entrou: hojeISO(),
      ...(etapa === "iatf" ? { dataIA: hojeISO(), touro: touro.trim() || destino.touro || "", ...(inseminador.trim() ? { inseminador: inseminador.trim() } : {}) } : {}),
    };
    mudarLotes((l) => (l.id === destino.id ? { ...l, animais: [...l.animais, novo] } : l));
    setLidos(lidos.map((x) => (x.n === n ? { ...x, tipo: "incluida", loteId: destino.id } : x)));
    setAcoes([...acoes, { tipo: "incluiu", n }]);
    setUltimo({ n, tipo: "ok", msg: `incluída no ${destino.codigo}`, resultado: s || null });
    sinal(s || "ok");
    focar();
  };

  /* voltar um animal que passou: sai da lista e o que mudou nele volta como era */
  const voltar = (n) => {
    const e = lidos.find((x) => x.n === n);
    if (!e) return;
    if (e.tipo === "incluida") {
      mudarLotes((l) => (l.id === e.loteId ? { ...l, animais: l.animais.filter((a) => a.n !== n) } : l));
    } else if (e.tipo === "ok" && e.antes) {
      mudarLotes((l) => (l.id === e.loteId ? { ...l, animais: l.animais.map((a) => (a.n === n ? e.antes : a)) } : l));
    }
    setLidos(lidos.filter((x) => x.n !== n));
    setAcoes(acoes.filter((x) => x.n !== n));
    if (ultimo && ultimo.n === n) setUltimo(null);
    if (fichaN === n) setFichaN(null);
  };

  const tirar = (n) => {
    const l = loteDe(n);
    if (!l) return;
    const animal = l.animais.find((a) => a.n === n);
    mudarLotes((x) => (x.id === l.id ? { ...x, animais: x.animais.filter((a) => a.n !== n) } : x));
    setTirados([{ n, loteId: l.id, animal }, ...tirados]);
    setAcoes([...acoes, { tipo: "tirou", n }]);
    setAcaoN(null);
  };

  const devolver = (n) => {
    const t = tirados.find((x) => x.n === n);
    if (!t) return;
    mudarLotes((l) => (l.id === t.loteId && !l.animais.some((a) => a.n === n) ? { ...l, animais: [...l.animais, t.animal] } : l));
    setTirados(tirados.filter((x) => x.n !== n));
    setAcoes(acoes.filter((x) => !(x.tipo === "tirou" && x.n === n)));
  };

  /* desfaz a última coisa feita, seja passar, incluir ou tirar */
  const desfazerUltima = () => {
    const a = acoes[acoes.length - 1];
    if (!a) return;
    if (a.tipo === "tirou") return devolver(a.n);
    if (a.tipo === "incluiu") {
      const e = lidos.find((x) => x.n === a.n);
      if (e) mudarLotes((l) => (l.id === e.loteId ? { ...l, animais: l.animais.filter((x) => x.n !== a.n) } : l));
      setLidos(lidos.map((x) => (x.n === a.n ? { ...x, tipo: "estranha", loteId: null } : x)));
      setAcoes(acoes.slice(0, -1));
      setUltimo(null);
      return;
    }
    voltar(a.n);
  };
  const descricaoUltima = (() => {
    const a = acoes[acoes.length - 1];
    if (!a) return "";
    return a.tipo === "tirou" ? `devolver a ${a.n}` : a.tipo === "incluiu" ? `tirar a ${a.n} incluída` : `voltar a ${a.n}`;
  })();

  const anotar = (n, texto) => {
    const l = loteDe(n);
    if (!l) return;
    const marca = `${texto} (${etapaAtual.nome.toLowerCase()} ${curto(hojeISO())})`;
    mudarAnimal(l.id, n, (a) => ({ ...a, obs: [a.obs, marca].filter(Boolean).join(" · ") }));
  };

  const encerrar = () => {
    const hoje = hojeISO();
    const fora = marcarFora ? new Set(faltam) : null;
    mudarLotes((l) => {
      if (!loteIds.includes(l.id)) return l;
      const animais = fora ? l.animais.map((a) => (fora.has(a.n) ? { ...a, s: "fora" } : a)) : l.animais;
      /* a conferência conta o protocolo; prenhas e refugo do lote ficam registrados à parte */
      const doG = (g) => l.animais.filter((a) => a.s !== "fora" && (ehPrenhas(l) ? g === "protocolo" : grupoDe(a) === g)).map((a) => a.n);
      const nomesL = doG("protocolo");
      const presentes = okN.filter((n) => nomesL.includes(n));
      const outros = {};
      ["prenha", "refugo"].forEach((g) => {
        const ns = doG(g);
        if (ns.length) outros[g] = { presentes: ns.filter((n) => okN.includes(n)).length, total: ns.length };
      });
      const registro = {
        data: hoje, presentes, ausentes: nomesL.filter((n) => !presentes.includes(n)), total: nomesL.length,
        ...(Object.keys(outros).length ? { outros } : {}),
        junto: varios ? lotes.map((x) => x.codigo) : undefined,
        inicio: inicio || undefined, fim: new Date().toISOString(),
      };
      if (ehPrenhas(l) || etapa === "conf") return { ...l, animais, conf: { ...(l.conf || {}), conferencia: registro } };
      return {
        ...l, animais,
        conf: { ...(l.conf || {}), [etapa]: registro },
        datas: { ...l.datas, [etapa]: { ...l.datas[etapa], feito: l.datas[etapa].feito || hoje } },
      };
    });
    local.apagar(chave);
    fechar();
    if (etapa === "dg" && abrirRelatorio) setTimeout(() => ir("#/relatorio-toque/" + hoje), 50);
  };
  const descartar = () => {
    if (!window.confirm("Descartar esta conferência? A lista de quem passou se perde. O que já foi lançado nos animais (inseminação, resultado) continua gravado.")) return;
    local.apagar(chave);
    fechar();
  };

  const pct = nomes.length ? Math.round((okN.filter((n) => nomes.includes(n)).length / nomes.length) * 100) : 0;
  const chipSit = (s) => (s === "prenha" ? "prenha" : s === "vazia" ? "vazia" : s === "fora" ? "fora" : "");

  /* sugestões enquanto digita: números do lote que ainda não passaram, de qualquer grupo */
  const sugestoes = txt.trim()
    ? [...faltam, ...faltamPrenha, ...faltamRefugo].filter((n) => normalizarN(n).includes(normalizarN(txt)) && n !== txt).slice(0, 8)
    : [];

  const renomearNaLista = (de, para) => {
    setLidos(lidos.map((x) => (x.n === de ? { ...x, n: para, antes: x.antes ? { ...x.antes, n: para } : x.antes } : x)));
    setTirados(tirados.map((x) => (x.n === de ? { ...x, n: para, animal: { ...x.animal, n: para } } : x)));
    setAcoes(acoes.map((x) => (x.n === de ? { ...x, n: para } : x)));
    if (ultimo && ultimo.n === de) setUltimo({ ...ultimo, n: para });
    setFichaN(para);
  };

  const tecla = (t) => {
    if (t === "apagar") setTxt(txt.slice(0, -1));
    else if (t === "limpar") setTxt("");
    else setTxt((txt + t).slice(0, 20));
  };

  /* informação do último animal */
  const infoUltimo = ultimo && ultimo.tipo !== "estranha" ? infoDe(ultimo.n) : null;
  const filtroBusca = (n) => !busca.trim() || normalizarN(n).includes(normalizarN(busca));

  const acaoPrincipal = etapa === "dg" ? null : etapa === "iatf" ? "Inseminar" : "Passar";

  return (
    <div className={"c2" + (teclado === "grande" ? " com-teclado" : "")} role="dialog" aria-modal="true" aria-label="Conferência no curral" style={{ "--cor": corEtapa }}>
      <header className="c2-topo">
        <div className="c2-topo-linha">
          <button type="button" className="c2-voltar" onClick={fechar} aria-label="Sair e continuar depois" title="Sair e continuar depois">
            <Icone n="voltar" t={22} />
          </button>
          <div className="c2-titulo">
            <b>{lotes.map((l) => l.codigo).join(" + ")}</b>
            <span>{etapaAtual.nome}{varios ? ` · ${lotes.length} lotes` : ""}</span>
          </div>
          <button type="button" className="c2-encerrar" onClick={() => setResumo(true)} disabled={!lidos.length}>Encerrar</button>
        </div>
        <div className="c2-progresso" aria-hidden="true"><span style={{ width: pct + "%" }} /></div>
        <div className="c2-contas" aria-live="polite">
          <span>{temOutros ? "protocolo " : ""}<b>{passouProt.length}</b> de {nomes.length}</span>
          <span className={faltam.length ? "" : "bom-texto"}>faltam <b>{faltam.length}</b></span>
          {nomesPrenha.length > 0 && <span className="c2-g-prenha">prenhas <b>{nomesPrenha.length - faltamPrenha.length}</b>/{nomesPrenha.length}</span>}
          {nomesRefugo.length > 0 && <span className="c2-g-refugo">refugo <b>{nomesRefugo.length - faltamRefugo.length}</b>/{nomesRefugo.length}</span>}
          {estranhas.length > 0 && <span className="ruim-texto">de fora <b>{estranhas.length}</b></span>}
          {inicio && <span className="c2-tempo">{fmtMin(minutosPassados)}{porHora ? ` · ${porHora}/h` : ""}{faltaMin ? ` · falta ~${fmtMin(faltaMin)}` : ""}</span>}
        </div>
      </header>

      <div className="c2-corpo">
        <div className="c2-principal">
          {retomada && (
            <div className="faixa-retomada">
              <span>Continuando a conferência de {curto(retomada.slice(0, 10))} às {retomada.slice(11, 16)}: {passou.length} já passaram.</span>
              <button type="button" className="fantasma mini" onClick={() => {
                if (!window.confirm("Começar do zero? A lista de quem passou se perde (o que foi lançado nos animais continua).")) return;
                setLidos([]); setTirados([]); setAcoes([]); setRetomada(null); setUltimo(null); setInicio(null);
              }}>Começar do zero</button>
            </div>
          )}

          {etapasCurral.length > 1 && (lidos.length === 0 || trocarEtapa ? (
            <div className="c2-etapas">
              <Abas itens={etapasCurral.map((e) => ({ id: e.k, nome: e.nome }))} valor={etapa} mudar={(k) => { setEtapa(k); setTrocarEtapa(false); }} />
            </div>
          ) : (
            <button type="button" className="c2-chip-etapa" onClick={() => setTrocarEtapa(true)}>
              Passando os animais {nomeEtapa} · <u>trocar</u>
            </button>
          ))}

          {etapa === "iatf" && (
            <div className="c2-config">
              <button type="button" className="c2-config-topo" onClick={() => setVerConfig(!verConfig)} aria-expanded={verConfig}>
                <span>Touro: <b>{touro.trim() || "não escolhido"}</b>{inseminador.trim() ? <> · Inseminador: <b>{inseminador}</b></> : ""}</span>
                <span className="c2-config-seta">{verConfig ? "fechar" : "trocar"}</span>
              </button>
              {verConfig && (
                <div className="c2-config-corpo">
                  {tourosUsados.length > 0 && (
                    <div className="c2-chips">
                      {tourosUsados.map((t) => (
                        <button type="button" key={t} className={"c2-chip" + (touro === t ? " on" : "")} onClick={() => setTouro(t)}>
                          {t}{contaTouro[t] ? <small> {contaTouro[t]}</small> : null}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="dupla">
                    <div className="campo">
                      <label htmlFor="c2-touro">Touro desta rodada</label>
                      <input id="c2-touro" value={touro} onChange={(e) => setTouro(e.target.value)} placeholder="ex.: Camarada FIV" />
                    </div>
                    <div className="campo">
                      <label htmlFor="c2-ins">Inseminador</label>
                      <input id="c2-ins" value={inseminador} onChange={(e) => setInseminador(e.target.value)} placeholder="opcional" />
                    </div>
                  </div>
                  <p className="aviso" style={{ marginTop: 0 }}>Toda vaca que passar entra com esse touro. Trocou de partida, troca aqui e segue.</p>
                  <button type="button" className="mini" onClick={() => setVerConfig(false)}>Pronto</button>
                </div>
              )}
            </div>
          )}

          {etapa === "dg" && (
            <div className="c2-placar-dg">
              <div><span className="c2-rot">Prenhez agora</span><b className="c2-taxa">{pctTxt(txDg)}</b></div>
              <div className="c2-pv"><b className="bom-texto">{pr}</b><span>prenhas</span></div>
              <div className="c2-pv"><b className="ruim-texto">{vz}</b><span>vazias</span></div>
              {semRes > 0 && <div className="c2-pv"><b>{semRes}</b><span>sem resultado</span></div>}
            </div>
          )}

          {ultimo && (
            <div className={"c2-ultimo " + ultimo.tipo + (ultimo.resultado ? " r-" + ultimo.resultado : "") + (ultimo.grupo && ultimo.grupo !== "protocolo" ? " g-" + ultimo.grupo : "")} aria-live="polite">
              <div className="c2-ultimo-topo">
                <button type="button" className="c2-ultimo-n" onClick={() => animalDe(ultimo.n) && setFichaN(ultimo.n)}>{ultimo.n}</button>
                <div className="c2-ultimo-txt">
                  <b>{ultimo.grupo === "prenha" ? "PRENHA DO LOTE" : ultimo.grupo === "refugo" ? "REFUGO"
                    : ultimo.resultado ? (ultimo.resultado === "prenha" ? "PRENHA" : "VAZIA")
                    : ultimo.tipo === "estranha" ? "DE FORA" : ultimo.tipo === "repetida" ? "REPETIDA" : temOutros ? "IATF" : "CONFERE"}</b>
                  <span>{ultimo.msg}{ultimo.corrigido ? ` (digitado ${ultimo.corrigido})` : ""}</span>
                </div>
              </div>

              {infoUltimo && infoUltimo.a && (
                <div className="c2-ultimo-info">
                  {varios && infoUltimo.l && <span>{infoUltimo.l.codigo}</span>}
                  {infoUltimo.l && <span>{ehPrenhas(infoUltimo.l) ? "lote de prenhas" : catDe(infoUltimo.l) === "novilha" ? "novilha" : "vaca"}</span>}
                  {infoUltimo.ia && <span>IA {curto(infoUltimo.ia)}{infoUltimo.a.touro ? ` · ${infoUltimo.a.touro}` : ""}</span>}
                  {etapa === "dg" && infoUltimo.dias !== null && <span>{infoUltimo.dias} dias de IA</span>}
                  {infoUltimo.vaziasAntes > 0 && <span className="alerta">já deu vazia {infoUltimo.vaziasAntes}x</span>}
                  {infoUltimo.a.obs && <span className="obs">⚠ {infoUltimo.a.obs}</span>}
                </div>
              )}

              {ultimo.tipo === "estranha" && (
                <div className="c2-ultimo-acoes">
                  {varios && (
                    <select className="incluir-em" aria-label="Incluir em qual lote" value={incluirEm} onChange={(e) => setIncluirEm(e.target.value)}>
                      {lotes.map((l) => <option key={l.id} value={l.id}>incluir no {l.codigo}</option>)}
                    </select>
                  )}
                  {etapa === "dg" ? (
                    <div className="botoes-grandes">
                      <button type="button" className={"claro texto-bom" + (ultimo.resultadoPedido === "prenha" ? " sugerido" : "")} onClick={() => incluir(ultimo.n, "prenha")}>Incluir prenha</button>
                      <button type="button" className={"ruim borda-clara" + (ultimo.resultadoPedido === "vazia" ? " sugerido" : "")} onClick={() => incluir(ultimo.n, "vazia")}>Incluir vazia</button>
                    </div>
                  ) : (
                    <button type="button" className="mini claro" onClick={() => incluir(ultimo.n, "")}>
                      Incluir no {(lotes.find((l) => l.id === incluirEm) || principal).codigo}
                    </button>
                  )}
                  <button type="button" className="mini claro" onClick={() => { voltar(ultimo.n); }}>Foi engano, tirar da lista</button>
                </div>
              )}

              {ultimo.tipo === "repetida" && (
                <div className="c2-ultimo-acoes">
                  {ultimo.trocarPara && animalDe(ultimo.n) && (
                    <button type="button" className="mini claro" onClick={() => darResultado(ultimo.n, ultimo.trocarPara)}>Trocar para {ultimo.trocarPara}</button>
                  )}
                  {animalDe(ultimo.n) && <button type="button" className="mini claro" onClick={() => setFichaN(ultimo.n)}>Ver ficha</button>}
                </div>
              )}

              {ultimo.tipo === "ok" && (
                <div className="c2-ultimo-acoes">
                  {etapa === "dg" && ultimo.grupo === "protocolo" && (
                    <div className="botoes-grandes">
                      <button type="button" className={"claro texto-bom" + (ultimo.resultado === "prenha" ? " sugerido" : "")} onClick={() => darResultado(ultimo.n, "prenha")}>{ultimo.resultado === "prenha" ? "✓ " : ""}Prenha</button>
                      <button type="button" className={"ruim borda-clara" + (ultimo.resultado === "vazia" ? " sugerido" : "")} onClick={() => darResultado(ultimo.n, "vazia")}>{ultimo.resultado === "vazia" ? "✓ " : ""}Vazia</button>
                    </div>
                  )}
                  <div className="c2-notas uma-linha">
                    {(NOTAS_RAPIDAS[etapa] || []).map((t) => (
                      <button type="button" key={t} className="c2-nota" onClick={() => anotar(ultimo.n, t)}>+ {t}</button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="c2-visor">
            <input
              ref={campo}
              className="c2-numero"
              value={txt}
              readOnly={teclado === "grande"}
              inputMode={teclado === "grande" ? "none" : letras ? "text" : "numeric"}
              autoCapitalize="characters"
              autoComplete="off"
              aria-label="Número do animal"
              placeholder="número da vaca"
              autoFocus={teclado === "celular"}
              onChange={(e) => setTxt(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") passarSimples(); }}
            />
            {txt && <button type="button" className="c2-limpar" onClick={() => setTxt("")} aria-label="Limpar número">×</button>}
          </div>

          {sugestoes.length > 0 && (
            <div className="c2-sugestoes" aria-label="Números parecidos que ainda não passaram">
              {sugestoes.map((n) => (
                <button type="button" key={n} className="c2-chip" onClick={() => { setTxt(n); }}>{n}</button>
              ))}
            </div>
          )}

          {teclado === "celular" && (
            <div className="c2-acoes-celular">
              {etapa === "dg" ? (
                <>
                  <button type="button" className="c2-botao-p" onClick={() => passarComResultado("prenha")}>Prenha</button>
                  <button type="button" className="c2-botao-v" onClick={() => passarComResultado("vazia")}>Vazia</button>
                  <button type="button" className="fantasma" onClick={passarSimples}>Só passar</button>
                </>
              ) : (
                <button type="button" className="c2-botao-passar" onClick={passarSimples}>{acaoPrincipal}</button>
              )}
              <button type="button" className="fantasma" onClick={() => { setLetras(!letras); focar(); }} aria-label={letras ? "Teclado de números" : "Teclado com letras"}>{letras ? "123" : "ABC"}</button>
            </div>
          )}

          <div className="c2-ferramentas">
            {acoes.length > 0 && (
              <button type="button" className="fantasma mini" onClick={desfazerUltima}><Icone n="desfazer" t={15} />Desfazer: {descricaoUltima}</button>
            )}
            <button type="button" className="fantasma mini" onClick={() => { setTeclado(teclado === "grande" ? "celular" : "grande"); setLetras(false); }}>
              {teclado === "grande" ? "Usar teclado do celular" : "Usar teclado grande"}
            </button>
            <button type="button" className="fantasma mini" onClick={() => setSom(!som)} aria-pressed={som}>{som ? "Som ligado" : "Som desligado"}</button>
          </div>

        </div>

        <section className="c2-listas">
          <div className="c2-abas">
            {[
              { id: "passaram", nome: "Passaram", n: lidos.length },
              { id: "faltam", nome: temOutros ? "IATF" : "Faltam", n: temOutros ? `${nomes.length - faltam.length}/${nomes.length}` : faltam.length },
              ...(nomesPrenha.length ? [{ id: "g-prenha", nome: "Prenhas", n: `${nomesPrenha.length - faltamPrenha.length}/${nomesPrenha.length}`, cls: "c2-g-prenha" }] : []),
              ...(nomesRefugo.length ? [{ id: "g-refugo", nome: "Refugo", n: `${nomesRefugo.length - faltamRefugo.length}/${nomesRefugo.length}`, cls: "c2-g-refugo" }] : []),
              { id: "fora", nome: "De fora", n: estranhas.length },
              { id: "tiradas", nome: "Tiradas", n: tirados.length },
            ].map((x) => (
              <button type="button" key={x.id} className={"c2-aba" + (aba === x.id ? " on" : "") + (x.cls ? " " + x.cls : "")} onClick={() => { setAba(x.id); setAcaoN(null); }}>
                {x.nome} <span>{x.n}</span>
              </button>
            ))}
          </div>

          {(aba === "g-prenha" || aba === "g-refugo") && (() => {
            const g = aba === "g-prenha" ? "prenha" : "refugo";
            const todos = g === "prenha" ? nomesPrenha : nomesRefugo;
            const falta = g === "prenha" ? faltamPrenha : faltamRefugo;
            return (
              <div className="c2-lista">
                <p className="aviso" style={{ marginTop: 4 }}>
                  {g === "prenha" ? "Já estão prenhas e só estão no lote: não recebem protocolo nem resultado de toque." : "Refugo que está no lote: não recebe protocolo nem resultado de toque."}
                  {" "}{todos.length - falta.length} de {todos.length} passaram.
                </p>
                {acaoN && todos.includes(acaoN) && (
                  <div className="c2-acao-n">
                    <b>{acaoN}</b> <span>{grupoInfo(g).uma}</span>
                    <div className="botoes">
                      {falta.includes(acaoN) && <button type="button" className="mini" onClick={() => { passar(acaoN); sinal("ok"); }}>Passar agora</button>}
                      <button type="button" className="fantasma mini" onClick={() => setFichaN(acaoN)}>Ficha</button>
                      <button type="button" className="fantasma mini" onClick={() => { const l = loteDe(acaoN); mudarAnimal(l.id, acaoN, (a) => (({ grupo, ...r }) => r)(a)); setAcaoN(null); }}>Mudar para o protocolo</button>
                      <button type="button" className="fantasma mini" onClick={() => setAcaoN(null)}>×</button>
                    </div>
                  </div>
                )}
                <div className="animais">
                  {todos.filter(filtroBusca).map((n) => (
                    <button type="button" key={n} className={"animal grupo-" + g + (okN.includes(n) ? " passou" : "") + (acaoN === n ? " sel" : "")} onClick={() => setAcaoN(acaoN === n ? null : n)}>
                      {okN.includes(n) ? "✓ " : ""}{n}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
          {(aba === "passaram" || aba === "faltam") && (lidos.length > 8 || faltam.length > 8) && (
            <input className="c2-busca" type="search" inputMode="text" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="procurar número na lista" aria-label="Procurar número na lista" />
          )}

          {aba === "passaram" && (
            <div className="c2-lista">
              {lidos.length === 0 && <p className="vazio">Ninguém passou ainda.</p>}
              {lidos.filter((x) => filtroBusca(x.n)).map((x) => {
                const a = animalDe(x.n);
                const l = x.loteId ? lotes.find((y) => y.id === x.loteId) : null;
                const s = a ? a.s || "" : "";
                const g = a ? grupoAnimal(x.n) : "protocolo";
                return (
                  <div className={"c2-linha" + (x.tipo === "estranha" ? " de-fora" : "")} key={x.n}>
                    <button type="button" className={"animal " + (g === "protocolo" ? chipSit(s) : "grupo-" + g)} onClick={() => (a ? setFichaN(x.n) : setUltimo({ n: x.n, tipo: "estranha", msg: "não é deste lote" }))}>{x.n}</button>
                    <span className="c2-linha-info">
                      {x.tipo === "estranha" ? "de fora, não incluída"
                        : [varios && l ? l.codigo : "", x.tipo === "incluida" ? "incluída agora" : "",
                          g !== "protocolo" ? `${grupoInfo(g).uma}, não mexer` : etapa === "dg" ? SITUACAO[s] : etapa === "iatf" && a && a.touro ? a.touro : "conferida",
                          x.hora ? x.hora.slice(11, 16) : ""].filter(Boolean).join(" · ")}
                      {a && a.obs ? <span className="passou-obs"> · {a.obs}</span> : null}
                    </span>
                    {etapa === "dg" && a && g === "protocolo" && (
                      <span className="pv">
                        <button type="button" className={"mini" + (s === "prenha" ? " bom" : " fantasma")} aria-label={`${x.n} prenha`} onClick={() => darResultado(x.n, "prenha")}>P</button>
                        <button type="button" className={"mini" + (s === "vazia" ? " ruim" : " fantasma")} aria-label={`${x.n} vazia`} onClick={() => darResultado(x.n, "vazia")}>V</button>
                      </span>
                    )}
                    <button type="button" className="fantasma mini" onClick={() => voltar(x.n)} title="Tira da lista e desfaz o que mudou">Voltar</button>
                  </div>
                );
              })}
            </div>
          )}

          {aba === "faltam" && (
            <div className="c2-lista">
              {faltam.length === 0 && <p className="vazio bom-texto">Todos do protocolo passaram.</p>}
              {acaoN && nomes.includes(acaoN) && (
                <div className="c2-acao-n">
                  <b>{acaoN}</b> <span>{(loteDe(acaoN) || {}).codigo}{okN.includes(acaoN) ? " · já passou" : ""}</span>
                  <div className="botoes">
                    {!okN.includes(acaoN) && (etapa === "dg" ? (
                      <>
                        <button type="button" className="mini bom" onClick={() => passarComResultado("prenha", acaoN)}>Passar prenha</button>
                        <button type="button" className="mini ruim" onClick={() => passarComResultado("vazia", acaoN)}>Passar vazia</button>
                      </>
                    ) : (
                      <button type="button" className="mini" onClick={() => { passar(acaoN); sinal("ok"); }}>Passar agora</button>
                    ))}
                    <button type="button" className="fantasma mini" onClick={() => setFichaN(acaoN)}>Ficha</button>
                    {!soPrenhas && <>
                      <button type="button" className="fantasma mini" onClick={() => { const l = loteDe(acaoN); mudarAnimal(l.id, acaoN, (a) => ({ ...a, grupo: "prenha" })); setAcaoN(null); }}>É prenha do lote</button>
                      <button type="button" className="fantasma mini" onClick={() => { const l = loteDe(acaoN); mudarAnimal(l.id, acaoN, (a) => ({ ...a, grupo: "refugo" })); setAcaoN(null); }}>É refugo</button>
                    </>}
                    {!okN.includes(acaoN) && <button type="button" className="fantasma mini perigo" onClick={() => tirar(acaoN)}>Tirar do lote</button>}
                    <button type="button" className="fantasma mini" onClick={() => setAcaoN(null)}>×</button>
                  </div>
                </div>
              )}
              <div className="animais">
                {(temOutros ? nomes : faltam).filter(filtroBusca).map((n) => (
                  <button type="button" key={n} className={"animal" + (okN.includes(n) ? " passou" : "") + (acaoN === n ? " sel" : "")} onClick={() => setAcaoN(acaoN === n ? null : n)}>
                    {okN.includes(n) ? "✓ " : ""}{n}
                  </button>
                ))}
              </div>
              {faltam.length > 0 && <p className="aviso">Toque no número para passar, ver a ficha, trocar de grupo ou tirar do lote.</p>}
            </div>
          )}

          {aba === "fora" && (
            <div className="c2-lista">
              {estranhas.length === 0 && <p className="vazio">Nenhum animal de fora.</p>}
              {estranhas.map((x) => (
                <div className="c2-linha de-fora" key={x.n}>
                  <span className="animal vazia">{x.n}</span>
                  <span className="c2-linha-info">passou e não é do lote</span>
                  <button type="button" className="fantasma mini" onClick={() => setUltimo({ n: x.n, tipo: "estranha", msg: "não é deste lote" })}>Incluir</button>
                  <button type="button" className="fantasma mini" onClick={() => voltar(x.n)}>Tirar da lista</button>
                </div>
              ))}
            </div>
          )}

          {aba === "tiradas" && (
            <div className="c2-lista">
              {tirados.length === 0 && <p className="vazio">Nenhum animal tirado do lote nesta conferência.</p>}
              {tirados.map((t) => (
                <div className="c2-linha" key={t.n}>
                  <span className="animal fora">{t.n}</span>
                  <span className="c2-linha-info">saiu do {(d.lotes.find((l) => l.id === t.loteId) || {}).codigo}</span>
                  <button type="button" className="fantasma mini" onClick={() => devolver(t.n)}>Devolver ao lote</button>
                </div>
              ))}
            </div>
          )}

          <div className="c2-fim">
            <button type="button" className="fantasma perigo mini" onClick={descartar}>Descartar conferência</button>
            <p className="aviso">A seta no topo sai e guarda a conferência neste aparelho para continuar depois.</p>
          </div>
        </section>
      </div>

      {teclado === "grande" && (
        <div className="c2-teclado" role="group" aria-label="Teclado">
          <div className="c2-teclas">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((t) => (
              <button type="button" key={t} className="c2-tecla" onClick={() => tecla(t)}>{t}</button>
            ))}
            <button type="button" className="c2-tecla c2-tecla-menor" onClick={() => { setTeclado("celular"); setLetras(true); setTimeout(() => campo.current && campo.current.focus(), 50); }}>ABC</button>
            <button type="button" className="c2-tecla" onClick={() => tecla("0")}>0</button>
            <button type="button" className="c2-tecla c2-tecla-menor" onClick={() => tecla("apagar")} aria-label="Apagar">⌫</button>
          </div>
          <div className="c2-teclado-acoes">
            {etapa === "dg" ? (
              <>
                <button type="button" className="c2-botao-p" onClick={() => passarComResultado("prenha")}>PRENHA</button>
                <button type="button" className="c2-botao-v" onClick={() => passarComResultado("vazia")}>VAZIA</button>
                <button type="button" className="c2-botao-so" onClick={passarSimples}>Só passar</button>
              </>
            ) : (
              <button type="button" className="c2-botao-passar" onClick={passarSimples}>{acaoPrincipal}</button>
            )}
          </div>
        </div>
      )}

      {fichaN && (() => {
        const info = infoDe(fichaN);
        return (
          <div className="c2-folha-fundo" onClick={() => setFichaN(null)}>
            <div className="c2-folha" role="dialog" aria-label={`Ficha da vaca ${fichaN}`} onClick={(e) => e.stopPropagation()}>
              <div className="ficha-topo">
                <div>
                  <h3>Vaca {fichaN}</h3>
                  <p className="sub">{info.l ? `no ${info.l.codigo}` : "fora dos lotes"} · {info.passagens} passagem(ns)</p>
                </div>
                <button type="button" className="fantasma mini" onClick={() => { setFichaN(null); focar(); }}>Fechar</button>
              </div>
              <div className="c2-ultimo-info claro">
                {info.ia && <span>IA {curto(info.ia)}{info.a && info.a.touro ? ` · ${info.a.touro}` : ""}</span>}
                {info.dias !== null && <span>{info.dias} dias de IA</span>}
                {info.a && info.a.inseminador && <span>{info.a.inseminador}</span>}
                {info.vaziasAntes > 0 && <span className="alerta">já deu vazia {info.vaziasAntes}x</span>}
              </div>
              {info.l && !soPrenhas && (
                <div className="campo" style={{ margin: "10px 0 0" }}>
                  <label>Grupo no lote</label>
                  <Abas itens={GRUPOS.map((g) => ({ id: g.k, nome: g.curto }))} valor={info.grupo}
                    mudar={(g) => mudarAnimal(info.l.id, fichaN, (a) => (g === "protocolo" ? (({ grupo, ...r }) => r)(a) : { ...a, grupo: g }))} />
                </div>
              )}
              {info.l && etapa === "dg" && info.grupo === "protocolo" && (
                <div className="botoes" style={{ marginTop: 10 }}>
                  <button type="button" className={"mini" + (info.a && info.a.s === "prenha" ? " bom" : " fantasma")} onClick={() => darResultado(fichaN, "prenha")}>Prenha</button>
                  <button type="button" className={"mini" + (info.a && info.a.s === "vazia" ? " ruim" : " fantasma")} onClick={() => darResultado(fichaN, "vazia")}>Vazia</button>
                </div>
              )}
              {info.l && (
                <>
                  <div className="c2-notas" style={{ marginTop: 10 }}>
                    {(NOTAS_RAPIDAS[etapa] || []).map((t) => (
                      <button type="button" key={t} className="c2-nota escura" onClick={() => anotar(fichaN, t)}>+ {t}</button>
                    ))}
                  </div>
                  <ObsAnimal key={"o" + fichaN + (info.a ? info.a.obs : "")} lote={info.l} numero={fichaN}
                    mudar={(fn) => mudarLotes((l) => (l.id === info.l.id ? fn(l) : l))} />
                  <TrocaNumero key={"t" + fichaN} d={d} loteId={info.l.id} numero={fichaN}
                    trocar={(loteId, de, para, todos) => {
                      const r = trocarNumero(loteId, de, para, todos);
                      if (!r) renomearNaLista(de, String(para).trim());
                      return r;
                    }} />
                </>
              )}
              <h4 className="c2-folha-sub">Histórico</h4>
              {ficha(fichaN, d).map((h, i) => (
                <p key={i} className="hist ficha-linha"><LinhaFicha h={h} cfg={d.cfg} /></p>
              ))}
            </div>
          </div>
        );
      })()}

      {resumo && (
        <div className="c2-folha-fundo" onClick={() => setResumo(false)}>
          <div className="c2-folha" role="dialog" aria-label="Encerrar a conferência" onClick={(e) => e.stopPropagation()}>
            <h3>Encerrar a conferência</h3>
            <p className="sub" style={{ marginTop: 2 }}>{lotes.map((l) => l.codigo).join(" + ")} · {etapaAtual.nome}</p>
            <div className="c2-resumo-nums">
              <div><b>{passouProt.length}</b><span>{temOutros ? "da IATF" : "conferidas"} de {nomes.length}</span></div>
              <div className={faltam.length ? "ruim" : "bom"}><b>{faltam.length}</b><span>faltaram</span></div>
              {nomesPrenha.length > 0 && <div><b>{nomesPrenha.length - faltamPrenha.length}<small>/{nomesPrenha.length}</small></b><span>prenhas do lote passaram</span></div>}
              {nomesRefugo.length > 0 && <div><b>{nomesRefugo.length - faltamRefugo.length}<small>/{nomesRefugo.length}</small></b><span>refugo passou</span></div>}
              {etapa === "dg" && <div className="bom"><b>{pctTxt(txDg)}</b><span>{pr} prenhas · {vz} vazias</span></div>}
              {inicio && <div><b>{fmtMin(minutosPassados)}</b><span>{porHora ? `${porHora} por hora` : "de manejo"}</span></div>}
            </div>
            {varios && (
              <div className="c2-resumo-lotes">
                {lotes.map((l) => {
                  const ns = doProtocolo(l).filter((a) => a.s !== "fora").map((a) => a.n);
                  const ok = ns.filter((n) => okN.includes(n)).length;
                  return <p key={l.id} className="hist"><b>{l.codigo}</b>: {ok} de {ns.length} do protocolo conferidas</p>;
                })}
              </div>
            )}
            {faltam.length > 0 && (
              <>
                <p className="hist"><b>Não passaram:</b> {faltam.slice(0, 40).join(", ")}{faltam.length > 40 ? ` e mais ${faltam.length - 40}` : ""}</p>
                <label className="marcador">
                  <input type="checkbox" checked={marcarFora} onChange={(e) => setMarcarFora(e.target.checked)} />
                  Marcar as {faltam.length} que não passaram como fora do lote
                </label>
              </>
            )}
            {etapa === "dg" && (
              <label className="marcador">
                <input type="checkbox" checked={abrirRelatorio} onChange={(e) => setAbrirRelatorio(e.target.checked)} />
                Abrir o relatório do toque depois de salvar
              </label>
            )}
            <div className="botoes" style={{ marginTop: 14 }}>
              <button type="button" onClick={encerrar}>Salvar e encerrar</button>
              <button type="button" className="fantasma" onClick={() => setResumo(false)}>Continuar conferindo</button>
            </div>
            <p className="aviso">Salvar guarda a conferência{soPrenhas ? "" : " e marca a etapa como feita hoje"}.</p>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- novo lote */

function NovoLote({ d, herdar, projecao, criar }) {
  const pj = projecao || null;
  const [fazendaId, setFazendaId] = useState(herdar ? herdar.fazendaId : pj ? pj.fazendaId : d.fazendas[0].id);
  const [modo, setModo] = useState(herdar || pj ? "depois" : "ja");
  const [cod, setCod] = useState(null);
  const [ecc, setEcc] = useState("");
  const [categoria, setCategoria] = useState(herdar ? catDe(herdar) : pj ? pj.categoria : "vaca");
  const [obs, setObs] = useState(herdar ? `Vazias do ${herdar.codigo}` : pj ? pj.descricao : "");
  const [data, setData] = useState(pj && pj.data >= hojeISO() ? pj.data : hojeISO());
  const [pasto, setPasto] = useState(pj ? pj.pasto || "" : "");
  /* os três grupos do lote: cada um por número ou só pela quantidade */
  const [grupos, setGrupos] = useState({
    protocolo: { porNum: !pj, nums: herdar ? doProtocolo(herdar).filter((a) => a.s === "vazia").map((a) => a.n).join(" ") : "", qtd: pj ? String(pj.qtd) : "" },
    prenha: { porNum: true, nums: "", qtd: "" },
    refugo: { porNum: true, nums: "", qtd: "" },
  });
  /* sempre a partir do valor mais novo, para colar rápido em dois quadros não apagar o primeiro */
  const mudarG = (k, campo, v) => setGrupos((atual) => ({ ...atual, [k]: { ...atual[k], [campo]: v } }));

  const sugerido = sugerirCodigo(d, fazendaId, categoria);
  const codigo = (cod === null ? sugerido : cod).trim() || sugerido;
  const listaDe = (k) => [...new Set(grupos[k].nums.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
  const listas = { protocolo: listaDe("protocolo"), prenha: listaDe("prenha"), refugo: listaDe("refugo") };
  const qtd = (k) => (grupos[k].porNum ? listas[k].length : Math.max(0, parseInt(grupos[k].qtd, 10) || 0));
  const total = qtd("protocolo") + qtd("prenha") + qtd("refugo");

  /* o mesmo número não pode estar em dois grupos */
  const vistos = {};
  const repetidos = [];
  GRUPOS.forEach((g) => {
    if (!grupos[g.k].porNum) return;
    listas[g.k].forEach((n) => { if (vistos[n] && !repetidos.includes(n)) repetidos.push(n); vistos[n] = g.k; });
  });
  const pode = qtd("protocolo") > 0 && !repetidos.length;

  /* datas que o lote vai ter, para conferir antes de criar */
  const p = modo === "sem" ? null : previsoes({
    categoria, datas: { d0: { prev: data, feito: modo === "ja" ? data : null }, retirada: { feito: null }, iatf: { feito: null }, dg: { feito: null } },
  }, d.cfg);

  const enviar = () => {
    if (!pode) return;
    const hoje = hojeISO();
    const animais = [];
    GRUPOS.forEach((g) => {
      if (!grupos[g.k].porNum) return;
      listas[g.k].forEach((n) => animais.push({ n, s: "", entrou: hoje, ...(g.k !== "protocolo" ? { grupo: g.k } : {}) }));
    });
    criar({
      id: String(Date.now()),
      fazendaId,
      codigo,
      pasto: pasto.trim(),
      criadoEm: hoje,
      categoria,
      ecc: ecc || null,
      animais,
      cabecas: grupos.protocolo.porNum ? null : qtd("protocolo"),
      ...(!grupos.prenha.porNum && qtd("prenha") ? { cabecasPrenhas: qtd("prenha") } : {}),
      ...(!grupos.refugo.porNum && qtd("refugo") ? { cabecasRefugo: qtd("refugo") } : {}),
      de: herdar ? [herdar.id] : [],
      datas: {
        d0: { prev: modo === "sem" ? null : data, feito: modo === "ja" ? data : null },
        retirada: { feito: null }, iatf: { feito: null }, dg: { feito: null },
      },
      movs: pasto.trim() ? [{ data: hoje, pasto: pasto.trim() }] : [],
      obs: obs.trim(),
    });
  };

  const textoGrupo = {
    protocolo: "Vacas que vão para a IATF: recebem implante e passam pelo protocolo. Só elas entram na taxa de prenhez.",
    prenha: "Já estão prenhas e só estão no lote, junto no pasto. Ninguém mexe nelas.",
    refugo: "Vazias de descarte que estão no lote. Não recebem protocolo.",
  };

  return (
    <div className="pagina novo-lote">
      <a className="voltar" href={herdar ? "#/lote/" + herdar.id : "#/"}><Icone n="voltar" t={18} />{herdar ? herdar.codigo : "Início"}</a>
      <div className="pagina-topo">
        <div>
          <p className="sobretitulo">Lote novo</p>
          <h1>{codigo}</h1>
          <p className="sub">
            {herdar ? `Vazias do ${herdar.codigo}, juntadas para protocolar de novo.`
              : pj ? `Da projeção: ${pj.descricao || pj.qtd + " animais"}. Ao criar, ela sai da lista de projeções.`
                : "Separe as vacas da IATF, as que já estão prenhas e o refugo que fica no lote."}
          </p>
        </div>
      </div>

      <div className="nl-grade">
        <div className="nl-principal">
          <section className="cartao nl-passo">
            <h2><span className="nl-n">1</span>O lote</h2>
            <div className="dupla">
              <div className="campo">
                <label htmlFor="fazenda">Fazenda</label>
                <select id="fazenda" value={fazendaId} onChange={(e) => setFazendaId(e.target.value)}>
                  {d.fazendas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
                </select>
              </div>
              <div className="campo">
                <label htmlFor="codigo">Nome do lote</label>
                <input id="codigo" value={cod === null ? sugerido : cod} onChange={(e) => setCod(e.target.value)} />
              </div>
            </div>
            <div className="campo">
              <label>Categoria</label>
              <div className="nl-opcoes">
                {CATEGORIAS.map((c) => (
                  <button type="button" key={c.k} className={"nl-opcao" + (categoria === c.k ? " on" : "")} onClick={() => setCategoria(c.k)} aria-pressed={categoria === c.k}>
                    <b>{c.nome}</b>
                    <span>retira D{proto(d.cfg, c.k).retirada} · insemina D{proto(d.cfg, c.k).iatf}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="dupla">
              <div className="campo">
                <label htmlFor="onde">Onde o lote está</label>
                <input id="onde" value={pasto} onChange={(e) => setPasto(e.target.value)} placeholder="ex.: pasto 5 e 6, piquete 2" />
              </div>
              <div className="campo">
                <label htmlFor="obs">Observação</label>
                <input id="obs" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="ex.: gado do arrendamento" />
              </div>
            </div>
          </section>

          <section className="cartao nl-passo">
            <h2><span className="nl-n">2</span>Protocolo</h2>
            <div className="nl-opcoes tres">
              {[
                { id: "ja", nome: "Já protocolei", txt: "o D0 foi feito" },
                { id: "depois", nome: "Tenho data marcada", txt: "vai para a agenda" },
                { id: "sem", nome: "Só formei o lote", txt: "fica na fila, sem data" },
              ].map((o) => (
                <button type="button" key={o.id} className={"nl-opcao" + (modo === o.id ? " on" : "")} onClick={() => setModo(o.id)} aria-pressed={modo === o.id}>
                  <b>{o.nome}</b><span>{o.txt}</span>
                </button>
              ))}
            </div>
            {modo !== "sem" && (
              <div className="campo" style={{ marginTop: 12 }}>
                <label htmlFor="nl-data">{modo === "ja" ? "Dia do protocolo" : "Dia marcado para o protocolo"}</label>
                <input id="nl-data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
              </div>
            )}
            <div className="campo" style={{ marginBottom: 0 }}>
              <label>Escore de condição corporal do lote <span className="nl-opcional">opcional</span></label>
              <div className="escores">
                {ESCORES.map((v) => (
                  <button type="button" key={v} className={"escore" + (ecc === v ? " on" : "")} onClick={() => setEcc(ecc === v ? "" : v)}>{v}</button>
                ))}
              </div>
            </div>
          </section>

          <section className="cartao nl-passo">
            <h2><span className="nl-n">3</span>Animais do lote</h2>
            <p className="aviso" style={{ marginTop: -4, marginBottom: 14 }}>
              Pode colar os números separados por espaço, vírgula ou um por linha. Repetidos entram uma vez só. Se não tiver os números, ponha só a quantidade.
            </p>
            <div className="nl-grupos">
              {GRUPOS.map((g) => (
                <div className={"nl-grupo g-" + g.k} key={g.k} style={{ "--cor": g.cor }}>
                  <div className="nl-grupo-topo">
                    <div>
                      <b>{g.nome}</b>
                      <span>{g.k === "protocolo" ? "fazer" : "não mexer"}</span>
                    </div>
                    <span className="nl-grupo-n">{qtd(g.k)}</span>
                  </div>
                  <p className="nl-grupo-txt">{textoGrupo[g.k]}</p>
                  <div className="nl-modo">
                    <button type="button" className={grupos[g.k].porNum ? "on" : ""} onClick={() => mudarG(g.k, "porNum", true)}>Números</button>
                    <button type="button" className={!grupos[g.k].porNum ? "on" : ""} onClick={() => mudarG(g.k, "porNum", false)}>Quantidade</button>
                  </div>
                  {grupos[g.k].porNum ? (
                    <textarea rows={g.k === "protocolo" ? 5 : 3} aria-label={`Números: ${g.nome}`} value={grupos[g.k].nums}
                      onChange={(e) => mudarG(g.k, "nums", e.target.value)} placeholder={g.k === "protocolo" ? "112 118 240 305 ..." : "opcional"} />
                  ) : (
                    <input inputMode="numeric" aria-label={`Quantidade: ${g.nome}`} value={grupos[g.k].qtd}
                      onChange={(e) => mudarG(g.k, "qtd", e.target.value)} placeholder="ex.: 30" />
                  )}
                </div>
              ))}
            </div>
            {repetidos.length > 0 && (
              <p className="faixa-estoque" style={{ marginTop: 12 }}>
                <Icone n="alerta" t={16} />
                <span>Esses números estão em mais de um grupo: <b>{repetidos.join(", ")}</b>. Deixe cada vaca num grupo só.</span>
              </p>
            )}
          </section>
        </div>

        <aside className="nl-resumo">
          <div className="cartao">
            <p className="sobretitulo" style={{ marginBottom: 2 }}>Resumo</p>
            <h3 className="nl-resumo-nome">{codigo}</h3>
            <p className="sub" style={{ marginTop: 0 }}>{(d.fazendas.find((f) => f.id === fazendaId) || {}).nome} · {categoria === "novilha" ? "Novilhas" : "Vacas"}{pasto.trim() ? ` · ${pasto.trim()}` : ""}</p>
            <div className="nl-destaque">
              <span className="nl-destaque-n">{qtd("protocolo")}</span>
              <span>na IATF</span>
            </div>
            <div className="nl-total"><b>{total}</b> cabeças no lote</div>
            {total > 0 && (
              <>
                <div className="nl-barra" role="img" aria-label={`${qtd("protocolo")} protocolo, ${qtd("prenha")} prenhas, ${qtd("refugo")} refugo`}>
                  {GRUPOS.map((g) => qtd(g.k) > 0 && <span key={g.k} style={{ width: (qtd(g.k) / total) * 100 + "%", background: g.cor }} />)}
                </div>
                <ul className="nl-legenda">
                  {GRUPOS.map((g) => (
                    <li key={g.k}><i style={{ background: g.cor }} />{g.nome}<b>{qtd(g.k)}</b></li>
                  ))}
                </ul>
              </>
            )}
            {p && (
              <ul className="nl-datas">
                {ETAPAS.map((e) => (
                  <li key={e.k} style={{ "--cor": e.cor }}>
                    <span>{e.nome} <em>{diaD({ categoria }, d.cfg, e.k)}</em></span>
                    <b>{diaSemana(p[e.k])} {curto(p[e.k])}</b>
                  </li>
                ))}
              </ul>
            )}
            {modo === "sem" && <p className="aviso">Sem data: o lote fica na fila esperando protocolo.</p>}
            <div className="nl-botoes">
              <button type="button" className="largo grande" onClick={enviar} disabled={!pode}>Criar {codigo}</button>
              <button type="button" className="fantasma largo" onClick={() => window.history.back()}>Cancelar</button>
            </div>
            {!qtd("protocolo") && <p className="aviso">Coloque pelo menos uma vaca na IATF.</p>}
          </div>
        </aside>
      </div>

      <div className="nl-barra-cel">
        <div><b>{qtd("protocolo")}</b> na IATF · {total} no lote</div>
        <button type="button" onClick={enviar} disabled={!pode}>Criar</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- ajustes */

function Ajustes({ d, salvar, eu, sair }) {
  const [fz, setFz] = useState(d.fazendas);
  const [cfg, setCfg] = useState(d.cfg);
  const [ok, setOk] = useState("");
  const campo = (i, chave, v) => setFz(fz.map((f, j) => (j === i ? { ...f, [chave]: v } : f)));

  return (
    <Pagina titulo="Ajustes" sub="Fazendas, dias do protocolo e acesso" estreita>
      <section className="cartao">
        <h2>Fazendas e sigla do lote</h2>
        {fz.map((f, i) => (
          <div className="dupla" key={f.id} style={{ marginBottom: 10 }}>
            <input aria-label="Nome da fazenda" value={f.nome} onChange={(e) => campo(i, "nome", e.target.value)} />
            <input aria-label="Sigla" value={f.sigla} onChange={(e) => campo(i, "sigla", e.target.value.toUpperCase())} />
          </div>
        ))}
        <p className="aviso">A sigla vira o código do lote: PA1, PA2, e assim por diante.</p>
      </section>

      <section className="cartao">
        <h2>Dias do protocolo</h2>
        {CATEGORIAS.map((c) => {
          const v = proto(cfg, c.k);
          const poe = (k, n) => setCfg({ ...cfg, [c.k]: { ...v, [k]: n } });
          return (
            <div key={c.k} style={{ marginBottom: 14 }}>
              <p className="rotulo-forte">{c.nome} · D0, D{v.retirada}, D{v.iatf}</p>
              <div className="dupla">
                <div className="campo">
                  <label htmlFor={"ret-" + c.k}>Retirada, dias após o protocolo</label>
                  <input id={"ret-" + c.k} type="number" value={v.retirada} onChange={(e) => poe("retirada", +e.target.value)} />
                </div>
                <div className="campo">
                  <label htmlFor={"ia-" + c.k}>Inseminação, dias após o protocolo</label>
                  <input id={"ia-" + c.k} type="number" value={v.iatf} onChange={(e) => poe("iatf", +e.target.value)} />
                </div>
              </div>
            </div>
          );
        })}
        <div className="dupla">
          <div className="campo" style={{ marginBottom: 0 }}>
            <label htmlFor="dg">Toque, dias após a inseminação</label>
            <input id="dg" type="number" value={cfg.dg} onChange={(e) => setCfg({ ...cfg, dg: +e.target.value })} />
          </div>
          <div className="campo" style={{ marginBottom: 0 }}>
            <label htmlFor="gest">Gestação, dias até o parto</label>
            <input id="gest" type="number" value={cfg.gestacao || 285} onChange={(e) => setCfg({ ...cfg, gestacao: +e.target.value })} />
          </div>
        </div>
      </section>

      <div className="botoes" style={{ marginBottom: 28 }}>
        <button type="button" onClick={() => { salvar({ ...d, fazendas: fz, cfg }); setOk("Ajustes salvos."); }}>Salvar ajustes</button>
        {ok && <span className="ok-texto">{ok}</span>}
      </div>

      {!eu.offline && <TrocarSenha />}
      {eu.admin && <Usuarios eu={eu} />}

      <section className="cartao">
        <h2>Sessão</h2>
        <p className="hist">Você entrou como <strong>{eu.nome || "—"}</strong>{eu.usuario ? ` (${eu.usuario})` : ""}.</p>
        <button type="button" className="fantasma" onClick={sair}><Icone n="sair" t={18} />Sair</button>
      </section>
    </Pagina>
  );
}

function TrocarSenha() {
  const [atual, setAtual] = useState("");
  const [nova, setNova] = useState("");
  const [msg, setMsg] = useState(null);

  const enviar = async (e) => {
    e.preventDefault();
    try {
      const r = await api.senha(atual, nova);
      if (r.ok) { setMsg({ ok: true, t: "Senha trocada." }); setAtual(""); setNova(""); }
      else setMsg({ ok: false, t: (r.j && r.j.erro) || "Não deu para trocar." });
    } catch {
      setMsg({ ok: false, t: "Sem internet agora." });
    }
  };

  return (
    <section className="cartao">
      <h2>Sua senha</h2>
      <form onSubmit={enviar}>
        <div className="dupla">
          <div className="campo">
            <label htmlFor="s-atual">Senha atual</label>
            <input id="s-atual" type="password" autoComplete="current-password" value={atual} onChange={(e) => setAtual(e.target.value)} required />
          </div>
          <div className="campo">
            <label htmlFor="s-nova">Senha nova</label>
            <input id="s-nova" type="password" autoComplete="new-password" minLength={6} value={nova} onChange={(e) => setNova(e.target.value)} required />
          </div>
        </div>
        <div className="botoes">
          <button type="submit">Trocar senha</button>
          {msg && <span className={msg.ok ? "ok-texto" : "erro-texto"}>{msg.t}</span>}
        </div>
      </form>
    </section>
  );
}

function Usuarios({ eu }) {
  const [lista, setLista] = useState([]);
  const [novo, setNovo] = useState({ nome: "", usuario: "", senha: "", admin: false });
  const [msg, setMsg] = useState(null);

  const carregar = async () => {
    try { const r = await api.usuarios(); if (r.ok) setLista(r.j); } catch { /* sem internet */ }
  };
  useEffect(() => { carregar(); }, []);

  const criar = async (e) => {
    e.preventDefault();
    try {
      const r = await api.criarUsuario(novo);
      if (r.ok) { setNovo({ nome: "", usuario: "", senha: "", admin: false }); setMsg({ ok: true, t: "Acesso criado." }); carregar(); }
      else setMsg({ ok: false, t: (r.j && r.j.erro) || "Não deu para criar." });
    } catch { setMsg({ ok: false, t: "Sem internet agora." }); }
  };
  const apagar = async (u) => {
    if (!window.confirm(`Tirar o acesso de ${u.nome}?`)) return;
    try { await api.apagarUsuario(u.id); carregar(); } catch { /* sem internet */ }
  };

  return (
    <section className="cartao">
      <h2>Quem tem acesso</h2>
      {lista.map((u) => (
        <div className="linha-lista" key={u.id}>
          <span className="linha-nome">{u.nome}</span>
          <span className="linha-info">{u.usuario}{u.admin ? " · administrador" : ""}</span>
          {u.usuario !== eu.usuario && (
            <button type="button" className="fantasma mini perigo" onClick={() => apagar(u)}>Tirar acesso</button>
          )}
        </div>
      ))}
      <form onSubmit={criar} style={{ marginTop: 16 }}>
        <p className="rotulo-forte">Dar acesso para mais alguém</p>
        <div className="dupla">
          <div className="campo">
            <label htmlFor="u-nome">Nome</label>
            <input id="u-nome" value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} placeholder="ex.: João vaqueiro" required />
          </div>
          <div className="campo">
            <label htmlFor="u-usuario">Usuário para entrar</label>
            <input id="u-usuario" autoCapitalize="none" value={novo.usuario} onChange={(e) => setNovo({ ...novo, usuario: e.target.value })} placeholder="ex.: joao" required />
          </div>
        </div>
        <div className="dupla">
          <div className="campo">
            <label htmlFor="u-senha">Senha</label>
            <input id="u-senha" type="text" minLength={6} value={novo.senha} onChange={(e) => setNovo({ ...novo, senha: e.target.value })} required />
          </div>
          <label className="marcador">
            <input type="checkbox" checked={novo.admin} onChange={(e) => setNovo({ ...novo, admin: e.target.checked })} />
            Também pode dar acesso a outras pessoas
          </label>
        </div>
        <div className="botoes">
          <button type="submit">Criar acesso</button>
          {msg && <span className={msg.ok ? "ok-texto" : "erro-texto"}>{msg.t}</span>}
        </div>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------- mais */

function Mais({ sair, eu }) {
  return (
    <Pagina titulo="Mais" sub={eu.nome ? `Entrou como ${eu.nome}` : ""} estreita>
      <div className="menu-lista">
        {NAV.slice(4).map((n) => (
          <a key={n.h} href={n.h} className="menu-item">
            <Icone n={n.ic} t={22} />
            <span>{n.nome}</span>
            <Icone n="seta" t={18} />
          </a>
        ))}
        <button type="button" className="menu-item" onClick={sair}>
          <Icone n="sair" t={22} />
          <span>Sair</span>
        </button>
      </div>
    </Pagina>
  );
}

/* ---------------------------------------------------------------- animais */

function Animais({ d, faz, mudarLote, trocarNumero }) {
  const [fz, setFz] = useState("todas");
  const [loteId, setLoteId] = useState("todos");
  const [sit, setSit] = useState("todas");
  const [touro, setTouro] = useState("todos");
  const [busca, setBusca] = useState("");
  const [ordem, setOrdem] = useState("num");
  const [sel, setSel] = useState(null);

  const linhas = useMemo(() => {
    const r = [];
    d.lotes.forEach((l) => {
      if (fz !== "todas" && l.fazendaId !== fz) return;
      if (loteId !== "todos" && l.id !== loteId) return;
      l.animais.forEach((a) => {
        const t = (a.touro || l.touro || "").trim();
        if (sit !== "todas" && (a.s || "") !== sit) return;
        if (touro !== "todos" && t !== touro) return;
        const q = busca.trim().toLowerCase();
        if (q && !String(a.n).toLowerCase().includes(q) && !String(a.numeroAntigo || "").toLowerCase().includes(q)) return;
        r.push({
          a, l, touro: t,
          entrou: entradaDe(a, l),
          ia: dataIAde(a, l),
          parto: partoDe(a, l, d.cfg),
        });
      });
    });
    const num = (x) => {
      const v = parseInt(String(x.a.n).replace(/\D/g, ""), 10);
      return isNaN(v) ? Infinity : v;
    };
    const ord = {
      num: (x, y) => num(x) - num(y) || String(x.a.n).localeCompare(String(y.a.n)),
      numDesc: (x, y) => num(y) - num(x),
      lote: (x, y) => x.l.codigo.localeCompare(y.l.codigo) || num(x) - num(y),
      entrada: (x, y) => String(y.entrou || "").localeCompare(String(x.entrou || "")),
      parto: (x, y) => String(x.parto || "9999").localeCompare(String(y.parto || "9999")),
      touro: (x, y) => x.touro.localeCompare(y.touro) || num(x) - num(y),
    };
    return r.sort(ord[ordem] || ord.num);
  }, [d, fz, loteId, sit, touro, busca, ordem]);

  const lotesFiltro = d.lotes.filter((l) => fz === "todas" || l.fazendaId === fz);
  const touros = [...new Set(d.lotes.flatMap((l) => l.animais.map((a) => (a.touro || l.touro || "").trim())).filter(Boolean))].sort();
  const total = d.lotes.reduce((a, l) => a + l.animais.length, 0);

  const excluir = (x) => {
    mudarLote(x.l.id, (l) => ({ ...l, animais: l.animais.filter((y) => y.n !== x.a.n) }));
    setSel(null);
  };

  return (
    <Pagina titulo="Animais" sub={`${linhas.length} de ${total} lançados`}>
      <section className="cartao filtros">
        <div className="campo busca">
          <label htmlFor="busca">Procurar número</label>
          <input id="busca" type="search" inputMode="text" autoComplete="off" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="ex.: 505 ou A12" />
        </div>
        <div className="campo">
          <label htmlFor="f-faz">Fazenda</label>
          <select id="f-faz" value={fz} onChange={(e) => { setFz(e.target.value); setLoteId("todos"); }}>
            <option value="todas">Todas</option>
            {d.fazendas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="f-lote">Lote</label>
          <select id="f-lote" value={loteId} onChange={(e) => setLoteId(e.target.value)}>
            <option value="todos">Todos</option>
            {lotesFiltro.map((l) => <option key={l.id} value={l.id}>{l.codigo}</option>)}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="f-sit">Situação</label>
          <select id="f-sit" value={sit} onChange={(e) => setSit(e.target.value)}>
            <option value="todas">Todas</option>
            <option value="">Sem resultado</option>
            <option value="prenha">Prenhas</option>
            <option value="vazia">Vazias</option>
            <option value="fora">Fora do lote</option>
          </select>
        </div>
        <div className="campo">
          <label htmlFor="f-touro">Touro</label>
          <select id="f-touro" value={touro} onChange={(e) => setTouro(e.target.value)}>
            <option value="todos">Todos</option>
            {touros.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="campo">
          <label htmlFor="f-ordem">Ordenar por</label>
          <select id="f-ordem" value={ordem} onChange={(e) => setOrdem(e.target.value)}>
            <option value="num">Número, do menor para o maior</option>
            <option value="numDesc">Número, do maior para o menor</option>
            <option value="lote">Lote</option>
            <option value="entrada">Entrada mais recente</option>
            <option value="parto">Parto mais próximo</option>
            <option value="touro">Touro</option>
          </select>
        </div>
      </section>

      <section className="cartao lista-animais">
        {linhas.length === 0 && <p className="vazio">Nenhum animal com esses filtros.</p>}
        {linhas.map((x) => {
          const id = x.l.id + ":" + x.a.n;
          const aberta = sel === id;
          return (
            <div className={"item-animal" + (aberta ? " aberto" : "")} key={id}>
              <button type="button" className="item-animal-topo" onClick={() => setSel(aberta ? null : id)} aria-expanded={aberta}>
                <span className="item-num">{x.a.n}</span>
                <span className="item-lote">{x.l.codigo} · {faz(x.l.fazendaId).nome}</span>
                {!ehPrenhas(x.l) && grupoDe(x.a) !== "protocolo"
                  ? <span className={"situacao " + (grupoDe(x.a) === "prenha" ? "prenha" : "sem")}>{grupoInfo(grupoDe(x.a)).uma}</span>
                  : <span className={"situacao " + (x.a.s || "sem")}>{SITUACAO[x.a.s || ""]}</span>}
              </button>
              <p className="hist">
                entrou {x.entrou ? longo(x.entrou) : "sem data"}
                {x.l.pasto ? ` · ${x.l.pasto}` : ""}
                {x.ia ? ` · inseminada ${curto(x.ia)}` : ""}
                {x.touro ? ` · ${x.touro}` : ""}
                {x.parto ? ` · parto ${longo(x.parto)}` : ""}
              </p>
              {aberta && (
                <div className="ficha">
                  {ficha(x.a.n, d).map((h, j) => (
                    <p key={j} className="hist ficha-linha"><LinhaFicha h={h} cfg={d.cfg} /></p>
                  ))}
                  <div className="botoes">
                    <a className="botao fantasma mini" href={"#/lote/" + x.l.id}>Abrir o {x.l.codigo}</a>
                    <button type="button" className="fantasma mini perigo" onClick={() => excluir(x)}>
                      Excluir do {x.l.codigo}
                    </button>
                  </div>
                  <TrocaNumero key={id} d={d} loteId={x.l.id} numero={x.a.n} trocar={trocarNumero}
                    depois={(n) => setSel(x.l.id + ":" + n)} />
                  {x.a.numeroAntigo && <p className="aviso">Número antigo: {x.a.numeroAntigo}</p>}
                  {x.a.obs && <p className="hist"><b>Observações:</b> {x.a.obs}</p>}
                </div>
              )}
            </div>
          );
        })}
      </section>
    </Pagina>
  );
}

/* ---------------------------------------------------------------- manejo  */

function Manejo({ d, faz, mudarLote, abrirCurral }) {
  const [ondeId, setOndeId] = useState("todas");
  const [aberto, setAberto] = useState(null);
  const [f, setF] = useState({});
  const [rel, setRel] = useState(null);
  const [verFeitos, setVerFeitos] = useState(false);
  const [juntos, setJuntos] = useState(null); // ids marcados para o curral com vários lotes
  const lotes = (ondeId === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === ondeId)).filter((l) => !ehPrenhas(l));
  const paraCurral = lotes.filter((l) => l.animais.length > 0 && !l.apartadoEm);

  const pendentes = lotes
    .map((l) => {
      const e = proximaEtapa(l);
      if (!e) return null;
      const p = previsoes(l, d.cfg);
      return { l, e, data: p[e.k] };
    })
    .filter((x) => x && x.data)
    .sort((a, b) => a.data.localeCompare(b.data));

  const semManejo = [];
  lotes.forEach((l) =>
    ETAPAS.forEach((e) => {
      if (l.datas[e.k].feito && !(l.manejos || {})[e.k]) semManejo.push({ l, e, data: l.datas[e.k].feito, feita: true });
    })
  );
  semManejo.sort((a, b) => b.data.localeCompare(a.data));

  const feitos = [];
  lotes.forEach((l) =>
    Object.entries(l.manejos || {}).forEach(([k, m]) => feitos.push({ l, k, m }))
  );
  feitos.sort((a, b) => b.m.data.localeCompare(a.m.data));

  const totalAnimais = feitos.reduce((a, x) => a + (Number(x.m.qtd) || 0), 0);
  const tempos = feitos.map((x) => minutos(x.m.inicio, x.m.fim)).filter(Boolean);
  const totalMin = tempos.reduce((a, b) => a + b, 0);

  const abrir = (x) => {
    setAberto(aberto === x.l.id + x.e.k ? null : x.l.id + x.e.k);
    setF({
      data: x.feita ? x.data : x.data < hojeISO() ? hojeISO() : x.data,
      inicio: "", fim: "", de: x.l.pasto || "", para: "", qtd: String(cab(x.l)), obs: "",
    });
  };

  const gravar = (x) => {
    const k = x.e.k;
    mudarLote(x.l.id, (l) => ({
      ...l,
      manejos: { ...(l.manejos || {}), [k]: { ...f, qtd: Number(f.qtd) || 0 } },
      pasto: f.para.trim() || l.pasto,
      movs: f.para.trim() ? [...(l.movs || []), { data: f.data, pasto: f.para.trim() }] : (l.movs || []),
      datas: { ...l.datas, [k]: { ...l.datas[k], feito: l.datas[k].feito || f.data } },
    }));
    setAberto(null);
  };

  const campo = (nome, chave, tipo) => (
    <div className="campo">
      <label htmlFor={"m-" + chave}>{nome}</label>
      <input id={"m-" + chave} type={tipo || "text"} value={f[chave] || ""} onChange={(e) => setF({ ...f, [chave]: e.target.value })} />
    </div>
  );

  return (
    <Pagina
      titulo="Manejo"
      sub="Horário, de onde veio, pra onde foi e quantos passaram"
      acoes={<>
        <button type="button" onClick={() => ir("#/relatorio-toque")}><Icone n="grafico" t={18} />Relatório do toque</button>
        <button type="button" className="fantasma" onClick={() => setRel({ tudo: true })}>Relatório dos manejos</button>
      </>}
    >
      <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />

      <section className="cartao" style={{ marginTop: 14 }}>
        <div className="cartao-topo">
          <h2>Conferir vários lotes juntos</h2>
          {!juntos && <button type="button" className="fantasma mini" onClick={() => setJuntos([])}><Icone n="curral" t={16} />Escolher lotes</button>}
        </div>
        <p className="aviso" style={{ marginTop: 0 }}>
          Para quando dois ou mais lotes passam no mesmo manejo. Ex.: toque em dois lotes no mesmo dia, depois apartar
          as prenhas num lote e as vazias em outro.
        </p>
        {juntos && (
          <>
            <div className="escolha-lotes">
              {paraCurral.map((l) => (
                <label key={l.id} className="marcador">
                  <input type="checkbox" checked={juntos.includes(l.id)}
                    onChange={(e) => setJuntos(e.target.checked ? [...juntos, l.id] : juntos.filter((x) => x !== l.id))} />
                  <span><b>{l.codigo}</b> · {faz(l.fazendaId).nome} · {cab(l)} animais{proximaEtapa(l) ? ` · próximo: ${proximaEtapa(l).nome.toLowerCase()}` : ""}</span>
                </label>
              ))}
            </div>
            <div className="botoes">
              <button type="button" disabled={juntos.length < 1} onClick={() => { abrirCurral(juntos); setJuntos(null); }}>
                Abrir o curral com {juntos.length} {juntos.length === 1 ? "lote" : "lotes"}
              </button>
              <button type="button" className="fantasma" onClick={() => setJuntos(null)}>Cancelar</button>
            </div>
          </>
        )}
      </section>

      <div className="colunas">
        {[["Para fazer", pendentes], ["Faltou lançar o manejo", semManejo]].map(([titulo, lista]) => (
          <div className="coluna" key={titulo}>
            <section className="cartao">
              <h2>{titulo} <span className="contador">{lista.length}</span></h2>
              {lista.length === 0 && (
                <p className="vazio">
                  {titulo === "Para fazer" ? "Nenhum manejo marcado por aqui." : "Toda etapa feita já tem manejo lançado."}
                </p>
              )}
              {lista.map((x) => {
                const dias = emDias(x.data);
                const chave = x.l.id + x.e.k;
                return (
                  <div className="item-manejo" key={chave} style={{ "--cor": x.e.cor }}>
                    <div className="item-manejo-topo">
                      <span className="item-manejo-nome">
                        {x.e.verbo} <b>{x.l.codigo}</b> <span className="dlabel">{diaD(x.l, d.cfg, x.e.k)}</span>
                        <span className="item-manejo-loc">
                          {faz(x.l.fazendaId).nome}, {x.l.pasto || "sem local"}, {cab(x.l)} animais
                          {semNumeros(x.l) && <span className="alerta-texto">, faltam {x.l.cabecas} números</span>}
                        </span>
                      </span>
                      <span className={"quando" + (!x.feita && dias < 0 ? " atraso" : !x.feita && dias === 0 ? " hoje" : "")}>{curto(x.data)}</span>
                    </div>
                    <button type="button" className="fantasma mini" onClick={() => abrir(x)}>
                      {aberto === chave ? "Fechar" : "Lançar manejo"}
                    </button>

                    {aberto === chave && (
                      <div className="form-manejo">
                        {campo("Dia", "data", "date")}
                        <div className="dupla">
                          {campo("Começou", "inicio", "time")}
                          {campo("Terminou", "fim", "time")}
                        </div>
                        <div className="dupla">
                          {campo("Veio de", "de")}
                          {campo("Foi para", "para")}
                        </div>
                        {campo("Quantos passaram", "qtd")}
                        {campo("Observação", "obs")}
                        {minutos(f.inicio, f.fim) && (
                          <p className="hist">
                            {duracao(minutos(f.inicio, f.fim))} de trabalho
                            {ritmo(Number(f.qtd), minutos(f.inicio, f.fim)) &&
                              `, ${ritmo(Number(f.qtd), minutos(f.inicio, f.fim))} animais por hora`}
                          </p>
                        )}
                        <button type="button" onClick={() => gravar(x)}>Salvar manejo</button>
                        <p className="aviso">Salvar guarda o horário, muda o lote de local e marca a etapa como feita.</p>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          </div>
        ))}
      </div>

      <section className="cartao">
        <button type="button" className="dobra" onClick={() => setVerFeitos(!verFeitos)} aria-expanded={verFeitos}>
          <span>Já feitos <span className="contador">{feitos.length}</span></span>
          <span className="seta">{verFeitos ? "fechar" : "abrir"}</span>
        </button>
        {feitos.length === 0 && verFeitos && <p className="vazio">Os manejos lançados ficam registrados aqui.</p>}
        {feitos.length > 0 && (
          <p className="hist">
            {feitos.length} manejos, {totalAnimais} animais passados, {duracao(totalMin)} de curral no total
            {ritmo(totalAnimais, totalMin) && `, média de ${ritmo(totalAnimais, totalMin)} animais por hora`}.
          </p>
        )}
        {verFeitos && feitos.map((x, i) => {
          const t = minutos(x.m.inicio, x.m.fim);
          const et = ETAPAS.find((e) => e.k === x.k);
          return (
            <div className="item-manejo" key={i} style={{ "--cor": et ? et.cor : "var(--tinta-3)" }}>
              <div className="item-manejo-topo">
                <span className="item-manejo-nome">
                  {et ? et.nome : x.k} <b>{x.l.codigo}</b>
                  <span className="item-manejo-loc">{faz(x.l.fazendaId).nome}</span>
                </span>
                <span className="quando">{curto(x.m.data)}</span>
              </div>
              <p className="hist">
                {x.m.inicio && x.m.fim ? `${x.m.inicio} às ${x.m.fim}, ${duracao(t)}` : "sem horário"}
                {x.m.qtd ? `, ${x.m.qtd} animais` : ""}
                {ritmo(Number(x.m.qtd), t) ? `, ${ritmo(Number(x.m.qtd), t)} por hora` : ""}
                {(x.m.de || x.m.para) && (
                  <>
                    <br />
                    {x.m.de || "sem origem"} para {x.m.para || "o mesmo lugar"}
                  </>
                )}
                {x.m.obs && <><br />{x.m.obs}</>}
              </p>
              <button type="button" className="fantasma mini" onClick={() => setRel({ loteId: x.l.id, k: x.k })}>Relatório deste</button>
            </div>
          );
        })}
      </section>

      {rel && (
        <RelatorioManejo
          d={d} faz={faz} lotes={lotes}
          so={rel.tudo ? null : rel}
          fechar={() => setRel(null)}
        />
      )}
    </Pagina>
  );
}

/* ------------------------------------------------------ relatório manejo  */

function Copiar({ texto, nomeArquivo }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="botoes" style={{ marginTop: 12 }}>
      <button type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(texto); setOk(true); setTimeout(() => setOk(false), 2000); } catch { /* copia na mão */ }
      }}>
        {ok ? <><Icone n="check" t={18} />Copiado</> : "Copiar"}
      </button>
      {nomeArquivo && (
        <button type="button" className="fantasma" onClick={() => {
          try {
            const b = new Blob([texto], { type: "text/plain;charset=utf-8" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(b);
            a.download = nomeArquivo;
            a.click();
          } catch { /* fica o texto na tela */ }
        }}>Baixar</button>
      )}
      <a className="botao fantasma" href={"https://wa.me/?text=" + encodeURIComponent(texto)} target="_blank" rel="noreferrer">
        Mandar no WhatsApp
      </a>
    </div>
  );
}

function RelatorioManejo({ d, faz, lotes, so, fechar }) {
  const [periodo, setPeriodo] = useState(so ? "tudo" : "30");

  useEffect(() => {
    const esc = (e) => e.key === "Escape" && fechar();
    window.addEventListener("keydown", esc);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", esc); document.body.style.overflow = ""; };
  }, [fechar]);

  const itens = useMemo(() => {
    const r = [];
    lotes.forEach((l) =>
      Object.entries(l.manejos || {}).forEach(([k, m]) => {
        if (so && !(so.loteId === l.id && so.k === k)) return;
        if (periodo !== "tudo" && emDias(m.data) < -Number(periodo)) return;
        r.push({ l, k, m });
      })
    );
    return r.sort((a, b) => a.m.data.localeCompare(b.m.data));
  }, [lotes, periodo, so]);

  const texto = useMemo(() => {
    const totalAn = itens.reduce((a, x) => a + (Number(x.m.qtd) || 0), 0);
    const totalMin = itens.map((x) => minutos(x.m.inicio, x.m.fim)).filter(Boolean).reduce((a, b) => a + b, 0);

    let t = "";
    if (so) {
      t += `*RELATÓRIO DE MANEJO*\n`;
    } else {
      t += `*RELATÓRIO DE MANEJOS*\n`;
      t += `_${periodo === "tudo" ? "Tudo o que está lançado" : "Últimos " + periodo + " dias"} · emitido ${curto(hojeISO())}_\n`;
      t += `\n${itens.length} manejos · ${totalAn} animais · ${duracao(totalMin) || "sem horário"}`;
      t += ritmo(totalAn, totalMin) ? ` · ${ritmo(totalAn, totalMin)}/hora\n` : "\n";
    }

    itens.forEach((x) => {
      const et = ETAPAS.find((e) => e.k === x.k);
      const tm = minutos(x.m.inicio, x.m.fim);
      const conf = (x.l.conf || {})[x.k];
      t += `\n*${(et ? et.nome : x.k).toUpperCase()} ${diaD(x.l, d.cfg, x.k)} — ${x.l.codigo}*\n`;
      t += `_${faz(x.l.fazendaId).nome} · ${catDe(x.l) === "novilha" ? "novilhas" : "vacas"} · ${diaSemana(x.m.data)} ${longo(x.m.data)}_\n`;
      if (x.m.inicio && x.m.fim) t += `⏱️ ${x.m.inicio} às ${x.m.fim} (${duracao(tm)})\n`;
      t += `🐄 ${x.m.qtd || 0} de ${cab(x.l)} do lote`;
      t += ritmo(Number(x.m.qtd), tm) ? ` · ${ritmo(Number(x.m.qtd), tm)}/hora\n` : `\n`;
      if (x.m.de || x.m.para) t += `📍 ${x.m.de || "sem origem"} ➜ ${x.m.para || "mesmo lugar"}\n`;
      if (x.l.touro && x.k === "iatf") t += `🐂 ${x.l.touro}\n`;
      if (conf) {
        t += `✅ ${conf.presentes.length} conferidas de ${conf.total}\n`;
        if (conf.ausentes.length) t += `⚠️ não passaram: ${conf.ausentes.join(", ")}\n`;
      }
      if (x.k === "dg") {
        const r = resultado(x.l);
        if (r.avaliadas) t += `📊 ${r.prenhas} prenhas · ${r.vazias} vazias · ${taxa(r.prenhas, r.avaliadas)}%\n`;
      }
      if (x.m.obs) t += `📝 ${x.m.obs}\n`;

      const px = proximaEtapa(x.l);
      const pv = px ? previsoes(x.l, d.cfg)[px.k] : null;
      if (px && pv) {
        const dd = entreDias(x.m.data, pv);
        const qdo = dd === 0 ? "no mesmo dia" : dd === 1 ? "no dia seguinte" : dd > 1 ? `daqui ${dd} dias` : `atrasado desde ${curto(pv)}`;
        t += `\n➡️ *Próximo: ${px.nome} ${diaD(x.l, d.cfg, px.k)}* ${qdo}`;
        t += dd >= 0 ? ` (${diaSemana(pv)} ${curto(pv)})\n` : `\n`;
        if (x.m.inicio) {
          t += `🕐 começa ${x.m.inicio}, mesmo horário deste`;
          t += tm ? `, previsto ${duracao(tm)} de serviço\n` : `\n`;
        }
        t += `📍 sai de ${x.m.para || x.l.pasto || "onde está"}\n`;
      }
    });
    if (!itens.length) t += "\nNenhum manejo lançado neste período.\n";
    return t.trim();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itens, periodo, so]);

  return (
    <div className="folha-fundo" onClick={fechar}>
      <div className="folha" role="dialog" aria-modal="true" aria-label="Relatório" onClick={(e) => e.stopPropagation()}>
        <div className="folha-topo">
          <div>
            <h2>Relatório</h2>
            <p className="sub">Pronto para copiar, mandar no grupo ou guardar</p>
          </div>
          <button type="button" className="fantasma mini" onClick={fechar}>Fechar</button>
        </div>

        {!so && (
          <Abas itens={[{ id: "30", nome: "30 dias" }, { id: "90", nome: "90 dias" }, { id: "tudo", nome: "Tudo" }]}
            valor={periodo} mudar={setPeriodo} />
        )}

        <div className="resumo">{texto}</div>
        <Copiar texto={texto} nomeArquivo="relatorio-manejo.txt" />
      </div>
    </div>
  );
}

/* -------------------------------------------------------- resumo semanal  */

function Resumo({ d, faz }) {
  const [ondeId, setOndeId] = useState("todas");
  const [dias, setDias] = useState(7);
  const lotes = ondeId === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === ondeId);

  const texto = useMemo(() => {
    const pend = lotes
      .map((l) => {
        const e = proximaEtapa(l);
        if (!e) return null;
        const p = previsoes(l, d.cfg);
        if (!p[e.k]) return null;
        return { l, e, data: p[e.k], dias: emDias(p[e.k]) };
      })
      .filter(Boolean)
      .filter((x) => x.dias <= dias)
      .sort((a, b) => a.data.localeCompare(b.data));

    const onde = ondeId === "todas" ? "Todas as fazendas" : faz(ondeId).nome;
    const ultimo = (l) => {
      const ms = Object.values(l.manejos || {});
      if (!ms.length) return null;
      const m = ms[ms.length - 1];
      const t = minutos(m.inicio, m.fim);
      return t ? `${m.qtd} em ${duracao(t)}` : null;
    };
    const linha = (x) => {
      const u = ultimo(x.l);
      return `• ${x.e.verbo} *${x.l.codigo}* (${diaD(x.l, d.cfg, x.e.k)}) — ${cab(x.l)} ${catDe(x.l) === "novilha" ? "novilhas" : "vacas"}, ${x.l.pasto || "sem local"}` +
        (semNumeros(x.l) ? `\n   _faltam lançar ${x.l.cabecas} números_` : "") +
        (u ? `\n   _passado: ${u}_` : "");
    };

    let t = `*MANEJO DOS PRÓXIMOS ${dias} DIAS*\n_${onde} · ${curto(hojeISO())}_\n`;

    const atrasadas = pend.filter((x) => x.dias < 0);
    if (atrasadas.length) {
      t += `\n⚠️ *ATRASADO*\n` + atrasadas.map((x) => `${linha(x)}\n   _era ${curto(x.data)}_`).join("\n") + "\n";
    }
    const porDia = {};
    pend.filter((x) => x.dias >= 0).forEach((x) => { (porDia[x.data] = porDia[x.data] || []).push(x); });
    Object.keys(porDia).sort().forEach((dt) => {
      t += `\n*${diaSemana(dt)} ${curto(dt)}*${emDias(dt) === 0 ? " (hoje)" : ""}\n`;
      t += porDia[dt].map(linha).join("\n") + "\n";
    });
    if (!pend.length) t += `\nNada marcado para este período.\n`;

    const prox = partos(lotes, d.cfg).filter((x) => emDias(x.data) >= 0 && emDias(x.data) <= 30);
    if (prox.length) t += `\n🐄 Partos previstos em 30 dias: ${prox.length} vacas\n`;
    return t.trim();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lotes, dias, ondeId, d]);

  return (
    <Pagina titulo="Resumo pro grupo" sub="Pronto para colar no WhatsApp do vaqueiro e do inseminador" estreita>
      <div className="filtros-linha">
        <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />
        <Abas itens={[7, 15, 30].map((n) => ({ id: n, nome: n + " dias" }))} valor={dias} mudar={setDias} />
      </div>
      <div className="resumo">{texto}</div>
      <Copiar texto={texto} />
      <p className="aviso">Se o Copiar não funcionar no seu aparelho, segure o dedo no texto acima e copie na mão.</p>
    </Pagina>
  );
}

/* --------------------------------------------------------------- índices */

function Barra({ valor }) {
  return (
    <div className="barra" role="img" aria-label={`${valor}%`}>
      <span style={{ width: Math.max(0, Math.min(100, valor)) + "%" }} />
    </div>
  );
}

function Indice({ nome, info, valor, cor, children }) {
  return (
    <div className="indice">
      <div className="indice-topo">
        <span className="indice-nome">{nome} {info && <span className="indice-info">{info}</span>}</span>
        <span className="indice-taxa" style={cor ? { color: cor } : null}>{valor}</span>
      </div>
      {children}
    </div>
  );
}

function Indices({ d, faz }) {
  const [ondeId, setOndeId] = useState("todas");
  const daFazenda = ondeId === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === ondeId);
  /* lotes de prenhas ficam fora das taxas (as vacas já contaram no lote de origem) */
  const lotes = lotesIATF(daFazenda);

  const geral = lotes.reduce(
    (a, l) => {
      const r = resultado(l);
      return {
        animais: a.animais + cab(l),
        prenhas: a.prenhas + r.prenhas,
        vazias: a.vazias + r.vazias,
        avaliadas: a.avaliadas + r.avaliadas,
      };
    },
    { animais: 0, prenhas: 0, vazias: 0, avaliadas: 0 }
  );
  const txGeral = taxa(geral.prenhas, geral.avaliadas);

  const touros = {};
  lotes.forEach((l) =>
    l.animais.forEach((a) => {
      const t = (a.touro || l.touro || "").trim();
      if (!t || (a.s !== "prenha" && a.s !== "vazia")) return;
      touros[t] = touros[t] || { pr: 0, av: 0 };
      touros[t].av++;
      if (a.s === "prenha") touros[t].pr++;
    })
  );
  const listaTouros = Object.entries(touros).sort((a, b) => b[1].av - a[1].av);

  return (
    <Pagina titulo="Índices" sub="Taxa de prenhez sobre as vacas já avaliadas no toque">
      <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />

      <section className="cartao destaque-geral">
        {txGeral === null ? (
          <p className="vazio">Nenhum toque lançado ainda por aqui.</p>
        ) : (
          <>
            <p className="numero-rot">Prenhez geral</p>
            <div className="grande">{txGeral}%</div>
            <p className="hist">
              {geral.prenhas} prenhas de {geral.avaliadas} avaliadas, em {lotes.length} lotes.
              {geral.animais > geral.avaliadas && ` Ainda faltam ${geral.animais - geral.avaliadas} vacas para o toque.`}
            </p>
            <Barra valor={txGeral} />
          </>
        )}
      </section>

      <div className="colunas">
        <div className="coluna">
          <section className="cartao">
            <h2>Por lote</h2>
            {lotes.length === 0 && <p className="vazio">Nenhum lote nesta fazenda.</p>}
            {lotes.map((l) => {
              const r = resultado(l);
              const t = taxa(r.prenhas, r.avaliadas);
              return (
                <Indice key={l.id} nome={<a href={"#/lote/" + l.id}>{l.codigo}</a>} info={`${faz(l.fazendaId).nome}, ${cab(l)} animais`}
                  valor={t === null ? "sem toque" : t + "%"} cor={t === null ? "var(--tinta-3)" : null}>
                  {t !== null && (
                    <>
                      <Barra valor={t} />
                      <p className="hist">{r.prenhas} prenhas, {r.vazias} vazias{r.modo === "total" && ", lançado no total"}</p>
                    </>
                  )}
                </Indice>
              );
            })}
          </section>

          <section className="cartao">
            <h2>Por touro</h2>
            {listaTouros.length === 0 && (
              <p className="vazio">Aparece aqui quando você lançar o touro e o resultado do toque das vacas.</p>
            )}
            {listaTouros.map(([nome, v]) => {
              const t = taxa(v.pr, v.av);
              return (
                <Indice key={nome} nome={nome} info={`${v.av} vacas`} valor={t + "%"}>
                  <Barra valor={t} />
                </Indice>
              );
            })}
          </section>
        </div>

        <div className="coluna">
          <section className="cartao">
            <h2>Calendário de parto</h2>
            {(() => {
              const ps = partos(daFazenda, d.cfg);
              if (!ps.length) return <p className="vazio">Aparece aqui quando você lançar as prenhas do toque.</p>;
              const meses = {};
              ps.forEach((x) => {
                const k = x.data.slice(0, 7);
                meses[k] = (meses[k] || 0) + 1;
              });
              return (
                <>
                  <p className="hist">
                    {ps.length} vacas prenhas, parição de {longo(ps[0].data)} a {longo(ps[ps.length - 1].data)}.
                  </p>
                  {Object.entries(meses).sort().map(([k, v]) => (
                    <div className="mes" key={k}>
                      <span className="mes-nome">{nomeMes(k + "-01")}</span>
                      <span className="mes-n">{v} <small>vacas</small></span>
                    </div>
                  ))}
                </>
              );
            })()}
            <p className="aviso">Contado em {GEST(d.cfg)} dias a partir da inseminação de cada vaca.</p>
          </section>

          <section className="cartao">
            <h2>Por escore de condição</h2>
            {(() => {
              const g = {};
              lotes.forEach((l) => {
                if (!l.ecc) return;
                const r = resultado(l);
                if (!r.avaliadas) return;
                g[l.ecc] = g[l.ecc] || { pr: 0, av: 0, lotes: 0 };
                g[l.ecc].pr += r.prenhas;
                g[l.ecc].av += r.avaliadas;
                g[l.ecc].lotes++;
              });
              const lista = Object.entries(g).sort((a, b) => Number(a[0]) - Number(b[0]));
              if (!lista.length)
                return <p className="vazio">Lance o escore no protocolo do lote e a comparação aparece aqui.</p>;
              return lista.map(([e, v]) => {
                const t = taxa(v.pr, v.av);
                return (
                  <Indice key={e} nome={`Escore ${e}`} info={`${v.lotes} lotes, ${v.av} vacas`} valor={t + "%"}>
                    <Barra valor={t} />
                  </Indice>
                );
              });
            })()}
          </section>

          <section className="cartao">
            <h2>Repetidoras</h2>
            {(() => {
              const r = repetidoras(lotes);
              if (!r.length)
                return <p className="vazio">Nenhuma vaca deu vazia duas vezes. Aparece aqui quando acontecer.</p>;
              return (
                <>
                  <p className="hist">
                    {r.length} vacas falharam mais de uma vez. Vale olhar de perto antes de carregar por mais uma estação.
                  </p>
                  {r.map((x) => (
                    <Indice key={x.n} nome={`Vaca ${x.n}`} info={x.lotes.join(", ")} valor={`${x.vezes}x vazia`} cor="var(--ruim)" />
                  ))}
                </>
              );
            })()}
          </section>
        </div>
      </div>
    </Pagina>
  );
}

/* -------------------------------------------- ciclos de IATF  */

const STATUS_CICLO = {
  andamento: { nome: "em andamento", cls: "" },
  aguardando: { nome: "falta apartar as vazias", cls: "alerta" },
  concluido: { nome: "DG final feito", cls: "ok" },
};

function Ciclos({ d, faz, loteId }) {
  const [ondeId, setOndeId] = useState("todas");
  const [ver, setVer] = useState("todos");
  const { ciclos } = useMemo(() => montarCiclos(d.lotes), [d.lotes]);
  const foco = loteId ? ciclos.find((c) => c.lotes.some((l) => l.id === loteId)) : null;
  const daFazenda = ciclos.filter((c) => ondeId === "todas" || c.fazendaId === ondeId);
  const lista = (foco ? [foco] : daFazenda.filter((c) => ver === "todos" || (ver === "concluido" ? c.status === "concluido" : c.status !== "concluido")))
    .sort((a, b) => (b.inicio || "").localeCompare(a.inicio || "") || a.nome.localeCompare(b.nome));

  /* média dos ciclos fechados: quanto cada rodada pegou e a taxa final somada */
  const fechados = daFazenda.filter((c) => c.status === "concluido" && c.entraram > 0);
  const geral = { entraram: 0, prenhas: 0, rodadas: [] };
  fechados.forEach((c) => {
    geral.entraram += c.entraram;
    geral.prenhas += c.prenhas;
    c.rodadas.forEach((x) => {
      const g = (geral.rodadas[x.n - 1] = geral.rodadas[x.n - 1] || { n: x.n, prenhas: 0, avaliadas: 0 });
      g.prenhas += x.prenhas;
      g.avaliadas += x.avaliadas;
    });
  });
  const txGeral = taxa(geral.prenhas, geral.entraram);

  return (
    <Pagina titulo="Ciclos de IATF"
      sub="Cada ciclo começa na IATF 1. As vazias apartadas viram a IATF 2 e depois a IATF 3. No DG final, a taxa soma as prenhas de todas as rodadas sobre as vacas que entraram no ciclo.">
      {foco ? (
        <p><a className="link" href="#/ciclos">Ver todos os ciclos</a></p>
      ) : (
        <>
          <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />
          <section className="cartao destaque-geral">
            {txGeral === null ? (
              <p className="vazio">Quando um ciclo chegar no DG final, a taxa final somada aparece aqui.</p>
            ) : (
              <>
                <p className="numero-rot">Prenhez final dos ciclos fechados</p>
                <div className="grande">{txGeral}%</div>
                <p className="hist">{geral.prenhas} prenhas de {geral.entraram} vacas, em {fechados.length} {fechados.length === 1 ? "ciclo" : "ciclos"}.</p>
                <Barra valor={txGeral} />
                <div className="ci-medias">
                  {geral.rodadas.filter(Boolean).map((g) => (
                    <div key={g.n} style={{ "--cor": corRodada(g.n) }}>
                      <span>IATF {g.n}</span>
                      <b>{taxa(g.prenhas, g.avaliadas) ?? "—"}{g.avaliadas ? "%" : ""}</b>
                      <small>{g.prenhas} de {g.avaliadas}</small>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
          <Abas itens={[{ id: "todos", nome: "Todos" }, { id: "andamento", nome: "Em andamento" }, { id: "concluido", nome: "Fechados" }]} valor={ver} mudar={setVer} />
        </>
      )}

      {lista.length === 0 && <p className="vazio">Nenhum ciclo por aqui ainda.</p>}
      <div className="ci-lista">
        {lista.map((c) => <CartaoCiclo key={c.id} c={c} faz={faz} />)}
      </div>
    </Pagina>
  );
}

function CartaoCiclo({ c, faz }) {
  const st = STATUS_CICLO[c.status];
  const fechado = c.status === "concluido";
  const pct = (v) => (c.entraram ? (v / c.entraram) * 100 : 0);
  return (
    <section className="cartao ciclo">
      <div className="ci-topo">
        <div>
          <h2>{c.nome}</h2>
          <p className="hist">
            {faz(c.fazendaId).nome} · {c.categoria === "novilha" ? "Novilhas" : "Vacas"}
            {c.inicio && ` · começou ${longo(c.inicio)}`}{c.fim && ` · DG final ${longo(c.fim)}`}
          </p>
        </div>
        <span className={"etiqueta " + st.cls}>{st.nome}</span>
      </div>

      <div className="ci-final">
        <div className="ci-final-n">
          <b>{c.taxaFinal ?? "—"}{c.taxaFinal !== null && "%"}</b>
          <span>{fechado ? "prenhez final do ciclo" : "prenhez somada até agora"}</span>
        </div>
        <p>
          <b>{c.prenhas}</b> prenhas de <b>{c.entraram}</b> vacas no ciclo
          {fechado ? <>, <b>{c.vaziasFinais}</b> terminaram vazias.</> : c.pendentes ? `, ${c.pendentes} ainda esperando o toque.` : "."}
        </p>
      </div>

      {c.entraram > 0 && (
        <div className="ci-barra" aria-hidden="true">
          {c.rodadas.map((x) => x.prenhas > 0 && <i key={x.n} style={{ width: pct(x.prenhas) + "%", background: corRodada(x.n) }} />)}
          {c.pendentes > 0 && <i className="ci-pend" style={{ width: pct(c.pendentes) + "%" }} />}
        </div>
      )}

      <ol className="ci-rodadas">
        {c.rodadas.map((x) => (
          <li key={x.n} style={{ "--cor": corRodada(x.n) }}>
            <span className="ci-rot">IATF {x.n}</span>
            <span className="ci-lotes">{x.lotes.map((l, i) => <span key={l.id}>{i > 0 && " + "}<a className="link" href={"#/lote/" + l.id}>{l.codigo}</a></span>)}</span>
            <span className="ci-n">{x.protocoladas} vacas</span>
            {x.avaliadas > 0 ? (
              <span className="ci-res"><b>{x.prenhas}</b> prenhas · <b>{x.taxa}%</b></span>
            ) : (
              <span className="ci-res fraco">{(() => { const p = proximaEtapa(x.lotes[0]); return p ? `falta ${p.nome.toLowerCase()}` : "sem resultado"; })()}</span>
            )}
            {x.n > 1 && x.acumulada !== null && x.avaliadas > 0 && <span className="ci-acum">somando: {x.acumulada}%</span>}
          </li>
        ))}
        <li className={"ci-dg" + (fechado ? " feito" : "")}>
          <span className="ci-rot">DG final</span>
          {fechado ? (
            <span className="ci-res"><b>{c.prenhas}</b> de <b>{c.entraram}</b> · <b>{c.taxaFinal}%</b></span>
          ) : (
            <span className="ci-res fraco">
              {c.status === "aguardando" ? `as vazias ainda podem ir para a IATF ${c.proxima}` : "depois da última IATF"}
            </span>
          )}
        </li>
      </ol>

      {c.status === "aguardando" && (
        <div className="ci-acao">
          <a className="botao" href={"#/apartar/" + c.folhas.map((l) => l.id).join(",")}>
            <Icone n="separar" t={18} />Apartar as vazias para a IATF {c.proxima}
          </a>
          <span className="hist">Se não vai ter IATF {c.proxima}, aparte e escolha “Não apartar” nas vazias: o ciclo fecha.</span>
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------- projeção para protocolar  */

function Projecoes({ d, faz, salvar }) {
  const lista = [...(d.projecoes || [])].sort((a, b) => a.data.localeCompare(b.data));
  const [form, setForm] = useState(null);
  const novo = () => ({
    id: null, fazendaId: d.fazendas[0].id, descricao: "", categoria: "vaca",
    qtd: "", data: somaDias(hojeISO(), 30), pasto: "",
  });
  const campo = (k, v) => setForm({ ...form, [k]: v });

  const gravar = (e) => {
    e.preventDefault();
    const q = parseInt(form.qtd, 10) || 0;
    if (!q) return;
    const item = { ...form, id: form.id || String(Date.now()), qtd: q, descricao: form.descricao.trim(), pasto: form.pasto.trim() };
    salvar({ ...d, projecoes: [...(d.projecoes || []).filter((p) => p.id !== item.id), item] });
    setForm(null);
  };
  const apagar = (p) => {
    if (window.confirm(`Apagar a projeção de ${p.qtd} ${p.categoria === "novilha" ? "novilhas" : "vacas"}?`))
      salvar({ ...d, projecoes: (d.projecoes || []).filter((x) => x.id !== p.id) });
  };

  const total = lista.reduce((s, p) => s + p.qtd, 0);
  const em30 = lista.filter((p) => emDias(p.data) <= 30).reduce((s, p) => s + p.qtd, 0);

  /* remédio que vai faltar contando lotes em andamento e projeções */
  const est = estoqueDe(d);
  const nec = necessidade(d);
  const faltando = est.produtos
    .filter((p) => !p.arquivado)
    .map((p) => {
      const n = nec[p.id];
      if (!n) return null;
      const falta = n.lotes + n.projecoes - saldoDe(est, p.id);
      return falta > 0 ? `${fmtQtd(falta)} ${UNIDADES[p.unidade]} de ${p.nome.toLowerCase()}` : null;
    })
    .filter(Boolean);

  return (
    <section className="cartao projecoes">
      <div className="cartao-topo">
        <h2>Projeção para protocolar {lista.length > 0 && <span className="contador">{total} animais</span>}</h2>
        {!form && <button type="button" className="fantasma mini" onClick={() => setForm(novo())}><Icone n="mais" t={16} />Nova projeção</button>}
      </div>
      <p className="aviso" style={{ marginTop: 0 }}>
        Vacas que ainda não viraram lote, mas que você já sabe que vai protocolar. Ex.: 80 paridas apartadas, com bezerro novo, para mexer daqui a um mês.
      </p>

      {form && (
        <form className="form-projecao" onSubmit={gravar}>
          <div className="dupla">
            <div className="campo">
              <label htmlFor="pj-qtd">Quantos animais</label>
              <input id="pj-qtd" inputMode="numeric" value={form.qtd} onChange={(e) => campo("qtd", e.target.value)} placeholder="ex.: 80" required autoFocus />
            </div>
            <div className="campo">
              <label htmlFor="pj-data">Quando pretende protocolar</label>
              <input id="pj-data" type="date" value={form.data} onChange={(e) => campo("data", e.target.value)} required />
            </div>
          </div>
          <div className="campo">
            <label htmlFor="pj-desc">O que são</label>
            <input id="pj-desc" value={form.descricao} onChange={(e) => campo("descricao", e.target.value)} placeholder="ex.: vacas paridas apartadas, bezerro novo" />
          </div>
          <div className="dupla">
            <div className="campo">
              <label htmlFor="pj-faz">Fazenda</label>
              <select id="pj-faz" value={form.fazendaId} onChange={(e) => campo("fazendaId", e.target.value)}>
                {d.fazendas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
              </select>
            </div>
            <div className="campo">
              <label htmlFor="pj-pasto">Onde estão</label>
              <input id="pj-pasto" value={form.pasto} onChange={(e) => campo("pasto", e.target.value)} placeholder="opcional" />
            </div>
          </div>
          <div className="campo">
            <label>Categoria</label>
            <Abas itens={CATEGORIAS.map((c) => ({ id: c.k, nome: c.nome }))} valor={form.categoria} mudar={(v) => campo("categoria", v)} />
          </div>
          <div className="botoes">
            <button type="submit">{form.id ? "Salvar projeção" : "Adicionar projeção"}</button>
            <button type="button" className="fantasma" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      )}

      {lista.length === 0 && !form && <p className="vazio" style={{ marginTop: 10 }}>Nenhuma projeção ainda.</p>}
      {lista.map((p) => {
        const dias = emDias(p.data);
        return (
          <div className="projecao" key={p.id}>
            <span className="ag-dia" style={{ "--cor": "var(--e-d0)" }}>
              <b>{p.data.slice(8, 10)}</b>
              <small>{MES_C[Number(p.data.slice(5, 7)) - 1]}</small>
            </span>
            <div className="projecao-corpo">
              <span className="projecao-titulo">
                <b>{p.qtd} {p.categoria === "novilha" ? "novilhas" : "vacas"}</b>{p.descricao ? ` · ${p.descricao}` : ""}
              </span>
              <span className="ag-loc">{faz(p.fazendaId).nome}{p.pasto ? ` · ${p.pasto}` : ""} · <span className={dias < 0 ? "alerta-texto" : ""}>{quando(dias)}</span></span>
              <div className="botoes">
                <button type="button" className="mini" onClick={() => ir("#/novo/projecao/" + p.id)}>Virar lote</button>
                <button type="button" className="fantasma mini" onClick={() => setForm({ ...p, qtd: String(p.qtd) })}>Editar</button>
                <button type="button" className="fantasma mini perigo" onClick={() => apagar(p)}>Apagar</button>
              </div>
            </div>
          </div>
        );
      })}

      {lista.length > 0 && (
        <p className="hist">
          {em30} {em30 === 1 ? "animal" : "animais"} nos próximos 30 dias, {total} no total.
        </p>
      )}
      {faltando.length > 0 && (
        <p className="faixa-estoque">
          <Icone n="alerta" t={16} />
          <span>Para os lotes em andamento e as projeções, falta: {faltando.join(", ")}. <a className="link" href="#/estoque">Ver estoque</a></span>
        </p>
      )}
    </section>
  );
}

/* -------------------------------------------- estoque de medicamentos  */

const NOME_ETAPA = { d0: "Protocolo (D0)", retirada: "Retirada", iatf: "Inseminação" };

function Estoque({ d, salvar, eu }) {
  const est = estoqueDe(d);
  const nec = necessidade(d);
  const gravarEst = (novoEst) => salvar({ ...d, estoque: novoEst });
  const prod = (pid) => est.produtos.find((p) => p.id === pid) || { nome: "produto sem nome", unidade: "un" };
  /* produto tirado da lista fica arquivado: some das contas e dos lançamentos, mas o histórico fica */
  const ativos = est.produtos.filter((p) => !p.arquivado);
  const arquivados = est.produtos.filter((p) => p.arquivado);

  /* lançamento */
  const [tipo, setTipo] = useState("entrada");
  const [lanc, setLanc] = useState({ produtoId: ativos[0] ? ativos[0].id : "", qtd: "", data: hojeISO(), obs: "", fazendaId: d.fazendas[0].id });
  const [msg, setMsg] = useState("");
  const lancar = (e) => {
    e.preventDefault();
    const q = Number(String(lanc.qtd).replace(",", "."));
    if (!lanc.produtoId || isNaN(q) || (tipo !== "ajuste" && q <= 0)) return;
    let mov;
    if (tipo === "ajuste") {
      const dif = q - saldoDe(est, lanc.produtoId);
      if (!dif) { setMsg("O saldo já está certo."); return; }
      mov = { tipo: "ajuste", qtd: dif, obs: lanc.obs.trim() || `Contagem: ${fmtQtd(q)}` };
    } else {
      mov = { tipo, qtd: q, obs: lanc.obs.trim() };
    }
    gravarEst({ ...est, movs: [...est.movs, { id: String(Date.now()), produtoId: lanc.produtoId, data: lanc.data, fazendaId: lanc.fazendaId, por: eu ? eu.nome : "", ...mov }] });
    setLanc({ ...lanc, qtd: "", obs: "" });
    setMsg(tipo === "entrada" ? "Entrada lançada." : tipo === "saida" ? "Saída lançada." : "Saldo corrigido.");
  };

  /* quanto o protocolo usa por animal */
  const [uso, setUso] = useState(est.uso);
  const [usoMsg, setUsoMsg] = useState("");
  const mudarUso = (i, k, v) => { setUso(uso.map((u, j) => (j === i ? { ...u, [k]: v } : u))); setUsoMsg(""); };
  const salvarUso = () => {
    const limpo = uso
      .filter((u) => u.produtoId)
      .map((u) => ({ ...u, vaca: Number(String(u.vaca).replace(",", ".")) || 0, novilha: Number(String(u.novilha).replace(",", ".")) || 0 }));
    gravarEst({ ...est, uso: limpo });
    setUso(limpo);
    setUsoMsg("Protocolo salvo. Vale para as próximas etapas marcadas.");
  };

  /* produtos */
  const [novoProd, setNovoProd] = useState({ nome: "", unidade: "ml" });
  const addProduto = (e) => {
    e.preventDefault();
    if (!novoProd.nome.trim()) return;
    const p = { id: "p-" + Date.now(), nome: novoProd.nome.trim(), unidade: novoProd.unidade };
    gravarEst({ ...est, produtos: [...est.produtos, p] });
    setNovoProd({ nome: "", unidade: "ml" });
  };
  const arquivarProduto = (p) => {
    if (!window.confirm(`Tirar ${p.nome} da lista? Ele fica arquivado e todo o histórico dele continua guardado.`)) return;
    gravarEst({ ...est, produtos: est.produtos.map((x) => (x.id === p.id ? { ...x, arquivado: hojeISO() } : x)), uso: est.uso.filter((u) => u.produtoId !== p.id) });
    setUso(uso.filter((u) => u.produtoId !== p.id));
  };
  const reativarProduto = (p) =>
    gravarEst({ ...est, produtos: est.produtos.map((x) => (x.id === p.id ? (({ arquivado, ...r }) => r)(x) : x)) });

  /* estornar: o lançamento continua no histórico e entra outro com o efeito contrário */
  const estornarMov = (m) => {
    const aviso = m.auto && m.tipo === "saida" ? " A etapa do lote continua marcada como feita; só o desconto do estoque volta." : "";
    if (!window.confirm(`Estornar este lançamento? Ele continua no histórico, marcado como estornado.${aviso}`)) return;
    const hoje = hojeISO();
    gravarEst({
      ...est,
      movs: [...est.movs.map((x) => (x.id === m.id ? { ...x, estornadoEm: hoje } : x)), { ...estornar(m, "Estornado à mão"), por: eu ? eu.nome : "" }],
    });
  };

  /* quanto um animal usa no protocolo inteiro */
  const porAnimal = (pid, cat) => est.uso.filter((u) => u.produtoId === pid).reduce((s, u) => s + (Number(cat === "novilha" ? u.novilha : u.vaca) || 0), 0);

  return (
    <Pagina titulo="Estoque" sub="Medicamentos e sêmen da inseminação. Cada etapa marcada no lote desconta sozinha.">
      <div className="estoque-grade">
        {ativos.length === 0 && <p className="vazio">Nenhum produto cadastrado. Adicione abaixo.</p>}
        {ativos.map((p) => {
          const saldo = saldoDe(est, p.id);
          const n = nec[p.id] || { lotes: 0, projecoes: 0 };
          const precisa = n.lotes + n.projecoes;
          const sobra = saldo - precisa;
          const pv = porAnimal(p.id, "vaca");
          const pn = porAnimal(p.id, "novilha");
          const daPara = [
            pv > 0 ? `${Math.floor(Math.max(0, saldo) / pv)} vacas` : null,
            pn > 0 ? `${Math.floor(Math.max(0, saldo) / pn)} novilhas` : null,
          ].filter(Boolean);
          /* converte uma quantidade em doses, usando o que o protocolo usa por animal */
          const emDoses = (q) => {
            if (p.unidade === "dose" || p.unidade === "un") return null;
            const partes = [];
            if (pv > 0) partes.push(`${Math.floor(q / pv)} ${pn > 0 && pn !== pv ? "doses de vaca" : "doses"}`);
            if (pn > 0 && pn !== pv) partes.push(`${Math.floor(q / pn)} de novilha`);
            return partes.length ? partes.join(", ") : null;
          };
          return (
            <div className={"produto" + (saldo < 0 || sobra < 0 ? " falta" : "")} key={p.id}>
              <span className="produto-nome">{p.nome}</span>
              <span className="produto-saldo">{fmtQtd(saldo)} <small>{UNIDADES[p.unidade]}</small></span>
              {saldo > 0 && emDoses(saldo) && <span className="produto-doses">= {emDoses(saldo)}</span>}
              {daPara.length > 0 && saldo > 0 && !emDoses(saldo) && <span className="produto-info">dá para {daPara.join(" ou ")}</span>}
              {daPara.length === 0 && saldo > 0 && <span className="produto-info">ainda não está no protocolo</span>}
              {precisa > 0 && (
                <span className="produto-info">
                  vai usar {fmtQtd(precisa)} {UNIDADES[p.unidade]}
                  {n.lotes > 0 && n.projecoes > 0 ? ` (${fmtQtd(n.lotes)} nos lotes, ${fmtQtd(n.projecoes)} nas projeções)` : n.projecoes > 0 ? " nas projeções" : " nos lotes"}
                </span>
              )}
              {precisa > 0 && (
                <span className={"produto-status " + (sobra < 0 ? "ruim" : "bom")}>
                  {sobra < 0 ? `falta ${fmtQtd(-sobra)} ${UNIDADES[p.unidade]}` : `sobra ${fmtQtd(sobra)} ${UNIDADES[p.unidade]}`}
                  {emDoses(Math.abs(sobra)) && ` = ${emDoses(Math.abs(sobra))}`}
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div className="colunas">
        <div className="coluna">
          <section className="cartao">
            <h2>Lançar no estoque</h2>
            <Abas itens={[{ id: "entrada", nome: "Entrada (compra)" }, { id: "saida", nome: "Saída" }, { id: "ajuste", nome: "Corrigir saldo" }]}
              valor={tipo} mudar={(v) => { setTipo(v); setMsg(""); }} />
            <form onSubmit={lancar} style={{ marginTop: 14 }}>
              <div className="campo">
                <label htmlFor="es-prod">Produto</label>
                <select id="es-prod" value={lanc.produtoId} onChange={(e) => setLanc({ ...lanc, produtoId: e.target.value })}>
                  {ativos.map((p) => <option key={p.id} value={p.id}>{p.nome} ({fmtQtd(saldoDe(est, p.id))} {UNIDADES[p.unidade]})</option>)}
                </select>
              </div>
              <div className="campo">
                <label htmlFor="es-faz">Fazenda</label>
                <select id="es-faz" value={lanc.fazendaId} onChange={(e) => setLanc({ ...lanc, fazendaId: e.target.value })}>
                  {d.fazendas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
                </select>
              </div>
              <div className="dupla">
                <div className="campo">
                  <label htmlFor="es-qtd">{tipo === "ajuste" ? "Quanto tem de verdade" : "Quantidade"}{lanc.produtoId ? ` (${UNIDADES[prod(lanc.produtoId).unidade]})` : ""}</label>
                  <input id="es-qtd" inputMode="decimal" value={lanc.qtd} onChange={(e) => { setLanc({ ...lanc, qtd: e.target.value }); setMsg(""); }} required />
                </div>
                <div className="campo">
                  <label htmlFor="es-data">Dia</label>
                  <input id="es-data" type="date" value={lanc.data} onChange={(e) => setLanc({ ...lanc, data: e.target.value })} />
                </div>
              </div>
              <div className="campo">
                <label htmlFor="es-obs">Observação</label>
                <input id="es-obs" value={lanc.obs} onChange={(e) => setLanc({ ...lanc, obs: e.target.value })}
                  placeholder={tipo === "entrada" ? "ex.: nota 1234, casa agropecuária" : tipo === "saida" ? "ex.: perdeu, quebrou, usou em outro lugar" : "opcional"} />
              </div>
              <div className="botoes">
                <button type="submit">{tipo === "entrada" ? "Lançar entrada" : tipo === "saida" ? "Lançar saída" : "Corrigir saldo"}</button>
                {msg && <span className="ok-texto">{msg}</span>}
              </div>
            </form>
          </section>

        </div>

        <div className="coluna">
          <section className="cartao">
            <h2>Quanto o protocolo usa por animal</h2>
            <p className="aviso" style={{ marginTop: 0, marginBottom: 10 }}>
              Ao marcar a etapa como feita no lote, desconta essa quantidade vezes o número de animais do lote. Desfazer a etapa devolve.
            </p>
            <div className="uso-tabela">
              <div className="uso-linha uso-cab">
                <span>Produto</span><span>Etapa</span><span>Vaca</span><span>Novilha</span><span />
              </div>
              {uso.map((u, i) => (
                <div className="uso-linha" key={u.id}>
                  <select aria-label="Produto" value={u.produtoId} onChange={(e) => mudarUso(i, "produtoId", e.target.value)}>
                    {ativos.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
                  </select>
                  <select aria-label="Etapa" value={u.etapa} onChange={(e) => mudarUso(i, "etapa", e.target.value)}>
                    {ETAPAS_USO.map((k) => <option key={k} value={k}>{ETAPAS.find((e) => e.k === k).nome}</option>)}
                  </select>
                  <input aria-label="Quanto usa por vaca" inputMode="decimal" value={u.vaca} onChange={(e) => mudarUso(i, "vaca", e.target.value)} />
                  <input aria-label="Quanto usa por novilha" inputMode="decimal" value={u.novilha} onChange={(e) => mudarUso(i, "novilha", e.target.value)} />
                  <button type="button" className="fantasma mini perigo" aria-label="Tirar esta linha" onClick={() => { setUso(uso.filter((_, j) => j !== i)); setUsoMsg(""); }}>×</button>
                </div>
              ))}
            </div>
            <div className="botoes" style={{ marginTop: 12 }}>
              <button type="button" className="fantasma mini" disabled={!ativos.length}
                onClick={() => setUso([...uso, { id: "u" + Date.now(), produtoId: ativos[0].id, etapa: "d0", vaca: "", novilha: "" }])}>
                <Icone n="mais" t={15} />Adicionar produto ao protocolo
              </button>
            </div>
            <div className="botoes" style={{ marginTop: 12 }}>
              <button type="button" onClick={salvarUso}>Salvar protocolo</button>
              {usoMsg && <span className="ok-texto">{usoMsg}</span>}
            </div>
          </section>

          <section className="cartao">
            <h2>Produtos</h2>
            {ativos.map((p) => (
              <div className="linha-lista" key={p.id}>
                <span className="linha-nome">{p.nome}</span>
                <span className="linha-info">em {UNIDADES[p.unidade]}</span>
                <button type="button" className="fantasma mini perigo" onClick={() => arquivarProduto(p)}>Tirar</button>
              </div>
            ))}
            {arquivados.length > 0 && (
              <details className="lista-dobra">
                <summary>Arquivados ({arquivados.length}), o histórico deles continua guardado</summary>
                {arquivados.map((p) => (
                  <div className="linha-lista" key={p.id}>
                    <span className="linha-nome">{p.nome}</span>
                    <span className="linha-info">arquivado em {longo(p.arquivado)}, saldo {fmtQtd(saldoDe(est, p.id))} {UNIDADES[p.unidade]}</span>
                    <button type="button" className="fantasma mini" onClick={() => reativarProduto(p)}>Voltar para a lista</button>
                  </div>
                ))}
              </details>
            )}
            <form onSubmit={addProduto} className="linha-form" style={{ marginTop: 12 }}>
              <div className="campo cresce">
                <label htmlFor="np-nome">Produto novo</label>
                <input id="np-nome" value={novoProd.nome} onChange={(e) => setNovoProd({ ...novoProd, nome: e.target.value })} placeholder="ex.: GnRH, sêmen Nelore X" />
              </div>
              <div className="campo">
                <label htmlFor="np-un">Medido em</label>
                <select id="np-un" value={novoProd.unidade} onChange={(e) => setNovoProd({ ...novoProd, unidade: e.target.value })}>
                  {Object.entries(UNIDADES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <button type="submit" disabled={!novoProd.nome.trim()}>Adicionar</button>
            </form>
          </section>
        </div>
      </div>

      <HistoricoEstoque d={d} est={est} prod={prod} estornarMov={estornarMov} />
    </Pagina>
  );
}

/* histórico completo do estoque: nada é apagado, só estornado; separado por fazenda */
function HistoricoEstoque({ d, est, prod, estornarMov }) {
  const [fz, setFz] = useState("todas");
  const [tipo, setTipo] = useState("todos");
  const [produto, setProduto] = useState("todos");
  const [qtdMeses, setQtdMeses] = useState(3);

  const nomeFaz = (id) => (id ? (d.fazendas.find((f) => f.id === id) || {}).nome || "Fazenda apagada" : "Sem fazenda");
  const todos = est.movs.map((m) => ({ ...m, fz: fazendaDoMov(d, m) }));
  const temSemFazenda = todos.some((m) => !m.fz);
  const lista = todos
    .filter((m) => fz === "todas" || (fz === "sem" ? !m.fz : m.fz === fz))
    .filter((m) => tipo === "todos" || m.tipo === tipo || (tipo === "saida" && m.tipo === "saida"))
    .filter((m) => produto === "todos" || m.produtoId === produto)
    .sort((a, b) => b.data.localeCompare(a.data) || String(b.id).localeCompare(String(a.id)));

  /* resumo do que entrou e saiu, por produto, no recorte escolhido */
  const resumo = {};
  lista.forEach((m) => {
    const r = (resumo[m.produtoId] = resumo[m.produtoId] || { entrou: 0, saiu: 0, outros: 0 });
    const e = efeitoMov(m);
    if (m.tipo === "entrada") r.entrou += e;
    else if (m.tipo === "saida") r.saiu += -e;
    else r.outros += e;
  });

  const meses = {};
  lista.forEach((m) => { (meses[m.data.slice(0, 7)] = meses[m.data.slice(0, 7)] || []).push(m); });
  const chaves = Object.keys(meses).sort((a, b) => b.localeCompare(a));
  const visiveis = chaves.slice(0, qtdMeses);

  const descricao = (m) => {
    if (m.tipo === "entrada") return "entrada";
    if (m.tipo === "ajuste") return "correção de saldo";
    if (m.tipo === "estorno") return `estorno${m.loteCodigo ? ` do ${m.loteCodigo}` : ""}`;
    return m.auto ? `${NOME_ETAPA[m.etapa] || m.etapa} do ${m.loteCodigo}, ${m.animais} animais` : "saída";
  };

  return (
    <section className="cartao historico-estoque">
      <div className="cartao-topo">
        <h2>Histórico de movimentações <span className="contador">{est.movs.length}</span></h2>
      </div>
      <p className="aviso" style={{ marginTop: 0 }}>
        Tudo fica guardado. Nada é apagado: um lançamento errado é estornado, e os dois continuam aqui.
      </p>

      <div className="filtros-linha" style={{ marginTop: 12 }}>
        <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas.map((f) => ({ id: f.id, nome: f.nome })), ...(temSemFazenda ? [{ id: "sem", nome: "Sem fazenda" }] : [])]}
          valor={fz} mudar={setFz} />
      </div>
      <div className="dupla">
        <div className="campo">
          <label htmlFor="he-tipo">Tipo</label>
          <select id="he-tipo" value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="todos">Todos</option>
            <option value="entrada">Entradas</option>
            <option value="saida">Saídas</option>
            <option value="ajuste">Correções de saldo</option>
            <option value="estorno">Estornos</option>
          </select>
        </div>
        <div className="campo">
          <label htmlFor="he-prod">Produto</label>
          <select id="he-prod" value={produto} onChange={(e) => setProduto(e.target.value)}>
            <option value="todos">Todos</option>
            {est.produtos.map((p) => <option key={p.id} value={p.id}>{p.nome}{p.arquivado ? " (arquivado)" : ""}</option>)}
          </select>
        </div>
      </div>

      {Object.keys(resumo).length > 0 && (
        <div className="tabela-rolar" style={{ marginBottom: 14 }}>
          <table className="tabela">
            <thead><tr><th>{fz === "todas" ? "Todas as fazendas" : nomeFaz(fz === "sem" ? null : fz)}</th><th>Entrou</th><th>Saiu</th><th>Correções e estornos</th></tr></thead>
            <tbody>
              {Object.entries(resumo).map(([pid, r]) => (
                <tr key={pid}>
                  <td><b>{prod(pid).nome}</b></td>
                  <td className="bom-texto">{r.entrou ? "+" + fmtQtd(r.entrou) : "—"}</td>
                  <td className="ruim-texto">{r.saiu ? "−" + fmtQtd(r.saiu) : "—"}</td>
                  <td>{r.outros ? (r.outros > 0 ? "+" : "−") + fmtQtd(Math.abs(r.outros)) : "—"} <small>{UNIDADES[prod(pid).unidade]}</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {lista.length === 0 && <p className="vazio">Nada lançado com esses filtros.</p>}
      {visiveis.map((k) => (
        <div key={k} className="hist-mes">
          <h3 className="hist-mes-titulo">{nomeMes(k + "-01")} <span>{meses[k].length}</span></h3>
          {meses[k].map((m) => (
            <div className={"mov mov-" + m.tipo + (m.estornadoEm ? " estornado" : "")} key={m.id}>
              <span className="mov-qtd">
                {efeitoMov(m) >= 0 ? "+" : "−"}{fmtQtd(Math.abs(m.qtd))}
                <small> {UNIDADES[prod(m.produtoId).unidade]}</small>
              </span>
              <span className="mov-corpo">
                <b>{prod(m.produtoId).nome}{prod(m.produtoId).arquivado ? " (arquivado)" : ""}</b>
                <span className="ag-loc">
                  {curto(m.data)} · <span className="mov-faz">{nomeFaz(m.fz)}</span> · {descricao(m)}
                  {m.obs ? ` · ${m.obs}` : ""}{m.por ? ` · ${m.por}` : ""}
                </span>
                {m.estornadoEm && <span className="mov-estornado">estornado em {curto(m.estornadoEm)}</span>}
              </span>
              {!m.estornadoEm && m.tipo !== "estorno" && (
                <button type="button" className="fantasma mini" onClick={() => estornarMov(m)}>Estornar</button>
              )}
            </div>
          ))}
        </div>
      ))}
      {chaves.length > qtdMeses && (
        <button type="button" className="fantasma largo" style={{ marginTop: 12 }} onClick={() => setQtdMeses(qtdMeses + 6)}>
          Ver meses mais antigos ({chaves.length - qtdMeses})
        </button>
      )}
    </section>
  );
}

/* ------------------------------------------------------------- apartar  */

function Apartar({ d, faz, apartar, inicial }) {
  const candidatos = lotesIATF(d.lotes)
    .filter((l) => resultado(l).avaliadas > 0)
    .sort((a, b) => Number(!!a.apartadoEm) - Number(!!b.apartadoEm) || String(b.datas.dg.feito || "").localeCompare(String(a.datas.dg.feito || "")));
  const [sel, setSel] = useState(inicial.filter((id) => candidatos.some((l) => l.id === id)));
  const fontes = candidatos.filter((l) => sel.includes(l.id));
  const fz = fontes[0] ? fontes[0].fazendaId : d.fazendas[0].id;
  const catMaioria = fontes.filter((l) => catDe(l) === "novilha").length > fontes.length / 2 ? "novilha" : "vaca";
  const lotesPrenhas = d.lotes.filter(ehPrenhas);

  const [data, setData] = useState(hojeISO());
  const [modoP, setModoP] = useState("novo");
  const [codP, setCodP] = useState(null);
  const [pastoP, setPastoP] = useState("");
  const [destinoP, setDestinoP] = useState(lotesPrenhas[0] ? lotesPrenhas[0].id : "");
  const [modoV, setModoV] = useState("novo");
  const [codV, setCodV] = useState(null);
  const [catV, setCatV] = useState(null);
  const [pastoV, setPastoV] = useState("");
  const [protV, setProtV] = useState("");
  const [feito, setFeito] = useState(null);

  const categoriaV = catV || catMaioria;
  const sugP = sugerirCodigoPrenhas(d, fz);
  const sugV = sugerirCodigo(d, fz, categoriaV);

  /* contagem antes de apartar */
  let pr = 0, vz = 0, sem = 0, porTotal = 0;
  fontes.forEach((l) => {
    const r = resultado(l);
    if (r.modo === "total") { pr += r.prenhas; vz += r.vazias; porTotal++; return; }
    l.animais.forEach((a) => { if (a.s === "prenha") pr++; else if (a.s === "vazia") vz++; else if (a.s !== "fora") sem++; });
  });

  const enviar = () => {
    const r = apartar({
      loteIds: sel, data,
      prenhas: { modo: modoP, codigo: (codP === null ? sugP : codP).trim() || sugP, fazendaId: fz, pasto: pastoP.trim(), destinoId: destinoP },
      vazias: { modo: modoV, codigo: (codV === null ? sugV : codV).trim() || sugV, fazendaId: fz, pasto: pastoV.trim(), categoria: categoriaV, dataProtocolo: protV || null },
    });
    setFeito(r);
    setSel([]);
  };

  if (feito) {
    const criados = feito.criados.map((id) => feito.d.lotes.find((l) => l.id === id)).filter(Boolean);
    return (
      <Pagina titulo="Apartado" voltar={{ h: "#/", nome: "Início" }} estreita>
        <section className="cartao">
          <p className="hist" style={{ marginTop: 0 }}>
            {feito.prenhas} prenhas e {feito.vazias} vazias separadas.
          </p>
          {criados.map((l) => (
            <p key={l.id} className="hist"><a className="link" href={"#/lote/" + l.id}>{l.codigo}</a>: {ehPrenhas(l) ? "lote de prenhas" : "lote para protocolar de novo"}, {cab(l)} animais.</p>
          ))}
          <div className="botoes" style={{ marginTop: 14 }}>
            <a className="botao" href="#/prenhas">Ver lotes de prenhas</a>
            <button type="button" className="fantasma" onClick={() => setFeito(null)}>Apartar outros lotes</button>
          </div>
        </section>
      </Pagina>
    );
  }

  return (
    <Pagina titulo="Apartar prenhas e vazias" sub="Escolha um ou mais lotes já tocados. As prenhas vão para um lote de prenhas e as vazias para um lote novo, para protocolar de novo." voltar={{ h: "#/prenhas", nome: "Prenhas" }} estreita>
      <section className="cartao">
        <h2>Lotes que vão ser apartados</h2>
        {candidatos.length === 0 && <p className="vazio">Nenhum lote com toque lançado ainda.</p>}
        <div className="escolha-lotes">
          {candidatos.map((l) => {
            const r = resultado(l);
            return (
              <label key={l.id} className="marcador">
                <input type="checkbox" checked={sel.includes(l.id)} onChange={(e) => setSel(e.target.checked ? [...sel, l.id] : sel.filter((x) => x !== l.id))} />
                <span>
                  <b>{l.codigo}</b> · {faz(l.fazendaId).nome} · {r.prenhas} prenhas, {r.vazias} vazias
                  {l.datas.dg.feito ? ` · toque ${curto(l.datas.dg.feito)}` : ""}
                  {l.apartadoEm && <span className="alerta-texto"> · já apartado em {curto(l.apartadoEm)}</span>}
                </span>
              </label>
            );
          })}
        </div>
        {fontes.length > 0 && (
          <p className="hist">
            Juntando {fontes.map((l) => l.codigo).join(" + ")}: <b className="bom-texto">{pr} prenhas</b>, <b className="ruim-texto">{vz} vazias</b>
            {sem > 0 && `, ${sem} sem resultado (ficam no lote de origem)`}.
            {porTotal > 0 && " Lote lançado só no total entra pela quantidade, sem os números."}
          </p>
        )}
      </section>

      {fontes.length > 0 && (
        <>
          <section className="cartao">
            <h2>Prenhas <span className="contador">{pr}</span></h2>
            <Abas itens={[{ id: "novo", nome: "Lote de prenhas novo" }, { id: "existente", nome: "Juntar num que já existe" }, { id: "nao", nome: "Não apartar" }]}
              valor={modoP} mudar={setModoP} />
            {modoP === "novo" && (
              <div className="dupla" style={{ marginTop: 12 }}>
                <div className="campo">
                  <label htmlFor="ap-cp">Nome do lote de prenhas</label>
                  <input id="ap-cp" value={codP === null ? sugP : codP} onChange={(e) => setCodP(e.target.value)} />
                </div>
                <div className="campo">
                  <label htmlFor="ap-pp">Vai para</label>
                  <input id="ap-pp" value={pastoP} onChange={(e) => setPastoP(e.target.value)} placeholder="ex.: pasto 4" />
                </div>
              </div>
            )}
            {modoP === "existente" && (
              lotesPrenhas.length ? (
                <div className="campo" style={{ marginTop: 12 }}>
                  <label htmlFor="ap-dp">Lote de prenhas</label>
                  <select id="ap-dp" value={destinoP} onChange={(e) => setDestinoP(e.target.value)}>
                    {lotesPrenhas.map((l) => <option key={l.id} value={l.id}>{l.codigo} ({cab(l)} prenhas)</option>)}
                  </select>
                </div>
              ) : <p className="aviso">Ainda não existe lote de prenhas. Escolha "Lote de prenhas novo".</p>
            )}
          </section>

          <section className="cartao">
            <h2>Vazias <span className="contador">{vz}</span></h2>
            <Abas itens={[{ id: "novo", nome: "Lote novo para protocolar" }, { id: "nao", nome: "Não apartar" }]} valor={modoV} mudar={setModoV} />
            {modoV === "novo" && (
              <>
                <div className="dupla" style={{ marginTop: 12 }}>
                  <div className="campo">
                    <label htmlFor="ap-cv">Nome do lote</label>
                    <input id="ap-cv" value={codV === null ? sugV : codV} onChange={(e) => setCodV(e.target.value)} />
                  </div>
                  <div className="campo">
                    <label htmlFor="ap-pv">Vai para</label>
                    <input id="ap-pv" value={pastoV} onChange={(e) => setPastoV(e.target.value)} placeholder="ex.: piquete 2" />
                  </div>
                </div>
                <div className="dupla">
                  <div className="campo">
                    <label>Categoria</label>
                    <Abas itens={CATEGORIAS.map((c) => ({ id: c.k, nome: c.nome }))} valor={categoriaV} mudar={setCatV} />
                  </div>
                  <div className="campo">
                    <label htmlFor="ap-dv">Quando vai protocolar</label>
                    <input id="ap-dv" type="date" value={protV} onChange={(e) => setProtV(e.target.value)} />
                  </div>
                </div>
                <p className="aviso" style={{ marginTop: 0 }}>Sem data, o lote fica na fila esperando protocolo.</p>
              </>
            )}
          </section>

          <section className="cartao">
            <div className="campo" style={{ marginBottom: 12 }}>
              <label htmlFor="ap-data">Dia da apartação</label>
              <input id="ap-data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
            </div>
            <p className="aviso" style={{ marginTop: 0, marginBottom: 12 }}>
              Os lotes de origem continuam guardados com o resultado do toque, marcados como apartados. Cada vaca leva a data de
              inseminação, o touro e as observações.
            </p>
            <button type="button" onClick={enviar}
              disabled={(modoP === "nao" || (modoP === "existente" && !destinoP)) && modoV === "nao"}>
              <Icone n="separar" t={18} />Apartar
            </button>
          </section>
        </>
      )}
    </Pagina>
  );
}

/* ---------------------------------------------------------- lotes de prenhas  */

function Prenhas({ d, faz, salvar, juntarVarios }) {
  const lotes = d.lotes.filter(ehPrenhas);
  const [sel, setSel] = useState([]);
  const [destino, setDestino] = useState("");
  const [novo, setNovo] = useState(null);
  const total = lotes.reduce((s, l) => s + cab(l), 0);
  const ps = partos(d.lotes, d.cfg);
  const meses = {};
  ps.forEach((x) => { const k = x.data.slice(0, 7); meses[k] = (meses[k] || 0) + 1; });
  const pendentes = lotesIATF(d.lotes).filter((l) => !l.apartadoEm && resultado(l).avaliadas > 0 && !proximaEtapa(l));
  const destinoOk = sel.includes(destino) ? destino : sel[0];

  const criar = (e) => {
    e.preventDefault();
    const nums = [...new Set(novo.nums.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
    const data = hojeISO();
    const l = novoLotePrenhas({
      codigo: novo.codigo.trim() || sugerirCodigoPrenhas(d, novo.fazendaId), fazendaId: novo.fazendaId, pasto: novo.pasto.trim(), data,
      animais: nums.map((n) => ({ n, s: "prenha", entrou: data, ...(novo.ia ? { dataIA: novo.ia } : {}), ...(novo.touro.trim() ? { touro: novo.touro.trim() } : {}) })),
      cabecas: nums.length ? 0 : Number(novo.qtd) || 0,
      obs: novo.obs.trim(),
    });
    salvar({ ...d, lotes: [...d.lotes, l] });
    setNovo(null);
    ir("#/lote/" + l.id);
  };

  return (
    <Pagina titulo="Prenhas" sub="Lotes de vacas prenhas, apartadas dos lotes de IATF, e a previsão de parto."
      acoes={<>
        <button type="button" onClick={() => ir("#/apartar")}><Icone n="separar" t={18} />Apartar prenhas e vazias</button>
        <button type="button" className="fantasma" onClick={() => setNovo(novo ? null : { codigo: "", fazendaId: d.fazendas[0].id, pasto: "", nums: "", qtd: "", ia: "", touro: "", obs: "" })}>
          <Icone n="mais" t={18} />Lote de prenhas à mão
        </button>
      </>}>

      {pendentes.length > 0 && (
        <p className="faixa-estoque">
          <Icone n="alerta" t={16} />
          <span>
            {pendentes.map((l) => l.codigo).join(", ")} {pendentes.length === 1 ? "já teve" : "já tiveram"} o toque e ainda não {pendentes.length === 1 ? "foi apartado" : "foram apartados"}.{" "}
            <a className="link" href={"#/apartar/" + pendentes.map((l) => l.id).join(",")}>Apartar agora</a>
          </span>
        </p>
      )}

      {novo && (
        <section className="cartao" style={{ marginTop: 14 }}>
          <h2>Lote de prenhas à mão</h2>
          <form onSubmit={criar}>
            <div className="dupla">
              <div className="campo">
                <label htmlFor="pn-c">Nome</label>
                <input id="pn-c" value={novo.codigo} onChange={(e) => setNovo({ ...novo, codigo: e.target.value })} placeholder={sugerirCodigoPrenhas(d, novo.fazendaId)} />
              </div>
              <div className="campo">
                <label htmlFor="pn-f">Fazenda</label>
                <select id="pn-f" value={novo.fazendaId} onChange={(e) => setNovo({ ...novo, fazendaId: e.target.value })}>
                  {d.fazendas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
                </select>
              </div>
            </div>
            <div className="campo">
              <label htmlFor="pn-n">Números das vacas</label>
              <textarea id="pn-n" rows={3} value={novo.nums} onChange={(e) => setNovo({ ...novo, nums: e.target.value })} placeholder="112 118 240 ... (ou deixe em branco e diga só a quantidade)" />
            </div>
            <div className="dupla">
              {!novo.nums.trim() && (
                <div className="campo">
                  <label htmlFor="pn-q">Quantidade</label>
                  <input id="pn-q" inputMode="numeric" value={novo.qtd} onChange={(e) => setNovo({ ...novo, qtd: e.target.value })} />
                </div>
              )}
              <div className="campo">
                <label htmlFor="pn-p">Onde estão</label>
                <input id="pn-p" value={novo.pasto} onChange={(e) => setNovo({ ...novo, pasto: e.target.value })} />
              </div>
            </div>
            <div className="dupla">
              <div className="campo">
                <label htmlFor="pn-i">Data da inseminação (se for a mesma)</label>
                <input id="pn-i" type="date" value={novo.ia} onChange={(e) => setNovo({ ...novo, ia: e.target.value })} />
              </div>
              <div className="campo">
                <label htmlFor="pn-t">Touro</label>
                <input id="pn-t" value={novo.touro} onChange={(e) => setNovo({ ...novo, touro: e.target.value })} />
              </div>
            </div>
            <div className="botoes">
              <button type="submit" disabled={!novo.nums.trim() && !(Number(novo.qtd) > 0)}>Criar lote de prenhas</button>
              <button type="button" className="fantasma" onClick={() => setNovo(null)}>Cancelar</button>
            </div>
          </form>
        </section>
      )}

      <div className="numeros tres" style={{ marginTop: 14 }}>
        <div className="numero destaque">
          <span className="numero-rot">Em lotes de prenhas</span>
          <span className="numero-val">{total}</span>
          <span className="numero-sub">em {lotes.length} {lotes.length === 1 ? "lote" : "lotes"}</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Parem em 30 dias</span>
          <span className="numero-val">{ps.filter((x) => emDias(x.data) >= 0 && emDias(x.data) <= 30).length}</span>
          <span className="numero-sub">todas as prenhas</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Parem em 90 dias</span>
          <span className="numero-val">{ps.filter((x) => emDias(x.data) >= 0 && emDias(x.data) <= 90).length}</span>
          <span className="numero-sub">todas as prenhas</span>
        </div>
      </div>

      {sel.length >= 2 && (
        <section className="cartao juntar-barra">
          <h2>Juntar {sel.length} lotes de prenhas</h2>
          <div className="linha-form">
            <div className="campo cresce">
              <label htmlFor="pr-dest">Ficam todos no</label>
              <select id="pr-dest" value={destinoOk} onChange={(e) => setDestino(e.target.value)}>
                {sel.map((id) => { const l = d.lotes.find((x) => x.id === id); return l ? <option key={id} value={id}>{l.codigo}</option> : null; })}
              </select>
            </div>
            <button type="button" onClick={() => {
              const nomes = sel.map((id) => (d.lotes.find((x) => x.id === id) || {}).codigo).join(", ");
              if (!window.confirm(`Juntar ${nomes} num lote só? Dá para desfazer na página do lote.`)) return;
              juntarVarios(destinoOk, sel);
              setSel([]);
            }}>Juntar</button>
          </div>
        </section>
      )}

      {lotes.length === 0 && (
        <p className="vazio" style={{ marginTop: 10 }}>
          Nenhum lote de prenhas ainda. Depois do toque, use "Apartar prenhas e vazias" para separar as prenhas num lote.
        </p>
      )}
      <div className="lotes-grade" style={{ marginTop: 6 }}>
        {lotes.map((l) => (
          <CartaoPrenhas key={l.id} l={l} d={d} faz={faz} marcado={sel.includes(l.id)}
            marcar={(v) => setSel(v ? [...sel, l.id] : sel.filter((x) => x !== l.id))} />
        ))}
      </div>

      {Object.keys(meses).length > 0 && (
        <section className="cartao" style={{ marginTop: 16 }}>
          <h2>Previsão de parto de todas as prenhas</h2>
          {Object.entries(meses).sort().map(([k, v]) => (
            <div className="mes" key={k}>
              <span className="mes-nome">{nomeMes(k + "-01")}</span>
              <span className="mes-n">{v} <small>vacas</small></span>
            </div>
          ))}
          <p className="aviso">Conta as prenhas dos lotes de prenhas e as que ainda estão no lote de origem, cada vaca uma vez só.</p>
        </section>
      )}
    </Pagina>
  );
}

/* ------------------------------------------------------- situação do rebanho  */

const ESTADOS = [
  { k: "aguardando", nome: "Esperando protocolo", cor: "var(--linha-forte)" },
  { k: "protocolo", nome: "Em protocolo", cor: "var(--e-d0)" },
  { k: "inseminada", nome: "Inseminadas, esperando toque", cor: "var(--e-ia)" },
  { k: "prenha", nome: "Prenhas", cor: "var(--bom)" },
  { k: "vazia", nome: "Vazias", cor: "var(--ruim)" },
  { k: "semResultado", nome: "Tocadas sem resultado lançado", cor: "var(--tinta-3)" },
  { k: "refugo", nome: "Refugo nos lotes", cor: "var(--tinta-3)" },
];

const etapaDoLote = (l) =>
  !l.datas.d0.feito ? "aguardando" : !l.datas.iatf.feito ? "protocolo" : !l.datas.dg.feito ? "inseminada" : "semResultado";
const refDoLote = (l, a) => (ehPrenhas(l) ? (a && a.entrou) || l.criadoEm : l.datas.d0.feito || l.datas.d0.prev || l.criadoEm) || "";

/* situação atual de cada vaca: vale o lote mais recente em que ela aparece */
function situacaoRebanho(lotes) {
  const porVaca = {};
  lotes.forEach((l) => {
    const total = !ehPrenhas(l) && resultado(l).modo === "total";
    l.animais.forEach((a) => {
      if (a.s === "fora") return;
      const g = ehPrenhas(l) ? "protocolo" : grupoDe(a);
      if (total && g === "protocolo") return;
      const ref = refDoLote(l, a);
      const atual = porVaca[a.n];
      if (!atual || ref > atual.ref || (ref === atual.ref && ehPrenhas(l))) {
        /* prenha e refugo que só estão no lote valem como prenha e refugo */
        const estado = g === "prenha" ? "prenha" : g === "refugo" ? "refugo"
          : ehPrenhas(l) ? "prenha" : a.s === "prenha" ? "prenha" : a.s === "vazia" ? "vazia" : etapaDoLote(l);
        porVaca[a.n] = { ref, estado, lote: l, a };
      }
    });
  });
  const conta = { porLote: {}, porFazenda: {}, total: {} };
  const somar = (l, estado, q) => {
    if (!q) return;
    conta.total[estado] = (conta.total[estado] || 0) + q;
    (conta.porLote[l.id] = conta.porLote[l.id] || {})[estado] = ((conta.porLote[l.id] || {})[estado] || 0) + q;
    (conta.porFazenda[l.fazendaId] = conta.porFazenda[l.fazendaId] || {})[estado] = ((conta.porFazenda[l.fazendaId] || {})[estado] || 0) + q;
  };
  Object.values(porVaca).forEach((x) => somar(x.lote, x.estado, 1));
  lotes.forEach((l) => {
    const r = resultado(l);
    if (!ehPrenhas(l) && r.modo === "total") {
      somar(l, "prenha", r.prenhas);
      somar(l, "vazia", r.vazias);
      somar(l, "semResultado", Math.max(0, cab(l) - r.prenhas - r.vazias));
      return;
    }
    const sem = Number(l.cabecas) || 0;
    if (sem) somar(l, ehPrenhas(l) ? "prenha" : etapaDoLote(l), sem);
    if (!ehPrenhas(l)) { somar(l, "prenha", semNumeroDo(l, "prenha")); somar(l, "refugo", semNumeroDo(l, "refugo")); }
  });
  return conta;
}

function Situacao({ d, faz }) {
  const [ondeId, setOndeId] = useState("todas");
  const hoje = hojeISO();
  const [de, setDe] = useState(hoje.slice(0, 4) + "-01-01");
  const [ate, setAte] = useState(hoje);
  const [mesAberto, setMesAberto] = useState(null);
  const [quebra, setQuebra] = useState("lote");
  const lotes = ondeId === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === ondeId);
  const sit = situacaoRebanho(lotes);
  const totalAnimais = ESTADOS.reduce((s, e) => s + (sit.total[e.k] || 0), 0);

  /* previsão de parto */
  const ps = partos(lotes, d.cfg);
  const futuros = ps.filter((x) => emDias(x.data) >= -15);
  const meses = {};
  futuros.forEach((x) => { const k = x.data.slice(0, 7); (meses[k] = meses[k] || []).push(x); });

  /* prenhez das inseminações feitas no período */
  const grupos = {};
  let ins = 0, pr = 0, vz = 0;
  const somaGrupo = (nome, i, p, v) => {
    const g = (grupos[nome] = grupos[nome] || { i: 0, p: 0, v: 0 });
    g.i += i; g.p += p; g.v += v;
  };
  lotesIATF(lotes).forEach((l) => {
    const r = resultado(l);
    if (r.modo === "total") {
      const dia = l.datas.iatf.feito;
      if (!dia || dia < de || dia > ate) return;
      const i = cab(l);
      ins += i; pr += r.prenhas; vz += r.vazias;
      const nome = quebra === "lote" ? l.codigo : quebra === "touro" ? l.touro || "sem touro" : quebra === "inseminador" ? "sem inseminador" : catDe(l) === "novilha" ? "Novilhas" : "Vacas";
      somaGrupo(nome, i, r.prenhas, r.vazias);
      return;
    }
    doProtocolo(l).forEach((a) => {
      const dia = dataIAde(a, l);
      if (!dia || dia < de || dia > ate || a.s === "fora") return;
      const p = a.s === "prenha" ? 1 : 0, v = a.s === "vazia" ? 1 : 0;
      ins++; pr += p; vz += v;
      const nome = quebra === "lote" ? l.codigo
        : quebra === "touro" ? (a.touro || l.touro || "sem touro")
        : quebra === "inseminador" ? (a.inseminador || "sem inseminador")
        : catDe(l) === "novilha" ? "Novilhas" : "Vacas";
      somaGrupo(nome, 1, p, v);
    });
  });
  const listaGrupos = Object.entries(grupos).sort((a, b) => b[1].i - a[1].i);

  return (
    <Pagina titulo="Situação do rebanho" sub="Onde está cada animal dos lotes, a previsão de parto e a prenhez por período.">
      <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />

      <div className="estados">
        {ESTADOS.map((e) => (
          <div className="estado-card" key={e.k} style={{ "--cor": e.cor }}>
            <span className="numero-rot">{e.nome}</span>
            <span className="numero-val">{sit.total[e.k] || 0}</span>
          </div>
        ))}
      </div>
      <p className="aviso" style={{ marginTop: 0 }}>
        {totalAnimais} animais nos lotes. Cada vaca conta uma vez, pelo lote mais recente em que ela aparece.
      </p>

      {ondeId === "todas" && d.fazendas.length > 1 && (
        <section className="cartao">
          <h2>Por fazenda</h2>
          <div className="tabela-rolar">
            <table className="tabela">
              <thead><tr><th>Fazenda</th>{ESTADOS.map((e) => <th key={e.k}>{e.nome}</th>)}</tr></thead>
              <tbody>
                {d.fazendas.map((f) => (
                  <tr key={f.id}>
                    <td><b>{f.nome}</b></td>
                    {ESTADOS.map((e) => <td key={e.k}>{(sit.porFazenda[f.id] || {})[e.k] || "—"}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="cartao">
        <h2>Por lote</h2>
        <div className="tabela-rolar">
          <table className="tabela">
            <thead><tr><th>Lote</th><th>Fazenda</th><th>Etapa</th><th>Animais</th>{ESTADOS.slice(3).map((e) => <th key={e.k}>{e.nome.split(" ")[0]}</th>)}</tr></thead>
            <tbody>
              {lotes.filter((l) => sit.porLote[l.id]).map((l) => {
                const c = sit.porLote[l.id] || {};
                const prox = proximaEtapa(l);
                return (
                  <tr key={l.id}>
                    <td><a className="link" href={"#/lote/" + l.id}>{l.codigo}</a></td>
                    <td>{faz(l.fazendaId).nome}</td>
                    <td>{ehPrenhas(l) ? "lote de prenhas" : prox ? `próximo: ${prox.nome.toLowerCase()}` : l.apartadoEm ? "apartado" : "toque feito"}</td>
                    <td>{Object.values(c).reduce((s, v) => s + v, 0)}</td>
                    {ESTADOS.slice(3).map((e) => <td key={e.k}>{c[e.k] || "—"}</td>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="aviso">Lotes em que todas as vacas já estão num lote mais novo não aparecem aqui.</p>
      </section>

      <section className="cartao">
        <h2>Previsão de parto <span className="contador">{futuros.length} vacas</span></h2>
        <div className="numeros tres" style={{ marginBottom: 12 }}>
          {[30, 60, 90].map((n) => (
            <div className="numero" key={n}>
              <span className="numero-rot">Próximos {n} dias</span>
              <span className="numero-val">{futuros.filter((x) => emDias(x.data) >= 0 && emDias(x.data) <= n).length}</span>
            </div>
          ))}
        </div>
        {Object.keys(meses).length === 0 && <p className="vazio">Aparece quando houver prenhas com data de inseminação.</p>}
        {Object.entries(meses).sort().map(([k, lista]) => {
          const porLote = {};
          lista.forEach((x) => { porLote[x.lote.codigo] = (porLote[x.lote.codigo] || 0) + 1; });
          const aberto = mesAberto === k;
          return (
            <div className="mes-detalhe" key={k}>
              <button type="button" className="mes-cabeca" onClick={() => setMesAberto(aberto ? null : k)} aria-expanded={aberto}>
                <span className="mes-nome">{nomeMes(k + "-01")}</span>
                <span className="mes-lotes">{Object.entries(porLote).map(([c, n]) => `${c}: ${n}`).join(" · ")}</span>
                <span className="mes-n">{lista.length} <small>vacas</small></span>
              </button>
              {aberto && (
                <div className="tabela-rolar">
                  <table className="tabela">
                    <thead><tr><th>Vaca</th><th>Lote</th><th>Inseminada</th><th>Touro</th><th>Parto previsto</th></tr></thead>
                    <tbody>
                      {lista.map((x) => (
                        <tr key={x.n}>
                          <td><b>{x.n}</b></td><td>{x.lote.codigo}</td><td>{curto(x.ia)}</td><td>{x.touro || "—"}</td>
                          <td>{diaSemana(x.data)} {longo(x.data)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
        <p className="aviso">Contado em {GEST(d.cfg)} dias a partir da inseminação. Toque no mês para ver vaca por vaca.</p>
      </section>

      <section className="cartao">
        <h2>Prenhez das inseminações no período</h2>
        <div className="dupla">
          <div className="campo">
            <label htmlFor="sp-de">Inseminadas de</label>
            <input id="sp-de" type="date" value={de} onChange={(e) => setDe(e.target.value)} />
          </div>
          <div className="campo">
            <label htmlFor="sp-ate">até</label>
            <input id="sp-ate" type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
          </div>
        </div>
        <div className="numeros" style={{ marginBottom: 12 }}>
          <div className="numero">
            <span className="numero-rot">Inseminadas</span>
            <span className="numero-val">{ins}</span>
          </div>
          <div className="numero bom">
            <span className="numero-rot">Prenhas</span>
            <span className="numero-val">{pr}</span>
            <span className="numero-sub">{ins ? `${taxa(pr, ins)}% das inseminadas` : ""}</span>
          </div>
          <div className="numero ruim">
            <span className="numero-rot">Vazias</span>
            <span className="numero-val">{vz}</span>
            <span className="numero-sub">{ins - pr - vz > 0 ? `${ins - pr - vz} ainda sem toque` : ""}</span>
          </div>
          <div className="numero destaque">
            <span className="numero-rot">Taxa de prenhez</span>
            <span className="numero-val">{taxa(pr, pr + vz) === null ? "—" : taxa(pr, pr + vz) + "%"}</span>
            <span className="numero-sub">sobre as já tocadas</span>
          </div>
        </div>
        <div className="campo">
          <label>Separar por</label>
          <Abas itens={[{ id: "lote", nome: "Lote" }, { id: "touro", nome: "Touro" }, { id: "inseminador", nome: "Inseminador" }, { id: "categoria", nome: "Categoria" }]}
            valor={quebra} mudar={setQuebra} />
        </div>
        {listaGrupos.length === 0 && <p className="vazio">Nenhuma inseminação neste período.</p>}
        {listaGrupos.length > 0 && (
          <div className="tabela-rolar">
            <table className="tabela">
              <thead><tr><th>{quebra === "lote" ? "Lote" : quebra === "touro" ? "Touro" : quebra === "inseminador" ? "Inseminador" : "Categoria"}</th><th>Inseminadas</th><th>Prenhas</th><th>Vazias</th><th>Sem toque</th><th>Taxa</th></tr></thead>
              <tbody>
                {listaGrupos.map(([nome, g]) => (
                  <tr key={nome}>
                    <td><b>{nome}</b></td><td>{g.i}</td><td>{g.p}</td><td>{g.v}</td><td>{g.i - g.p - g.v || "—"}</td>
                    <td><b>{taxa(g.p, g.p + g.v) === null ? "—" : taxa(g.p, g.p + g.v) + "%"}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="aviso">Taxa = prenhas sobre as tocadas. Uma vaca inseminada duas vezes no período conta duas inseminações.</p>
      </section>
    </Pagina>
  );
}

/* --------------------------------------------- relatório do toque  */

const pctTxt = (v) => (v === null || v === undefined ? "—" : String(v).replace(".", ",") + "%");

/* barra 100% com prenhas e vazias lado a lado */
function BarraToque({ p, v, sem = 0 }) {
  const tot = p + v + sem || 1;
  return (
    <div className="rel-barra" role="img" aria-label={`${p} prenhas, ${v} vazias${sem ? `, ${sem} sem resultado` : ""}`}>
      {p > 0 && <span className="p" style={{ width: (p / tot) * 100 + "%" }} />}
      {v > 0 && <span className="v" style={{ width: (v / tot) * 100 + "%" }} />}
      {sem > 0 && <span className="s" style={{ width: (sem / tot) * 100 + "%" }} />}
    </div>
  );
}

function TabelaGrupo({ titulo, linhas }) {
  if (!linhas.length) return null;
  return (
    <section className="rel-bloco">
      <h3>{titulo}</h3>
      <table className="rel-tabela">
        <thead><tr><th>{titulo.replace("Por ", "")}</th><th>Tocadas</th><th>Prenhas</th><th>Vazias</th><th className="rel-col-barra">Prenhez</th></tr></thead>
        <tbody>
          {linhas.map((g) => (
            <tr key={g.nome}>
              <td><b>{g.nome}</b></td><td>{g.t}</td><td className="rel-p">{g.p}</td><td className="rel-v">{g.v}</td>
              <td className="rel-col-barra">
                <div className="rel-mini"><span style={{ width: (g.taxa || 0) + "%" }} /></div>
                <b>{pctTxt(g.taxa)}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/* o relatório em si: serve para a tela do sistema e para o link aberto sem senha */
export function RelatorioToqueVisao({ r }) {
  const [y, m, dd] = r.data.split("-").map(Number);
  const diaLongo = DIAS_LONGO[new Date(y, m - 1, dd).getDay()];
  const ordenados = [...r.lotes].sort((a, b) => (b.taxa || 0) - (a.taxa || 0));
  const maxParto = Math.max(1, ...r.partos.map((p) => p.qtd));
  const emitido = new Date(r.emitidoEm);

  return (
    <article className="rel">
      <header className="rel-topo">
        <img src="/logo.png" alt="" className="rel-logo" width="64" height="64" />
        <div className="rel-titulo">
          <p className="rel-marca">FABRO · Fruticultura e Agropecuária</p>
          <h1>Relatório de toque</h1>
          <p className="rel-sub">{diaLongo}, {longo(r.data)} · {r.fazendas.join(", ")} · {r.lotes.length} {r.lotes.length === 1 ? "lote" : "lotes"}</p>
        </div>
      </header>

      <section className="rel-destaque">
        <div className="rel-taxa">
          <span className="rel-rot">Prenhez geral</span>
          <span className="rel-taxa-n">{pctTxt(r.totais.taxa)}</span>
          <span className="rel-rot-sub">{r.totais.prenhas} prenhas em {r.totais.tocadas} tocadas</span>
        </div>
        <div className="rel-numeros">
          <div><span className="rel-n">{r.totais.tocadas}</span><span className="rel-rot">Tocadas</span></div>
          <div className="p"><span className="rel-n">{r.totais.prenhas}</span><span className="rel-rot">Prenhas</span></div>
          <div className="v"><span className="rel-n">{r.totais.vazias}</span><span className="rel-rot">Vazias</span></div>
          {r.totais.semResultado > 0 && <div><span className="rel-n">{r.totais.semResultado}</span><span className="rel-rot">Sem resultado</span></div>}
        </div>
        <BarraToque p={r.totais.prenhas} v={r.totais.vazias} />
        <p className="rel-legenda"><span className="ponto prenha" /> prenhas <span className="ponto vazia" /> vazias</p>
      </section>

      {r.lotes.length > 1 && (
        <section className="rel-bloco">
          <h3>Comparação entre os lotes</h3>
          {ordenados.map((l) => (
            <div className="rel-comp" key={l.id}>
              <span className="rel-comp-nome"><b>{l.codigo}</b> <small>{l.fazenda}</small></span>
              <div className="rel-comp-barra">
                <span style={{ width: (l.taxa || 0) + "%" }} />
                {r.totais.taxa !== null && <i className="rel-media" style={{ left: r.totais.taxa + "%" }} />}
              </div>
              <span className="rel-comp-n">{pctTxt(l.taxa)}</span>
            </div>
          ))}
          <p className="rel-nota">Linha tracejada: prenhez geral do dia ({pctTxt(r.totais.taxa)}).</p>
        </section>
      )}

      <section className="rel-lotes">
        {r.lotes.map((l) => (
          <div className="rel-lote" key={l.id}>
            <div className="rel-lote-topo">
              <div>
                <h3>{l.codigo}</h3>
                <p>{l.fazenda}{l.pasto ? ` · ${l.pasto}` : ""} · {l.categoria}</p>
              </div>
              <span className="rel-lote-taxa">{pctTxt(l.taxa)}</span>
            </div>
            <BarraToque p={l.prenhas} v={l.vazias} sem={l.semResultado} />
            <div className="rel-lote-nums">
              <span><b>{l.tocadas}</b> tocadas</span>
              <span className="rel-p"><b>{l.prenhas}</b> prenhas</span>
              <span className="rel-v"><b>{l.vazias}</b> vazias</span>
              {l.semResultado > 0 && <span><b>{l.semResultado}</b> sem resultado</span>}
            </div>
            {(l.prenhasNoLote > 0 || l.refugo > 0) && (
              <p className="rel-nota" style={{ marginTop: 0, marginBottom: 8 }}>
                Fora do protocolo, no mesmo lote: {[l.prenhasNoLote ? `${l.prenhasNoLote} já prenhas` : "", l.refugo ? `${l.refugo} refugo` : ""].filter(Boolean).join(" e ")}.
                Total no lote: {l.totalLote}.
              </p>
            )}
            <dl className="rel-ficha">
              {l.touro && <><dt>Touro</dt><dd>{l.touro}</dd></>}
              {l.ia && <><dt>Inseminação</dt><dd>{longo(l.ia)}</dd></>}
              {l.diasGestacao !== null && <><dt>Dias no toque</dt><dd>{l.diasGestacao} dias de prenhez</dd></>}
              {l.ecc && <><dt>Escore</dt><dd>{l.ecc}</dd></>}
              {l.horario && <><dt>Manejo</dt><dd>{l.horario}</dd></>}
            </dl>
            {l.listaVazias.length > 0 && (
              <div className="rel-numeros-lista">
                <span className="rel-rot">Vazias, para ressincronizar</span>
                <p>{l.listaVazias.join(" · ")}</p>
              </div>
            )}
            {l.listaPrenhas.length > 0 && (
              <details className="rel-numeros-lista">
                <summary className="rel-rot">Ver os números das {l.listaPrenhas.length} prenhas</summary>
                <p>{l.listaPrenhas.join(" · ")}</p>
              </details>
            )}
            {l.modo === "total" && <p className="rel-nota">Lançado só no total, sem os números das vacas.</p>}
          </div>
        ))}
      </section>

      <div className="rel-grupos">
        {r.grupos.touro.length > 0 && <TabelaGrupo titulo="Por touro" linhas={r.grupos.touro} />}
        {r.grupos.inseminador.some((g) => g.nome !== "Não informado") && <TabelaGrupo titulo="Por inseminador" linhas={r.grupos.inseminador} />}
        {r.grupos.categoria.length > 1 && <TabelaGrupo titulo="Por categoria" linhas={r.grupos.categoria} />}
        {r.grupos.ecc.some((g) => g.nome !== "Sem escore") && <TabelaGrupo titulo="Por escore" linhas={r.grupos.ecc} />}
      </div>

      {r.partos.length > 0 && (
        <section className="rel-bloco">
          <h3>Partos previstos das prenhas</h3>
          {r.partos.map((p) => (
            <div className="rel-comp" key={p.mes}>
              <span className="rel-comp-nome"><b>{nomeMes(p.mes + "-01")}</b></span>
              <div className="rel-comp-barra parto"><span style={{ width: (p.qtd / maxParto) * 100 + "%" }} /></div>
              <span className="rel-comp-n">{p.qtd}</span>
            </div>
          ))}
          <p className="rel-nota">Contado em {r.gestacao} dias a partir da inseminação de cada vaca.</p>
        </section>
      )}

      <footer className="rel-rodape">
        Emitido em {longo(emitido.toISOString().slice(0, 10))} às {String(emitido.getHours()).padStart(2, "0")}:{String(emitido.getMinutes()).padStart(2, "0")}
        {r.autor ? ` por ${r.autor}` : ""} · Controle de Lotes Fabro
      </footer>
    </article>
  );
}

/* tela do relatório dentro do sistema: escolhe o dia, imprime, copia e gera o link */
function PaginaRelatorioToque({ d, eu, dataRota }) {
  const dias = diasDeToque(d);
  const [data, setData] = useState(dataRota && dias.includes(dataRota) ? dataRota : dias[0] || "");
  const [link, setLink] = useState(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState("");
  const [copiado, setCopiado] = useState("");

  if (!dias.length) {
    return (
      <Pagina titulo="Relatório de toque" voltar={{ h: "#/manejo", nome: "Manejo" }} estreita>
        <p className="vazio">Ainda não tem toque lançado. O relatório aparece aqui depois que você lançar o resultado do toque de um lote.</p>
      </Pagina>
    );
  }
  const r = montarRelatorioToque(d, data, eu.nome);

  const gerarLink = async () => {
    setGerando(true); setErro("");
    try {
      const resp = await api.compartilhar(r);
      if (resp.ok) setLink(`${window.location.origin}/#/ver/${resp.j.id}`);
      else setErro((resp.j && resp.j.erro) || "Não deu para gerar o link agora.");
    } catch { setErro("Sem internet agora. O link precisa de conexão."); }
    setGerando(false);
  };
  const copiar = async (txt, qual) => {
    try { await navigator.clipboard.writeText(txt); setCopiado(qual); setTimeout(() => setCopiado(""), 2000); } catch { /* copia na mão */ }
  };

  return (
    <div className="pagina rel-pagina">
      <div className="rel-acoes nao-imprimir">
        <a className="voltar" href="#/manejo"><Icone n="voltar" t={18} />Manejo</a>
        <div className="linha-form">
          <div className="campo cresce">
            <label htmlFor="rel-dia">Toque do dia</label>
            <select id="rel-dia" value={data} onChange={(e) => { setData(e.target.value); setLink(null); }}>
              {dias.map((x) => <option key={x} value={x}>{diaSemana(x)} {longo(x)} · {lotesDoToque(d, x).map((l) => l.codigo).join(", ")}</option>)}
            </select>
          </div>
        </div>
        <div className="botoes">
          <button type="button" onClick={gerarLink} disabled={gerando}><Icone n="seta" t={16} />{gerando ? "Gerando…" : "Gerar link para mandar"}</button>
          <button type="button" className="fantasma" onClick={() => window.print()}><Icone n="baixar" t={16} />Imprimir ou salvar PDF</button>
          <button type="button" className="fantasma" onClick={() => copiar(textoRelatorioToque(r), "texto")}>{copiado === "texto" ? "Copiado" : "Copiar resumo para o WhatsApp"}</button>
        </div>
        {erro && <p className="erro-texto">{erro}</p>}
        {link && (
          <div className="rel-link">
            <span className="rel-rot">Link do relatório, abre sem senha</span>
            <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Link do relatório" />
            <div className="botoes">
              <button type="button" className="mini" onClick={() => copiar(link, "link")}>{copiado === "link" ? "Copiado" : "Copiar link"}</button>
              <a className="botao mini fantasma" href={"https://wa.me/?text=" + encodeURIComponent(`Relatório do toque de ${longo(r.data)}: ${link}`)} target="_blank" rel="noreferrer">Mandar no WhatsApp</a>
              <a className="botao mini fantasma" href={link} target="_blank" rel="noreferrer">Abrir</a>
            </div>
            <p className="aviso">O link mostra o relatório como está agora. Se mudar algum resultado, gere um link novo.</p>
          </div>
        )}
      </div>
      <RelatorioToqueVisao r={r} />
    </div>
  );
}

/* --------------------------------------------- importar inseminações  */

function TrocaPlanilha({ importar }) {
  return (
    <div className="troca-planilha">
      <Abas itens={[{ id: "exp", nome: "Exportar" }, { id: "imp", nome: "Importar inseminações" }]}
        valor={importar ? "imp" : "exp"} mudar={(v) => ir(v === "imp" ? "#/importar" : "#/exportar")} />
    </div>
  );
}

const MODELO_IMPORTACAO =
  "Lote;Animal;Data da inseminacao;Touro;Inseminador;Observacao\n" +
  "PM1;505;20/10/2026;Camarada FIV;Joao;\n" +
  "PM1;506;20/10/2026;Camarada FIV;Joao;perdeu o implante\n";

const semAcento = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/* aceita 20/10/2026, 20/10/26, 2026-10-20 e o número de data do Excel */
function lerData(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const ano = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${ano}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  if (/^\d{5}$/.test(s)) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return dt.toISOString().slice(0, 10);
  }
  return null;
}

function lerPlanilha(texto) {
  const linhas = texto.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (!linhas.length) return [];
  const sep = linhas[0].includes("\t") ? "\t" : linhas[0].includes(";") ? ";" : ",";
  const cab = linhas[0].split(sep).map(semAcento);
  const achar = (...nomes) => cab.findIndex((c) => nomes.some((n) => c.startsWith(n)));
  let col = { lote: achar("lote"), n: achar("animal", "numero", "brinco", "vaca"), data: achar("data"), touro: achar("touro"), ins: achar("insemin"), obs: achar("obs") };
  let inicio = 1;
  if (col.lote < 0 || col.n < 0) { col = { lote: 0, n: 1, data: 2, touro: 3, ins: 4, obs: 5 }; inicio = 0; }
  return linhas.slice(inicio).map((l, i) => {
    const c = l.split(sep).map((x) => x.trim().replace(/^"|"$/g, ""));
    const pega = (k) => (col[k] >= 0 ? c[col[k]] || "" : "");
    return { linha: i + inicio + 1, lote: pega("lote"), n: pega("n"), dataTxt: pega("data"), data: lerData(pega("data")), touro: pega("touro"), inseminador: pega("ins"), obs: pega("obs") };
  }).filter((r) => r.lote || r.n);
}

function ImportarInseminacoes({ d, salvar }) {
  const [texto, setTexto] = useState("");
  const [incluir, setIncluir] = useState(true);
  const [marcarLote, setMarcarLote] = useState(true);
  const [feito, setFeito] = useState(null);

  const loteDoCodigo = (c) => d.lotes.find((l) => !ehPrenhas(l) && semAcento(l.codigo) === semAcento(c));
  const linhas = lerPlanilha(texto).map((r) => {
    const l = loteDoCodigo(r.lote);
    const a = l ? l.animais.find((x) => x.n === r.n) : null;
    let status = "ok", msg = "vai lançar";
    if (!l) { status = "erro"; msg = `lote ${r.lote || "(vazio)"} não existe`; }
    else if (!r.n) { status = "erro"; msg = "sem número do animal"; }
    else if (!r.data) { status = "erro"; msg = r.dataTxt ? `data "${r.dataTxt}" não entendida` : "sem data"; }
    else if (!a) { status = incluir ? "aviso" : "erro"; msg = incluir ? `não está no ${l.codigo}, vai ser incluída` : `não está no ${l.codigo}, vai ser ignorada`; }
    else if (a.dataIA && a.dataIA !== r.data) { status = "aviso"; msg = `já tinha inseminação em ${curto(a.dataIA)}, vai trocar`; }
    return { ...r, l, a, status, msg };
  });
  const validas = linhas.filter((r) => r.status !== "erro");

  const lerArquivo = (e) => {
    const arq = e.target.files && e.target.files[0];
    if (!arq) return;
    const leitor = new FileReader();
    leitor.onload = () => { setTexto(String(leitor.result || "")); setFeito(null); };
    leitor.readAsText(arq, "utf-8");
  };
  const baixarModelo = () => {
    const b = new Blob(["﻿" + MODELO_IMPORTACAO], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = "modelo-inseminacoes.csv";
    a.click();
  };

  const importar = () => {
    if (!validas.length) return;
    const porLote = {};
    validas.forEach((r) => { (porLote[r.l.id] = porLote[r.l.id] || []).push(r); });
    const lotes = d.lotes.map((l) => {
      const rs = porLote[l.id];
      if (!rs) return l;
      let animais = [...l.animais];
      rs.forEach((r) => {
        const ext = { dataIA: r.data, ...(r.touro ? { touro: r.touro } : {}), ...(r.inseminador ? { inseminador: r.inseminador } : {}) };
        const i = animais.findIndex((a) => a.n === r.n);
        if (i >= 0) {
          animais[i] = { ...animais[i], ...ext, ...(r.obs ? { obs: [animais[i].obs, r.obs].filter(Boolean).join(" · ") } : {}) };
        } else {
          animais.push({ n: r.n, s: "", entrou: r.data, ...ext, ...(r.obs ? { obs: r.obs } : {}) });
        }
      });
      let datas = l.datas;
      if (marcarLote && !l.datas.iatf.feito) {
        const cont = {};
        rs.forEach((r) => { cont[r.data] = (cont[r.data] || 0) + 1; });
        const dia = Object.entries(cont).sort((a, b) => b[1] - a[1])[0][0];
        datas = { ...l.datas, iatf: { ...l.datas.iatf, feito: dia } };
      }
      const touros = [...new Set(rs.map((r) => r.touro).filter(Boolean))];
      return { ...l, animais, datas, touro: l.touro || (touros.length === 1 ? touros[0] : l.touro) };
    });
    salvar({ ...d, lotes });
    setFeito({ qtd: validas.length, lotes: Object.keys(porLote).length });
    setTexto("");
  };

  return (
    <>
      <section className="cartao">
        <h2>1. Baixe o modelo e preencha no Excel</h2>
        <p className="hist" style={{ marginTop: 0 }}>
          Uma linha por vaca: lote, número do animal, data da inseminação, touro, inseminador e observação. O nome do lote
          tem que ser igual ao do sistema.
        </p>
        <div className="botoes" style={{ marginTop: 10 }}>
          <button type="button" onClick={baixarModelo}><Icone n="baixar" t={18} />Baixar modelo de planilha</button>
        </div>
        <p className="aviso">
          Lotes no sistema: {lotesIATF(d.lotes).map((l) => l.codigo).join(", ") || "nenhum"}.
          Salve no Excel como "CSV (separado por vírgulas)", ou copie as linhas do Excel e cole no passo 2.
        </p>
      </section>

      <section className="cartao">
        <h2>2. Traga a planilha</h2>
        <input type="file" accept=".csv,.txt,text/csv,text/plain" onChange={lerArquivo} aria-label="Arquivo da planilha" />
        <textarea rows={6} value={texto} onChange={(e) => { setTexto(e.target.value); setFeito(null); }}
          placeholder={"ou cole aqui as linhas copiadas do Excel\nLote	Animal	Data	Touro	Inseminador"} style={{ marginTop: 10 }} />
        <label className="marcador" style={{ margin: "12px 0 6px" }}>
          <input type="checkbox" checked={incluir} onChange={(e) => setIncluir(e.target.checked)} />
          Incluir no lote as vacas que ainda não estão nele
        </label>
        <label className="marcador" style={{ margin: "6px 0 0" }}>
          <input type="checkbox" checked={marcarLote} onChange={(e) => setMarcarLote(e.target.checked)} />
          Marcar a inseminação do lote como feita (no dia que mais aparece), se ainda não estiver
        </label>
      </section>

      {feito && <p className="faixa-ok">{feito.qtd} inseminações lançadas em {feito.lotes} {feito.lotes === 1 ? "lote" : "lotes"}.</p>}

      {linhas.length > 0 && (
        <section className="cartao">
          <h2>3. Confira antes de lançar</h2>
          <p className="hist" style={{ marginTop: 0 }}>
            {validas.length} de {linhas.length} linhas vão ser lançadas
            {linhas.length - validas.length > 0 && <span className="alerta-texto">, {linhas.length - validas.length} com problema</span>}.
          </p>
          <div className="tabela-rolar">
            <table className="tabela">
              <thead><tr><th>Linha</th><th>Lote</th><th>Animal</th><th>Data</th><th>Touro</th><th>Inseminador</th><th>Situação</th></tr></thead>
              <tbody>
                {linhas.map((r) => (
                  <tr key={r.linha} className={"imp-" + r.status}>
                    <td>{r.linha}</td><td>{r.lote}</td><td><b>{r.n}</b></td><td>{r.data ? curto(r.data) : r.dataTxt}</td>
                    <td>{r.touro || "—"}</td><td>{r.inseminador || "—"}</td><td>{r.msg}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="botoes" style={{ marginTop: 12 }}>
            <button type="button" onClick={importar} disabled={!validas.length}>Lançar {validas.length} inseminações</button>
          </div>
        </section>
      )}
    </>
  );
}

/* -------------------------------------------------------------- exportar  */

/* ------------------------------------------- planilha das fases do protocolo  */

/* uma aba por fase, uma linha por animal; datas saem como data de verdade no Excel */
function montarPlanilhasFases(d, faz, { fazenda, de, ate }) {
  const dt = (iso) => (iso ? { data: iso } : "");
  const refLote = (l) => l.datas.d0.feito || l.datas.d0.prev || l.criadoEm || "";
  const lotes = lotesIATF(d.lotes)
    .filter((l) => fazenda === "todas" || l.fazendaId === fazenda)
    .filter((l) => (!de || refLote(l) >= de) && (!ate || refLote(l) <= ate))
    .sort((a, b) => refLote(a).localeCompare(refLote(b)) || a.codigo.localeCompare(b.codigo));
  const num = (n) => (/^\d+$/.test(n) ? Number(n) : n);
  const situacaoEtapa = (l, k) => (l.datas[k].feito ? "feito" : previsoes(l, d.cfg)[k] ? "previsto" : "");
  const dataEtapa = (l, k) => l.datas[k].feito || previsoes(l, d.cfg)[k] || null;
  const conferido = (l, k, n) => {
    const c = (l.conf || {})[k];
    if (!c) return "";
    return c.presentes.includes(n) ? "sim" : c.ausentes.includes(n) ? "não passou" : "";
  };
  /* cada lote: uma linha por animal com número, e uma linha para as cabeças sem número */
  const linhasDo = (l, montar) => {
    /* as fases do protocolo só têm quem foi protocolado; prenhas e refugo do lote ficam no resumo */
    const r = doProtocolo(l).filter((a) => a.s !== "fora").map((a) => montar(a));
    if (Number(l.cabecas) > 0) r.push(montar({ n: `sem número (${l.cabecas} cabeças)`, s: "" }, true));
    return r;
  };
  const base = (l) => [faz(l.fazendaId).nome, l.codigo, catDe(l) === "novilha" ? "Novilha" : "Vaca"];

  const { ciclos, rodada } = montarCiclos(d.lotes);
  const resumo = [["Fazenda", "Lote", "Categoria", "Rodada", "Local", "IATF", "Prenhas no lote", "Refugo", "Total no lote", "Escore", "Protocolo (D0)", "Situação", "Retirada", "Situação", "Inseminação", "Situação", "Toque", "Situação", "Touro", "Prenhas", "Vazias", "Taxa de prenhez (%)", "Observação"]];
  lotes.forEach((l) => {
    const r = resultado(l);
    resumo.push([
      ...base(l).slice(0, 2), base(l)[2], `IATF ${rodada[l.id] || 1}`, l.pasto || "", cab(l), qtdGrupo(l, "prenha") || "", qtdGrupo(l, "refugo") || "", totalLote(l), l.ecc ? Number(l.ecc) : "",
      dt(dataEtapa(l, "d0")), situacaoEtapa(l, "d0"), dt(dataEtapa(l, "retirada")), situacaoEtapa(l, "retirada"),
      dt(dataEtapa(l, "iatf")), situacaoEtapa(l, "iatf"), dt(dataEtapa(l, "dg")), situacaoEtapa(l, "dg"),
      l.touro || "", r.avaliadas ? r.prenhas : "", r.avaliadas ? r.vazias : "", taxa(r.prenhas, r.avaliadas) ?? "", l.obs || "",
    ]);
  });

  const protocolo = [["Fazenda", "Lote", "Categoria", "Animal", "Data do protocolo (D0)", "Situação", "Escore do lote", "Local", "Conferida no curral", "Observação do animal"]];
  lotes.forEach((l) => linhasDo(l, (a) => [
    ...base(l), num(a.n), dt(dataEtapa(l, "d0")), situacaoEtapa(l, "d0"), l.ecc ? Number(l.ecc) : "", l.pasto || "", conferido(l, "d0", a.n), a.obs || "",
  ]).forEach((x) => protocolo.push(x)));

  const retirada = [["Fazenda", "Lote", "Categoria", "Animal", "Data da retirada", "Situação", "Dia do protocolo", "Conferida no curral", "Observação do animal"]];
  lotes.forEach((l) => linhasDo(l, (a) => [
    ...base(l), num(a.n), dt(dataEtapa(l, "retirada")), situacaoEtapa(l, "retirada"), diaD(l, d.cfg, "retirada"), conferido(l, "retirada", a.n), a.obs || "",
  ]).forEach((x) => retirada.push(x)));

  const insem = [["Fazenda", "Lote", "Categoria", "Animal", "Data da inseminação", "Situação", "Touro", "Inseminador", "Dia do protocolo", "Conferida no curral", "Observação do animal"]];
  lotes.forEach((l) => linhasDo(l, (a) => [
    ...base(l), num(a.n), dt(a.dataIA || dataEtapa(l, "iatf")), a.dataIA || l.datas.iatf.feito ? "feito" : situacaoEtapa(l, "iatf"),
    a.touro || l.touro || "", a.inseminador || "", diaD(l, d.cfg, "iatf"), conferido(l, "iatf", a.n), a.obs || "",
  ]).forEach((x) => insem.push(x)));

  const toque = [["Fazenda", "Lote", "Categoria", "Animal", "Data do toque", "Situação", "Resultado", "Inseminada em", "Dias de prenhez no toque", "Parto previsto", "Touro", "Conferida no curral", "Observação do animal"]];
  lotes.forEach((l) => {
    const r = resultado(l);
    const dataToque = dataEtapa(l, "dg");
    linhasDo(l, (a, semNumero) => {
      const ia = a.dataIA || l.datas.iatf.feito || null;
      const res = semNumero && r.modo === "total" ? `${r.prenhas} prenhas, ${r.vazias} vazias (no total)` : SITUACAO[a.s || ""];
      return [
        ...base(l), num(a.n), dt(dataToque), situacaoEtapa(l, "dg"), res, dt(ia),
        ia && l.datas.dg.feito ? entreDias(ia, l.datas.dg.feito) : "",
        a.s === "prenha" && ia ? dt(somaDias(ia, GEST(d.cfg))) : "",
        a.touro || l.touro || "", conferido(l, "dg", a.n), a.obs || "",
      ];
    }).forEach((x) => toque.push(x));
    /* lote lançado só no total, sem números */
    if (r.modo === "total" && !Number(l.cabecas) && l.animais.length) {
      toque.push([...base(l), "total do lote", dt(dataToque), situacaoEtapa(l, "dg"), `${r.prenhas} prenhas, ${r.vazias} vazias`, "", "", "", l.touro || "", "", ""]);
    }
  });

  const manejos = [["Fazenda", "Lote", "Fase", "Dia", "Começou", "Terminou", "Duração", "Animais", "Animais por hora", "Veio de", "Foi para", "Observação"]];
  lotes.forEach((l) => Object.entries(l.manejos || {}).forEach(([k, m]) => {
    const t = minutos(m.inicio, m.fim);
    const et = ETAPAS.find((e) => e.k === k);
    manejos.push([faz(l.fazendaId).nome, l.codigo, et ? et.nome : k, dt(m.data), m.inicio || "", m.fim || "", duracao(t),
      Number(m.qtd) || "", ritmo(Number(m.qtd), t) || "", m.de || "", m.para || "", m.obs || ""]);
  }));

  /* um ciclo por linha: cada IATF e o DG final somado */
  const ids = new Set(lotes.map((l) => l.id));
  const doFiltro = ciclos.filter((c) => c.lotes.some((l) => ids.has(l.id))).sort((a, b) => (a.inicio || "").localeCompare(b.inicio || ""));
  const nRod = Math.max(RODADAS_DO_CICLO, ...doFiltro.map((c) => c.rodadas.length));
  const cabCiclo = ["Fazenda", "Ciclo", "Categoria", "Começou", "Situação", "Vacas no ciclo"];
  for (let i = 1; i <= nRod; i++) cabCiclo.push(`IATF ${i}: lotes`, `IATF ${i}: vacas`, `IATF ${i}: prenhas`, `IATF ${i}: taxa (%)`);
  cabCiclo.push("Prenhas no total", "Vazias no fim", "Taxa final (%)", "DG final");
  const cicloLinhas = [cabCiclo];
  doFiltro.forEach((c) => {
    const linha = [faz(c.fazendaId).nome, c.nome, c.categoria === "novilha" ? "Novilha" : "Vaca", dt(c.inicio), STATUS_CICLO[c.status].nome, c.entraram];
    for (let i = 1; i <= nRod; i++) {
      const x = c.rodadas.find((r) => r.n === i);
      linha.push(x ? x.lotes.map((l) => l.codigo).join(", ") : "", x ? x.protocoladas : "", x && x.avaliadas ? x.prenhas : "", x && x.taxa !== null ? x.taxa : "");
    }
    const fechado = c.status === "concluido";
    linha.push(c.prenhas, fechado ? c.vaziasFinais : "", fechado && c.taxaFinal !== null ? c.taxaFinal : "", dt(c.fim));
    cicloLinhas.push(linha);
  });

  return {
    lotes: lotes.length,
    abas: [
      { nome: "Resumo por lote", linhas: resumo },
      { nome: "Ciclos", linhas: cicloLinhas },
      { nome: "Protocolo D0", linhas: protocolo },
      { nome: "Retirada", linhas: retirada },
      { nome: "Inseminação", linhas: insem },
      { nome: "Toque", linhas: toque },
      { nome: "Manejos", linhas: manejos },
    ],
  };
}

/* ------------------------------------------------ planilha de um lote  */

const numeroOrdem = (n) => { const v = parseInt(String(n).replace(/\D/g, ""), 10); return isNaN(v) ? Infinity : v; };
const horaAgora = () => { const a = new Date(); return `${String(a.getHours()).padStart(2, "0")}:${String(a.getMinutes()).padStart(2, "0")}`; };

/* planilha desenhada de um lote: resumo, animais com todas as etapas, prenhas e vazias */
function montarPlanilhaLote(d, faz, l) {
  const est = estoqueDe(d);
  const nomeProd = (pid) => est.produtos.find((p) => p.id === pid) || { nome: "produto", unidade: "un" };
  const r = resultado(l);
  const tx = taxa(r.prenhas, r.avaliadas);
  const fazNome = faz(l.fazendaId).nome;
  const prenhasLote = ehPrenhas(l);
  const cat = prenhasLote ? "Lote de prenhas" : catDe(l) === "novilha" ? "Novilhas" : "Vacas";
  const p = previsoes(l, d.cfg);
  const dt = (iso) => (iso ? { data: iso } : "");
  const emitido = `${longo(hojeISO())} às ${horaAgora()}`;
  const conferido = (k, n) => {
    const c = (l.conf || {})[k];
    if (!c) return "";
    return c.presentes.includes(n) ? "sim" : c.ausentes.includes(n) ? "não passou" : "";
  };
  const vivos = l.animais.filter((a) => a.s !== "fora");
  const touros = [...new Set(l.animais.map((a) => a.touro || l.touro).filter(Boolean))];
  const inseminadores = [...new Set(l.animais.map((a) => a.inseminador).filter(Boolean))];
  const prox = proximaEtapa(l);

  /* ---------- aba Resumo do lote */
  const R = [], mR = [], hR = {};
  const add = (linha, altura) => { R.push(linha); if (altura) hR[R.length - 1] = altura; return R.length - 1; };
  const junta = (lin, c1, c2) => mR.push(`${coluna(c1)}${lin + 1}:${coluna(c2)}${lin + 1}`);
  const NC = 8;
  const cheia = (v, e, altura) => { const i = add([{ v, e }, ...Array(NC - 1).fill({ v: "", e })], altura); junta(i, 0, NC - 1); return i; };

  cheia("FABRO · CONTROLE DE LOTES", "marca", 16);
  cheia(`Lote ${l.codigo}`, "titulo", 36);
  cheia(`${fazNome} · ${l.pasto || "sem local"} · ${cat} · ${cab(l)} na IATF${totalLote(l) > cab(l) ? ` · ${totalLote(l)} no lote` : ""}`, "subtitulo", 20);
  add([], 8);

  const kpis = [
    [prenhasLote ? "ANIMAIS" : "NA IATF", cab(l), "kpi"],
    ["PRENHEZ", tx === null ? "—" : tx, tx === null ? "kpi" : "kpiPct"],
    ["PRENHAS", r.avaliadas || prenhasLote ? (prenhasLote ? cab(l) : r.prenhas) : "—", "kpiBom"],
    ["VAZIAS", r.avaliadas ? r.vazias : "—", "kpiRuim"],
  ];
  /* quatro quadros do mesmo tamanho: colunas A-B, C-D, E-F e G (a H fica livre) */
  const faixas = [[0, 1], [2, 3], [4, 5], [6, 6]];
  const lr = add([], 20), lv = add([], 40);
  kpis.forEach(([rot, v, e], i) => {
    const [c1, c2] = faixas[i];
    for (let c = c1; c <= c2; c++) {
      R[lr][c] = { v: c === c1 ? rot : "", e: "kpiRot" };
      R[lv][c] = { v: c === c1 ? v : "", e };
    }
    if (c2 > c1) { junta(lr, c1, c2); junta(lv, c1, c2); }
  });
  add([], 10);

  cheia("Dados do lote", "secao", 24);
  const par = (r1, v1, r2, v2) => {
    const i = add([{ v: r1, e: "rot" }, { v: v1, e: "val" }, { v: "", e: "val" }, "", { v: r2, e: "rot" }, { v: v2, e: "val" }, { v: "", e: "val" }, { v: "", e: "val" }], 20);
    junta(i, 1, 2); junta(i, 5, 7);
  };
  par("Fazenda", fazNome, "Local", l.pasto || "sem local");
  if (!prenhasLote && totalLote(l) > cab(l)) {
    par("Total no lote", `${totalLote(l)} cabeças`, "Fora da IATF", [qtdGrupo(l, "prenha") ? `${qtdGrupo(l, "prenha")} prenhas` : "", qtdGrupo(l, "refugo") ? `${qtdGrupo(l, "refugo")} refugo` : ""].filter(Boolean).join(" e "));
  }
  par("Categoria", cat, "Escore", l.ecc || "—");
  par("Touro", touros.join(", ") || "—", "Inseminador", inseminadores.join(", ") || "—");
  par("Criado em", l.criadoEm ? longo(l.criadoEm) : "—", "Situação",
    prenhasLote ? "lote de prenhas" : l.apartadoEm ? `apartado em ${longo(l.apartadoEm)}` : prox ? `próximo: ${prox.nome.toLowerCase()}` : "ciclo concluído");
  if (l.obs) { const i = add([{ v: "Observação", e: "rot" }, ...Array(NC - 1).fill({ v: "", e: "val" })], 20); R[i][1] = { v: l.obs, e: "val" }; junta(i, 1, NC - 1); }
  add([], 10);

  if (!prenhasLote) {
    cheia("Etapas do protocolo", "secao", 24);
    add(["Etapa", "Dia", "Previsto", "Feito em", "Situação", "Conferidos", "Manejo", "Saiu do estoque"].map((v) => ({ v, e: "cab" })), 28);
    ETAPAS.forEach((e, i) => {
      const feito = l.datas[e.k].feito;
      const z = i % 2 ? "Z" : "";
      const c = (l.conf || {})[e.k];
      const m = (l.manejos || {})[e.k];
      const saiu = est.movs.filter((x) => x.auto && x.tipo === "saida" && !x.estornadoEm && x.loteId === l.id && x.etapa === e.k)
        .map((x) => `${fmtQtd(x.qtd)} ${UNIDADES[nomeProd(x.produtoId).unidade]} ${nomeProd(x.produtoId).nome.toLowerCase()}`).join(", ");
      add([
        { v: e.nome, e: "etapa" + z },
        { v: diaD(l, d.cfg, e.k), e: "txtC" + z },
        { v: dt(p[e.k]), e: "data" + z },
        { v: dt(feito), e: feito ? "dataFeita" : "txtC" + z },
        { v: feito ? "feito" : p[e.k] ? (emDias(p[e.k]) < 0 ? "atrasado" : "previsto") : "—", e: feito ? "feito" : p[e.k] ? "previsto" : "txtC" + z },
        { v: c ? `${c.presentes.length} de ${c.total}` : "", e: "txtC" + z },
        { v: m ? [m.inicio && m.fim ? `${m.inicio} às ${m.fim}` : "", m.qtd ? `${m.qtd} animais` : "", m.para ? `para ${m.para}` : ""].filter(Boolean).join(" · ") : "", e: "txt" + z },
        { v: saiu, e: "txt" + z },
      ], 22);
    });
    add([], 10);
  }

  if (r.avaliadas > 0) {
    cheia("Resultado do toque", "secao", 24);
    add(["Tocadas", "Prenhas", "Vazias", "Sem resultado", "Taxa de prenhez", "Data do toque", "Dias no toque", ""].map((v, i) => ({ v, e: i < 7 ? "cab" : "normal" })), 28);
    add([
      { v: r.avaliadas, e: "total" }, { v: r.prenhas, e: "prenha" }, { v: r.vazias, e: "vazia" },
      { v: r.modo === "individual" ? vivos.filter((a) => !a.s).length : Math.max(0, cab(l) - r.avaliadas), e: "total" },
      { v: tx, e: "pct" }, { v: dt(l.datas.dg.feito), e: "data" },
      { v: l.datas.iatf.feito && l.datas.dg.feito ? entreDias(l.datas.iatf.feito, l.datas.dg.feito) : "", e: "total" },
    ], 24);
    add([], 10);
  }

  const partosL = vivos.filter((a) => a.s === "prenha" && (a.dataIA || l.datas.iatf.feito))
    .map((a) => somaDias(a.dataIA || l.datas.iatf.feito, GEST(d.cfg))).sort();
  if (partosL.length) {
    cheia("Previsão de parto", "secao", 24);
    add(["Mês", "Vacas", "Primeiro parto", "Último parto"].map((v) => ({ v, e: "cab" })), 26);
    const meses = {};
    partosL.forEach((x) => { (meses[x.slice(0, 7)] = meses[x.slice(0, 7)] || []).push(x); });
    Object.entries(meses).sort().forEach(([k, lista], i) => {
      const z = i % 2 ? "Z" : "";
      add([{ v: nomeMes(k + "-01"), e: "etapa" + z }, { v: lista.length, e: "num" + z }, { v: dt(lista[0]), e: "data" + z }, { v: dt(lista[lista.length - 1]), e: "data" + z }], 20);
    });
    add([{ v: "Total", e: "totalTxt" }, { v: partosL.length, e: "total" }, { v: dt(partosL[0]), e: "dataFeita" }, { v: dt(partosL[partosL.length - 1]), e: "dataFeita" }], 22);
    add([], 10);
  }
  cheia(`Gerado em ${emitido}. Datas em amarelo são previstas, em verde já foram feitas. Parto contado em ${GEST(d.cfg)} dias da inseminação.`, "nota");

  const abaResumo = {
    nome: "Resumo do lote", celulas: R, mesclar: mR, alturas: hR, cor: "0A5C30",
    larguras: [18, 9, 14, 14, 13, 13, 28, 40], paisagem: true,
  };

  /* ---------- aba Animais (todas as etapas lado a lado) */
  const A = [], mA = [], hA = {};
  const NA = 15;
  const addA = (linha, altura) => { A.push(linha); if (altura) hA[A.length - 1] = altura; return A.length - 1; };
  const juntaA = (lin, c1, c2) => mA.push(`${coluna(c1)}${lin + 1}:${coluna(c2)}${lin + 1}`);
  const cheiaA = (v, e, altura) => { const i = addA([{ v, e }, ...Array(NA - 1).fill({ v: "", e })], altura); juntaA(i, 0, NA - 1); };
  cheiaA(`${l.codigo} · animais e etapas`, "titulo", 32);
  cheiaA(`${fazNome} · ${cat} · ${cab(l)} animais · gerado em ${emitido}`, "subtitulo", 18);
  const grupos = [["ANIMAL", 0, 1], ["PROTOCOLO (D0)", 2, 3], ["RETIRADA", 4, 5], ["INSEMINAÇÃO", 6, 9], ["TOQUE", 10, 13], ["", 14, 14]];
  const lg = addA(Array(NA).fill(null).map(() => ({ v: "", e: "grupo" })), 22);
  grupos.forEach(([nome, c1, c2]) => { A[lg][c1] = { v: nome, e: "grupo" }; if (c2 > c1) juntaA(lg, c1, c2); });
  addA(["Animal", "Situação", "Data", "Conferida", "Data", "Conferida", "Data", "Touro", "Inseminador", "Conferida", "Data", "Resultado", "Dias de prenhez", "Parto previsto", "Observação"]
    .map((v) => ({ v, e: "cab" })), 30);
  const inicioTabela = A.length;
  const dataEtapa = (k) => (l.datas[k].feito ? { v: dt(l.datas[k].feito), e: "dataFeita" } : p[k] ? { v: dt(p[k]), e: "dataPrev" } : { v: "", e: "txtC" });
  /* protocolo primeiro, depois as prenhas e o refugo que só estão no lote */
  const ordemGrupo = { protocolo: 0, prenha: 1, refugo: 2 };
  const ordenados = [...vivos].sort((a, b) => (prenhasLote ? 0 : ordemGrupo[grupoDe(a)] - ordemGrupo[grupoDe(b)])
    || numeroOrdem(a.n) - numeroOrdem(b.n) || String(a.n).localeCompare(String(b.n)));
  ordenados.forEach((a, i) => {
    const z = i % 2 ? "Z" : "";
    const foraDoProtocolo = !prenhasLote && grupoDe(a) !== "protocolo";
    const semEtapas = prenhasLote || foraDoProtocolo;
    const ia = a.dataIA || (semEtapas ? null : l.datas.iatf.feito);
    const sit = foraDoProtocolo ? `${grupoInfo(grupoDe(a)).uma} (não mexer)` : a.s ? SITUACAO[a.s] : prenhasLote ? "prenha" : prox ? `em ${prox.nome.toLowerCase()}` : "sem resultado";
    const cel = (v, e) => ({ v, e: e + z });
    addA([
      cel(/^\d+$/.test(a.n) ? Number(a.n) : a.n, "animal"),
      foraDoProtocolo ? { v: sit, e: grupoDe(a) === "prenha" ? "prenha" : "previsto" } : cel(sit, "txtC"),
      ...(semEtapas ? [cel("", "txtC"), cel("", "txtC"), cel("", "txtC"), cel("", "txtC")] : [dataEtapa("d0"), cel(conferido("d0", a.n), "txtC"), dataEtapa("retirada"), cel(conferido("retirada", a.n), "txtC")]),
      a.dataIA ? { v: dt(a.dataIA), e: "dataFeita" } : semEtapas ? cel("", "txtC") : dataEtapa("iatf"),
      cel(a.touro || (semEtapas ? "" : l.touro) || "", "txt"),
      cel(a.inseminador || "", "txt"),
      cel(semEtapas ? "" : conferido("iatf", a.n), "txtC"),
      semEtapas ? cel("", "txtC") : dataEtapa("dg"),
      a.s === "prenha" ? { v: "prenha", e: "prenha" } : a.s === "vazia" ? { v: "vazia", e: "vazia" } : cel("", "txtC"),
      cel(ia && !semEtapas && l.datas.dg.feito ? entreDias(ia, l.datas.dg.feito) : "", "num"),
      cel(a.s === "prenha" && ia ? dt(somaDias(ia, GEST(d.cfg))) : "", "data"),
      cel(a.obs || "", "txt"),
    ], 20);
  });
  if (Number(l.cabecas) > 0) {
    const i = addA([{ v: `+ ${l.cabecas} cabeças sem número lançado`, e: "nota" }]);
    juntaA(i, 0, 5);
  }
  const fimTabela = A.length;
  const pr = vivos.filter((a) => a.s === "prenha").length, vz = vivos.filter((a) => a.s === "vazia").length;
  const lt = addA([
    { v: "Total", e: "totalTxt" }, { v: `${vivos.length} animais`, e: "total" },
    ...Array(9).fill({ v: "", e: "total" }),
    { v: pr + vz ? `${pr} P · ${vz} V` : "", e: "total" }, { v: pr + vz ? `${taxa(pr, pr + vz)}%` : "", e: "total" }, { v: "", e: "total" }, { v: "", e: "total" },
  ], 22);
  juntaA(lt, 2, 10);
  const abaAnimais = {
    nome: "Animais", celulas: A, mesclar: mA, alturas: hA, cor: "00843D",
    larguras: [10, 15, 12, 11, 12, 11, 12, 18, 16, 11, 12, 12, 10, 14, 36],
    congelar: inicioTabela, congelarColunas: 1, paisagem: true,
    filtro: ordenados.length ? `A${inicioTabela}:${coluna(NA - 1)}${fimTabela}` : null,
  };

  /* ---------- abas Prenhas e Vazias */
  const lista = (nome, titulo, cabec, linhas, cor) => {
    const L = [], m = [], h = {};
    const n = cabec.length;
    const add2 = (x, alt) => { L.push(x); if (alt) h[L.length - 1] = alt; return L.length - 1; };
    const t = add2([{ v: titulo, e: "titulo" }, ...Array(n - 1).fill({ v: "", e: "titulo" })], 32); m.push(`A${t + 1}:${coluna(n - 1)}${t + 1}`);
    const s = add2([{ v: `${l.codigo} · ${fazNome} · ${linhas.length} animais`, e: "subtitulo" }, ...Array(n - 1).fill({ v: "", e: "subtitulo" })], 18); m.push(`A${s + 1}:${coluna(n - 1)}${s + 1}`);
    add2(cabec.map((v) => ({ v, e: "cab" })), 28);
    const ini = L.length;
    linhas.forEach((x, i) => add2(x.map((c) => (c && typeof c === "object" && "e" in c ? { ...c, e: c.e + (i % 2 ? "Z" : "") } : c)), 20));
    return {
      nome, celulas: L, mesclar: m, alturas: h, cor, congelar: ini, paisagem: false,
      larguras: cabec.map((c) => (c === "Observação" ? 40 : c === "Animal" ? 11 : 17)),
      filtro: linhas.length ? `A${ini}:${coluna(n - 1)}${L.length}` : null,
    };
  };
  const abas = [abaResumo, abaAnimais];
  const prenhas = ordenados.filter((a) => a.s === "prenha");
  const vazias = ordenados.filter((a) => a.s === "vazia");
  if (prenhas.length && !prenhasLote) {
    abas.push(lista("Prenhas", `Prenhas do ${l.codigo}`, ["Animal", "Inseminada em", "Touro", "Inseminador", "Parto previsto", "Observação"],
      prenhas.map((a) => {
        const ia = a.dataIA || l.datas.iatf.feito;
        return [{ v: /^\d+$/.test(a.n) ? Number(a.n) : a.n, e: "animal" }, { v: dt(ia), e: "data" }, { v: a.touro || l.touro || "", e: "txt" },
          { v: a.inseminador || "", e: "txt" }, { v: ia ? dt(somaDias(ia, GEST(d.cfg))) : "", e: "data" }, { v: a.obs || "", e: "txt" }];
      }), "00843D"));
  }
  if (vazias.length) {
    abas.push(lista("Vazias", `Vazias do ${l.codigo} · para ressincronizar`, ["Animal", "Touro", "Inseminador", "Observação"],
      vazias.map((a) => [{ v: /^\d+$/.test(a.n) ? Number(a.n) : a.n, e: "animal" }, { v: a.touro || l.touro || "", e: "txt" },
        { v: a.inseminador || "", e: "txt" }, { v: a.obs || "", e: "txt" }]), "B8372F"));
  }
  return abas;
}

const nomeArquivoLote = (l) => `lote-${semAcento(l.codigo).replace(/[^a-z0-9]+/gi, "-")}-${hojeISO()}.xlsx`;

function baixarArquivo(blob, nome) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

/* CSV de uma aba, para quem preferir abrir fase por fase */
const abaParaCsv = (linhas) =>
  linhas.map((l) => l.map((v) => {
    const s = v && typeof v === "object" ? longo(v.data) : v === null || v === undefined ? "" : String(v);
    return s.replace(/[;\n\r]/g, " ");
  }).join(";")).join("\n");

function PlanilhaFases({ d, faz }) {
  const [fazenda, setFazenda] = useState("todas");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [msg, setMsg] = useState("");
  const [zipando, setZipando] = useState(false);
  const { abas, lotes } = montarPlanilhasFases(d, faz, { fazenda, de, ate });
  const refLote = (l) => l.datas.d0.feito || l.datas.d0.prev || l.criadoEm || "";
  const loteLista = d.lotes
    .filter((l) => fazenda === "todas" || l.fazendaId === fazenda)
    .filter((l) => (!de || refLote(l) >= de) && (!ate || refLote(l) <= ate))
    .sort((a, b) => refLote(b).localeCompare(refLote(a)));
  const baixar = baixarArquivo;
  const sufixo = (fazenda === "todas" ? "todas-fazendas" : semAcento(faz(fazenda).nome).replace(/\s+/g, "-")) + "-" + hojeISO();

  return (
    <section className="cartao planilha-fases">
      <h2>Planilha das fases do protocolo</h2>
      <p className="hist" style={{ marginTop: 0 }}>
        Um arquivo de Excel com uma aba para cada fase: resumo por lote, protocolo, retirada, inseminação, toque e manejos.
        Uma linha por animal, com as datas, o touro, o inseminador, o resultado e o parto previsto.
      </p>
      <div className="filtros-linha" style={{ marginTop: 12 }}>
        <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas.map((f) => ({ id: f.id, nome: f.nome }))]} valor={fazenda} mudar={setFazenda} />
      </div>
      <div className="dupla">
        <div className="campo">
          <label htmlFor="pf-de">Lotes protocolados de</label>
          <input id="pf-de" type="date" value={de} onChange={(e) => setDe(e.target.value)} />
        </div>
        <div className="campo">
          <label htmlFor="pf-ate">até</label>
          <input id="pf-ate" type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
        </div>
      </div>
      <p className="aviso" style={{ marginTop: 0, marginBottom: 12 }}>
        {lotes} {lotes === 1 ? "lote" : "lotes"}: {abas.slice(1, 5).map((a) => `${a.nome} ${a.linhas.length - 1}`).join(" · ")} linhas.
        Sem datas, vão todos os lotes.
      </p>
      <div className="botoes">
        <button type="button" disabled={!lotes} onClick={() => { baixar(gerarXlsx(abas), `fases-do-protocolo-${sufixo}.xlsx`); setMsg("Planilha baixada."); }}>
          <Icone n="baixar" t={18} />Baixar Excel com todas as fases
        </button>
        {msg && <span className="ok-texto">{msg}</span>}
      </div>
      <div className="planilha-lotes">
        <h3>Uma planilha para cada lote</h3>
        <p className="aviso" style={{ marginTop: 0 }}>
          Cada lote no seu próprio arquivo: resumo com as etapas e o resultado, os animais com todas as etapas lado a lado, e as listas de prenhas e vazias.
        </p>
        {loteLista.length > 1 && (
          <button type="button" className="fantasma" disabled={zipando} onClick={async () => {
            setZipando(true);
            try {
              const blob = await gerarZipDePlanilhas(loteLista.map((l) => ({ nome: nomeArquivoLote(l), abas: montarPlanilhaLote(d, faz, l) })));
              baixarArquivo(blob, `planilhas-dos-lotes-${sufixo}.zip`);
              setMsg(`${loteLista.length} planilhas baixadas num arquivo .zip.`);
            } finally { setZipando(false); }
          }}>
            <Icone n="baixar" t={18} />{zipando ? "Montando…" : `Baixar as ${loteLista.length} planilhas de uma vez (.zip)`}
          </button>
        )}
        <div className="planilha-lotes-lista">
          {loteLista.map((l) => (
            <div className="linha-lista" key={l.id}>
              <span className="linha-nome">{l.codigo}</span>
              <span className="linha-info">{faz(l.fazendaId).nome} · {cab(l)} animais{ehPrenhas(l) ? " · prenhas" : proximaEtapa(l) ? ` · próximo: ${proximaEtapa(l).nome.toLowerCase()}` : ""}</span>
              <button type="button" className="fantasma mini" onClick={() => baixarArquivo(gerarXlsx(montarPlanilhaLote(d, faz, l)), nomeArquivoLote(l))}>
                <Icone n="baixar" t={15} />Planilha
              </button>
            </div>
          ))}
        </div>
      </div>

      <details className="lista-dobra">
        <summary>Baixar uma fase só, em CSV</summary>
        <div className="botoes" style={{ marginTop: 8 }}>
          {abas.map((a) => (
            <button key={a.nome} type="button" className="fantasma mini" disabled={a.linhas.length < 2}
              onClick={() => baixar(new Blob(["﻿" + abaParaCsv(a.linhas)], { type: "text/csv;charset=utf-8" }), `${semAcento(a.nome).replace(/\s+/g, "-")}-${sufixo}.csv`)}>
              {a.nome}
            </button>
          ))}
        </div>
      </details>
    </section>
  );
}

function Exportar({ d, faz, salvar, salvarComEstoque, importar }) {
  const [tipo, setTipo] = useState("lotes");
  const [colado, setColado] = useState("");
  const [aviso, setAviso] = useState("");
  const area = useRef(null);

  const restaurar = () => {
    try {
      const novo = JSON.parse(colado);
      if (!novo || !Array.isArray(novo.lotes)) throw new Error("formato");
      if (!window.confirm(`Isso troca tudo o que está no sistema pelos ${novo.lotes.length} lotes do backup. Continuar?`)) return;
      salvar(migrar({ ...novo, fazendas: novo.fazendas || d.fazendas, cfg: novo.cfg || d.cfg }));
      setAviso(`Restaurado: ${novo.lotes.length} lotes.`);
      setColado("");
    } catch {
      setAviso("Esse texto não é um backup válido. Copie o backup inteiro, do primeiro ao último caractere.");
    }
  };

  const lerArquivo = (e) => {
    const arq = e.target.files && e.target.files[0];
    if (!arq) return;
    const leitor = new FileReader();
    leitor.onload = () => setColado(String(leitor.result || ""));
    leitor.readAsText(arq);
  };

  const csv = useMemo(() => {
    if (tipo === "backup") return JSON.stringify(d);
    if (tipo === "lotes") {
      const l = ["Fazenda;Lote;Categoria;Local;Criado;Escore;Animais;Protocolo;Retirada;Inseminacao;Toque;Touro;Prenhas;Vazias;Taxa;Observacao"];
      d.lotes.forEach((x) => {
        const p = previsoes(x, d.cfg);
        const r = resultado(x);
        const dt = (k) => longo(x.datas[k].feito || p[k]) + (x.datas[k].feito ? "" : " (prev)");
        l.push([
          faz(x.fazendaId).nome, x.codigo, catDe(x) === "novilha" ? "novilha" : "vaca", x.pasto, x.criadoEm ? longo(x.criadoEm) : "", x.ecc || "", cab(x),
          dt("d0"), dt("retirada"), dt("iatf"), dt("dg"),
          x.touro || "", r.prenhas, r.vazias,
          taxa(r.prenhas, r.avaliadas) === null ? "" : taxa(r.prenhas, r.avaliadas) + "%",
          (x.obs || "").replace(/[;\n]/g, " "),
        ].join(";"));
      });
      return l.join("\n");
    }
    if (tipo === "manejos") {
      const l = ["Fazenda;Lote;Etapa;Data;Inicio;Fim;Duracao;Animais;AnimaisPorHora;De;Para;Observacao"];
      d.lotes.forEach((x) =>
        Object.entries(x.manejos || {}).forEach(([k, m]) => {
          const t = minutos(m.inicio, m.fim);
          const et = ETAPAS.find((e) => e.k === k);
          l.push([
            faz(x.fazendaId).nome, x.codigo, et ? et.nome : k, longo(m.data),
            m.inicio || "", m.fim || "", duracao(t), m.qtd || "",
            ritmo(Number(m.qtd), t) || "", m.de || "", m.para || "",
            (m.obs || "").replace(/[;\n]/g, " "),
          ].join(";"));
        })
      );
      return l.join("\n");
    }
    if (tipo === "estoque") {
      const est = estoqueDe(d);
      const pr = (pid) => est.produtos.find((p) => p.id === pid) || { nome: "produto apagado", unidade: "un" };
      const l = ["Data;Fazenda;Produto;Unidade;Tipo;Quantidade;Lote;Etapa;Animais;Estornado em;Lancado por;Observacao"];
      [...est.movs].sort((a, b) => a.data.localeCompare(b.data)).forEach((m) => {
        const fz = fazendaDoMov(d, m);
        l.push([
          longo(m.data), fz ? faz(fz).nome : "", pr(m.produtoId).nome, UNIDADES[pr(m.produtoId).unidade],
          m.tipo === "ajuste" ? "correcao" : m.tipo, String(efeitoMov(m)).replace(".", ","),
          m.loteCodigo || "", m.etapa ? NOME_ETAPA[m.etapa] || m.etapa : "", m.animais || "",
          m.estornadoEm ? longo(m.estornadoEm) : "", m.por || "",
          (m.obs || "").replace(/[;\n]/g, " "),
        ].join(";"));
      });
      l.push("");
      l.push("Saldo atual");
      est.produtos.forEach((p) => l.push([p.nome + (p.arquivado ? " (arquivado)" : ""), UNIDADES[p.unidade], String(saldoDe(est, p.id)).replace(".", ",")].join(";")));
      return l.join("\n");
    }
    const l = ["Fazenda;Lote;Local;Animal;Entrou;VeioDoLote;Inseminada;Touro;Situacao;PartoPrevisto"];
    d.lotes.forEach((x) =>
      x.animais.forEach((a) =>
        l.push([
          faz(x.fazendaId).nome, x.codigo, x.pasto, a.n,
          entradaDe(a, x) ? longo(entradaDe(a, x)) : "", a.origem || "",
          a.dataIA ? longo(a.dataIA) : "", a.touro || x.touro || "",
          a.s || "sem resultado", partoDe(a, x, d.cfg) ? longo(partoDe(a, x, d.cfg)) : "",
        ].join(";"))
      )
    );
    return l.join("\n");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tipo, d]);

  const baixar = () => {
    try {
      const b = tipo === "backup"
        ? new Blob([csv], { type: "application/json;charset=utf-8" })
        : new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = tipo === "backup" ? `backup-lotes-${hojeISO()}.json` : `${tipo}.csv`;
      a.click();
    } catch { /* fica o texto para copiar */ }
  };

  if (importar) {
    return (
      <Pagina titulo="Planilhas" sub="Lançar as inseminações de muitos animais de uma vez, a partir de uma planilha" estreita>
        <TrocaPlanilha importar />
        <ImportarInseminacoes d={d} salvar={salvarComEstoque} />
      </Pagina>
    );
  }

  return (
    <Pagina titulo="Planilhas" sub="Exportar abre no Excel separado por ponto e vírgula" estreita>
      <TrocaPlanilha importar={false} />
      <PlanilhaFases d={d} faz={faz} />
      <h2 style={{ marginTop: 24 }}>Outras planilhas</h2>
      <Abas
        itens={[
          { id: "lotes", nome: "Um lote por linha" },
          { id: "animais", nome: "Um animal por linha" },
          { id: "manejos", nome: "Manejos" },
          { id: "estoque", nome: "Estoque" },
          { id: "backup", nome: "Backup" },
        ]}
        valor={tipo} mudar={setTipo} />
      <textarea ref={area} className="saida" rows={10} readOnly value={csv} aria-label="Conteúdo exportado" onFocus={(e) => e.target.select()} />
      <div className="botoes" style={{ marginTop: 12 }}>
        <button type="button" onClick={baixar}><Icone n="baixar" t={18} />Baixar arquivo</button>
        <button type="button" className="fantasma" onClick={() => { area.current.focus(); area.current.select(); }}>Selecionar tudo</button>
      </div>

      {tipo === "backup" && (
        <section className="cartao" style={{ marginTop: 20 }}>
          <h2>Trazer de outro aparelho ou do aplicativo antigo</h2>
          <p className="aviso" style={{ marginTop: 0, marginBottom: 10 }}>
            Cole aqui o backup copiado no aplicativo antigo, ou escolha o arquivo baixado. Isso substitui tudo o que está no sistema.
          </p>
          <input type="file" accept=".json,.txt,application/json,text/plain" onChange={lerArquivo} aria-label="Arquivo de backup" />
          <textarea rows={4} value={colado} onChange={(e) => setColado(e.target.value)} placeholder="ou cole o backup aqui" style={{ marginTop: 10 }} />
          <div className="botoes" style={{ marginTop: 10 }}>
            <button type="button" onClick={restaurar} disabled={!colado.trim()}>Restaurar</button>
            {aviso && <span className="hist">{aviso}</span>}
          </div>
        </section>
      )}
    </Pagina>
  );
}
