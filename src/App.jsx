import { useState, useEffect, useMemo, useRef } from "react";
import { api, local } from "./api.js";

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

/* dados salvos antes da separação por categoria viram configuração de vacas */
function migrar(x) {
  if (!x || !x.cfg || x.cfg.vaca) return x;
  const { retirada, iatf, ...resto } = x.cfg;
  return {
    ...x,
    cfg: {
      ...resto,
      vaca: { retirada: retirada != null ? retirada : 9, iatf: iatf != null ? iatf : 11 },
      novilha: { retirada: 7, iatf: 9 },
    },
  };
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

/* resultado do lote: usa o número por número quando existe, senão o total lançado */
function resultado(lote) {
  const pr = lote.animais.filter((a) => a.s === "prenha").length;
  const vz = lote.animais.filter((a) => a.s === "vazia").length;
  if (pr + vz > 0) return { prenhas: pr, vazias: vz, avaliadas: pr + vz, modo: "individual" };
  const t = lote.dgTotal;
  if (t && t.prenhas + t.vazias > 0)
    return { prenhas: t.prenhas, vazias: t.vazias, avaliadas: t.prenhas + t.vazias, modo: "total" };
  return { prenhas: 0, vazias: 0, avaliadas: 0, modo: null };
}
const taxa = (pr, av) => (av > 0 ? Math.round((pr / av) * 1000) / 10 : null);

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
        protocolo: l.datas.d0.feito || p.d0,
        ia: a.dataIA || l.datas.iatf.feito,
        touro: a.touro || l.touro || "",
        toque: l.datas.dg.feito,
        s: a.s,
      };
    })
    .sort((x, y) => (x.protocolo < y.protocolo ? 1 : -1));
}

/* gestação, parto previsto e repetidoras */
const GEST = (cfg) => cfg.gestacao || 285;

const dataIAde = (a, l) => a.dataIA || l.datas.iatf.feito || null;
const cab = (l) => l.animais.length + (Number(l.cabecas) || 0);
const semNumeros = (l) => (Number(l.cabecas) || 0) > 0;
const entradaDe = (a, l) => a.entrou || l.criadoEm || l.datas.d0.feito || l.datas.d0.prev || null;
const SITUACAO = { "": "sem resultado", prenha: "prenha", vazia: "vazia", fora: "fora do lote" };

function partoDe(a, l, cfg) {
  if (a.s !== "prenha") return null;
  const ia = dataIAde(a, l);
  return ia ? somaDias(ia, GEST(cfg)) : null;
}

/* todas as prenhas com data de parto, ordenadas */
function partos(lotes, cfg) {
  const r = [];
  lotes.forEach((l) =>
    l.animais.forEach((a) => {
      const p = partoDe(a, l, cfg);
      if (p) r.push({ n: a.n, lote: l, data: p });
    })
  );
  return r.sort((x, y) => x.data.localeCompare(y.data));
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
  lotes.forEach((l) =>
    l.animais.forEach((a) => {
      if (a.s !== "vazia") return;
      m[a.n] = m[a.n] || { n: a.n, vezes: 0, lotes: [] };
      m[a.n].vezes++;
      m[a.n].lotes.push(l.codigo);
    })
  );
  return Object.values(m).filter((x) => x.vezes >= 2).sort((a, b) => b.vezes - a.vezes);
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
const saldoDe = (est, produtoId) =>
  est.movs.filter((m) => m.produtoId === produtoId)
    .reduce((s, m) => s + (m.tipo === "entrada" ? 1 : m.tipo === "saida" ? -1 : 1) * Number(m.qtd || 0), 0);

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
          }];
          mudou = true;
        });
      } else if (feitoAntes && !feitoDepois) {
        const resto = movs.filter((m) => !(m.auto && m.loteId === l.id && m.etapa === k));
        if (resto.length !== movs.length) { movs = resto; mudou = true; }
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
  d.lotes.forEach((l) => {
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
  { r: "indices", h: "#/indices", nome: "Índices", ic: "grafico" },
  { r: "estoque", h: "#/estoque", nome: "Estoque", ic: "frasco" },
  { r: "resumo", h: "#/resumo", nome: "Resumo", ic: "conversa" },
  { r: "exportar", h: "#/exportar", nome: "Exportar", ic: "baixar" },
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

  const juntar = (destinoId, origemId) => {
    const de = d.lotes.find((l) => l.id === destinoId);
    const o = d.lotes.find((l) => l.id === origemId);
    if (!de || !o || de.id === o.id) return;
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
    };
    salvar({ ...d, lotes: d.lotes.filter((l) => l.id !== origemId).map((l) => (l.id === destinoId ? novo : l)) });
  };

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
  else if (r0 === "estoque") tela = <Estoque d={d} salvar={salvar} />;
  else if (r0 === "manejo") tela = <Manejo d={d} faz={faz} mudarLote={mudarLote} />;
  else if (r0 === "resumo") tela = <Resumo d={d} faz={faz} />;
  else if (r0 === "indices") tela = <Indices d={d} faz={faz} />;
  else if (r0 === "exportar") tela = <Exportar d={d} faz={faz} salvar={salvarDireto} />;
  else if (r0 === "ajustes") tela = <Ajustes d={d} salvar={salvar} eu={eu} sair={sair} />;
  else if (r0 === "mais") tela = <Mais sair={sair} eu={eu} />;
  else tela = <Inicio d={d} faz={faz} agenda={agenda} aba={aba} setAba={setAba} salvar={salvar} />;

  const ativo = (r) => (r === "mais" ? ["mais", "estoque", "resumo", "exportar", "ajustes"].includes(r0) : r === r0 || (r === "" && ["lote", "novo"].includes(r0)));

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

      <main className="conteudo">{tela}</main>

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
  const vizinhos = (l) =>
    d.lotes
      .filter((x) => x.id !== l.id && x.fazendaId === l.fazendaId && x.pasto && x.pasto === l.pasto)
      .map((x) => x.codigo);
  const visiveis = aba === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === aba);
  const chave = (l) => previsoes(l, d.cfg).d0 || l.criadoEm || "";
  const ordenados = [...visiveis].sort((a, b) => (chave(a) < chave(b) ? 1 : -1));
  const naFila = ordenados.filter((l) => !l.datas.d0.feito);
  const andando = ordenados.filter((l) => l.datas.d0.feito && proximaEtapa(l));
  const concluidos = ordenados.filter((l) => l.datas.d0.feito && !proximaEtapa(l));

  const hoje = hojeISO();
  const [y, m, dd] = hoje.split("-").map(Number);
  const diaHoje = DIAS_LONGO[new Date(y, m - 1, dd).getDay()];

  const atrasadas = agenda.filter((a) => a.dias < 0).length;
  const paraHoje = agenda.filter((a) => a.dias === 0).length;
  const semana = agenda.filter((a) => a.dias > 0 && a.dias <= 7).length;
  const emCurso = d.lotes.filter((l) => l.datas.d0.feito && proximaEtapa(l));
  const animaisEmCurso = emCurso.reduce((s, l) => s + cab(l), 0);
  const geral = d.lotes.reduce((a, l) => {
    const r = resultado(l);
    return { pr: a.pr + r.prenhas, av: a.av + r.avaliadas };
  }, { pr: 0, av: 0 });
  const txGeral = taxa(geral.pr, geral.av);

  const cartao = (l) => {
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
          {!prox && tx !== null && <span className="etiqueta ok">{tx}% prenhez</span>}
          {!prox && <span className="etiqueta neutra">ciclo concluído</span>}
          <Icone n="seta" t={18} />
        </div>
        <p className="meta">
          {faz(l.fazendaId).nome} · <strong>{l.pasto || "sem local"}</strong> · {cab(l)} {catDe(l) === "novilha" ? "novilhas" : "vacas"}
        </p>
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
          <h3 className="grupo-titulo">Ciclo concluído <span>{concluidos.length}</span></h3>
          <div className="lotes-grade">{concluidos.map(cartao)}</div>
        </>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- detalhe  */

function Detalhe({ lote, d, faz, mudar, apagar, juntar, desfazer, trocarNumero }) {
  const [editNome, setEditNome] = useState(false);
  const est = estoqueDe(d);
  const nomeProd = (pid) => { const p = est.produtos.find((x) => x.id === pid); return p ? p : { nome: "produto apagado", unidade: "un" }; };
  /* o que saiu do estoque em cada etapa deste lote, ou o que vai sair */
  const estoqueDaEtapa = (k) => {
    if (!ETAPAS_USO.includes(k)) return null;
    if (lote.datas[k].feito) {
      const ms = est.movs.filter((m) => m.auto && m.loteId === lote.id && m.etapa === k);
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
  const [curral, setCurral] = useState(false);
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
      animais: l.animais.map((a) => ({ ...a, dataIA: a.dataIA || data, touro: a.touro || touro.trim() })),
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

  const incluir = () => {
    const novos = add.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!novos.length) return;
    mudar((l) => {
      const tem = new Set(l.animais.map((a) => a.n));
      const entram = novos.filter((n) => !tem.has(n));
      return {
        ...l,
        animais: [...l.animais, ...entram.map((n) => ({ n, s: "", entrou: hojeISO() }))],
        cabecas: Math.max(0, (Number(l.cabecas) || 0) - entram.length),
      };
    });
    setAdd("");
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
            <span className={"etiqueta " + catDe(lote)}>{catDe(lote) === "novilha" ? "Novilhas" : "Vacas"}</span>
            {prox
              ? <span className="etiqueta" style={{ "--cor": prox.cor }}>próximo: {prox.nome.toLowerCase()}</span>
              : <span className="etiqueta neutra">ciclo concluído</span>}
          </div>
          <p className="sub">
            {faz(lote.fazendaId).nome} · {lote.pasto || "sem local"} · {cab(lote)} animais
            {lote.criadoEm && ` · criado em ${longo(lote.criadoEm)}`}
            {semNumeros(lote) && <span className="alerta-texto"> · faltam {lote.cabecas} números</span>}
          </p>
        </div>
        <div className="acoes">
          <button type="button" onClick={() => setCurral(true)} disabled={lote.animais.length === 0}>
            <Icone n="curral" t={18} />Conferir no curral
          </button>
        </div>
      </div>

      {res.avaliadas > 0 && (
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

          <section className="cartao">
            <h2>Animais <span className="contador">{lote.animais.length}</span></h2>
            {(semNumeros(lote) || lote.animais.length === 0) && (
              <div className="campo">
                <label htmlFor="cabecas">Cabeças sem número lançado</label>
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
            <div className="linha-form">
              <div className="campo cresce">
                <label htmlFor="incluir">Incluir números</label>
                <input id="incluir" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="112 118 240"
                  onKeyDown={(e) => e.key === "Enter" && incluir()} />
              </div>
              <button type="button" onClick={incluir}>Incluir</button>
            </div>
            <div className="animais">
              {lote.animais.map((a) => (
                <button type="button" key={a.n} className={"animal " + a.s + (sel === a.n ? " sel" : "")}
                  onClick={() => setSel(sel === a.n ? null : a.n)}>
                  {a.n}
                </button>
              ))}
            </div>
            {lote.animais.length > 0 && (
              <p className="legenda">
                <span className="ponto prenha" /> prenha <span className="ponto vazia" /> vazia <span className="ponto fora" /> fora do lote
                <span className="legenda-dica">· toque no número para ver a ficha</span>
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
                  <p key={i} className="hist ficha-linha">
                    <strong>{h.lote.codigo}</strong>, {h.fazenda}<br />
                    protocolo {longo(h.protocolo)}<br />
                    {h.ia ? `inseminada ${longo(h.ia)}${h.touro ? ` com ${h.touro}` : ""}` : "ainda não inseminada"}<br />
                    {h.s === "prenha" ? `prenha, toque ${longo(h.toque)}` : h.s === "vazia" ? `vazia, toque ${longo(h.toque)}` : "toque ainda não lançado"}
                    {h.s === "prenha" && h.ia && <><br />parto previsto {longo(somaDias(h.ia, GEST(d.cfg)))}</>}
                  </p>
                ))}
                <div className="botoes">
                  <button type="button" className="mini bom" onClick={() => resultadoAnimal(sel, "prenha")}>Prenha</button>
                  <button type="button" className="mini ruim" onClick={() => resultadoAnimal(sel, "vazia")}>Vazia</button>
                  <button type="button" className="fantasma mini" onClick={() => resultadoAnimal(sel, "fora")}>Fora do lote</button>
                  <button type="button" className="fantasma mini perigo"
                    onClick={() => { mudar((l) => ({ ...l, animais: l.animais.filter((a) => a.n !== sel) })); setSel(null); }}>
                    Excluir do lote
                  </button>
                </div>
                <TrocaNumero key={sel} d={d} loteId={lote.id} numero={sel} trocar={trocarNumero} depois={(n) => setSel(n)} />
              </div>
            )}

            {vazias > 0 && res.modo === "individual" && (
              <button type="button" className="fantasma" style={{ marginTop: 14 }} onClick={() => ir("#/novo/vazias/" + lote.id)}>
                Montar novo lote com as {vazias} vazias
              </button>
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
              const cands = d.lotes.filter((l) => l.id !== lote.id && l.fazendaId === lote.fazendaId);
              if (!cands.length) return <p className="vazio">Não há outro lote nesta fazenda para juntar.</p>;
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

      {curral && <Curral lote={lote} d={d} mudar={mudar} fechar={() => setCurral(false)} />}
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

function Curral({ lote, d, mudar, fechar }) {
  const inicial = (proximaEtapa(lote) || ETAPAS[0]).k;
  const [etapa, setEtapa] = useState(inicial);
  const [lidos, setLidos] = useState([]);
  const [ultimo, setUltimo] = useState(null);
  const [txt, setTxt] = useState("");
  const [touro, setTouro] = useState(lote.touro || "");
  const [letras, setLetras] = useState(false);
  const campo = useRef(null);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  const nomes = lote.animais.map((a) => a.n);
  const ok = lidos.filter((l) => l.tipo === "ok").map((l) => l.n);
  const estranhas = lidos.filter((l) => l.tipo === "estranha");
  const faltam = nomes.filter((n) => !ok.includes(n));
  const marcados = lote.animais.filter((a) => ok.includes(a.n) && (a.s === "prenha" || a.s === "vazia")).length;
  const corEtapa = ETAPAS.find((e) => e.k === etapa).cor;

  const registrarIA = (n) =>
    mudar((l) => ({
      ...l,
      touro: touro.trim() || l.touro,
      animais: l.animais.map((a) =>
        a.n === n ? { ...a, dataIA: hojeISO(), touro: touro.trim() || l.touro || "" } : a
      ),
    }));

  const resultadoAnimal = (n, s) => {
    mudar((l) => ({ ...l, animais: l.animais.map((a) => (a.n === n ? { ...a, s } : a)) }));
    setUltimo(null);
    campo.current && campo.current.focus();
  };

  const passar = () => {
    const n = txt.trim();
    setTxt("");
    if (campo.current) campo.current.focus();
    if (!n) return;
    if (lidos.some((l) => l.n === n)) {
      setUltimo({ n, tipo: "repetida", msg: "esta já passou agora há pouco" });
      return;
    }
    if (nomes.includes(n)) {
      setLidos([{ n, tipo: "ok" }, ...lidos]);
      if (etapa === "iatf") {
        registrarIA(n);
        setUltimo({ n, tipo: "ok", msg: touro.trim() ? `inseminada com ${touro.trim()}` : `confere, é do ${lote.codigo}` });
      } else {
        setUltimo({ n, tipo: "ok", msg: `confere, é do ${lote.codigo}` });
      }
      return;
    }
    const outro = d.lotes.find((x) => x.id !== lote.id && x.animais.some((a) => a.n === n));
    setLidos([{ n, tipo: "estranha" }, ...lidos]);
    setUltimo({
      n, tipo: "estranha",
      msg: outro ? `não é deste lote, esta é do ${outro.codigo}` : "não é deste lote e não está em nenhum outro",
    });
  };

  const incluir = (n) => {
    mudar((l) => ({ ...l, animais: [...l.animais, { n, s: "", entrou: hojeISO() }] }));
    setLidos(lidos.map((l) => (l.n === n ? { n, tipo: "ok" } : l)));
  };
  const tirar = (n) => {
    mudar((l) => ({ ...l, animais: l.animais.filter((a) => a.n !== n) }));
    setLidos(lidos.filter((l) => l.n !== n));
  };

  const salvar = () => {
    mudar((l) => ({
      ...l,
      conf: {
        ...(l.conf || {}),
        [etapa]: { data: hojeISO(), presentes: ok, ausentes: faltam, total: l.animais.length },
      },
      datas: { ...l.datas, [etapa]: { ...l.datas[etapa], feito: l.datas[etapa].feito || hojeISO() } },
    }));
    fechar();
  };

  const pct = nomes.length ? Math.round((ok.length / nomes.length) * 100) : 0;

  return (
    <div className="curral" role="dialog" aria-modal="true" aria-label={`${lote.codigo} no curral`} style={{ "--cor": corEtapa }}>
      <div className="curral-wrap">
        <div className="curral-topo">
          <div>
            <p className="sobretitulo">Modo curral</p>
            <h1>{lote.codigo}</h1>
            <p className="sub">Passando os animais {DA_ETAPA[etapa]}</p>
          </div>
          <button type="button" className="fantasma mini" onClick={fechar}>Sair</button>
        </div>

        <Abas itens={ETAPAS.map((e) => ({ id: e.k, nome: e.nome }))} valor={etapa} mudar={setEtapa} />

        <div className="placar">
          <div>
            <div className="n">{ok.length}<small> de {lote.animais.length}</small></div>
            <div className="r">conferidas</div>
          </div>
          <div className={faltam.length ? "ruim" : "bom"}>
            <div className="n">{faltam.length}</div>
            <div className="r">faltando</div>
          </div>
          <div className={estranhas.length ? "ruim" : ""}>
            <div className="n">{estranhas.length}</div>
            <div className="r">de fora</div>
          </div>
        </div>
        <div className="progresso" aria-hidden="true"><span style={{ width: pct + "%" }} /></div>

        {etapa === "iatf" && (
          <div className="campo">
            <label htmlFor="touro-rodada">Touro desta rodada</label>
            <input id="touro-rodada" value={touro} onChange={(e) => setTouro(e.target.value)} placeholder="ex.: Camarada FIV" />
            <p className="aviso">Toda vaca que passar entra com este touro. Trocou de partida, troca aqui e segue.</p>
          </div>
        )}
        {etapa === "dg" && (
          <p className="aviso" style={{ marginBottom: 10 }}>
            {marcados} de {ok.length} conferidas já com resultado lançado.
          </p>
        )}

        <div className="leitor">
          <input
            ref={campo}
            autoFocus
            inputMode={letras ? "text" : "numeric"}
            autoCapitalize="characters"
            autoComplete="off"
            aria-label="Número do animal"
            value={txt}
            placeholder="número"
            onChange={(e) => setTxt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && passar()}
          />
          <div className="botoes">
            <button type="button" className="grande" style={{ flex: 1 }} onClick={passar}>Passar animal</button>
            <button type="button" className="fantasma grande" onClick={() => { setLetras(!letras); setTimeout(() => campo.current && campo.current.focus(), 0); }}
              aria-label={letras ? "Usar teclado de números" : "Usar teclado com letras"}>
              {letras ? "123" : "ABC"}
            </button>
          </div>
        </div>

        {ultimo && (
          <div className={"ultimo " + ultimo.tipo} aria-live="polite">
            <div className="n">{ultimo.n}</div>
            <div className="m">{ultimo.msg}</div>
            {ultimo.tipo === "estranha" && (
              <button type="button" className="mini claro" onClick={() => { incluir(ultimo.n); setUltimo(null); }}>
                Incluir no {lote.codigo}
              </button>
            )}
            {ultimo.tipo === "ok" && etapa === "dg" && (
              <div className="botoes-grandes">
                <button type="button" className="claro texto-bom" onClick={() => resultadoAnimal(ultimo.n, "prenha")}>Prenha</button>
                <button type="button" className="ruim borda-clara" onClick={() => resultadoAnimal(ultimo.n, "vazia")}>Vazia</button>
              </div>
            )}
          </div>
        )}

        {faltam.length > 0 && (
          <section className="cartao" style={{ marginTop: 16 }}>
            <h2>Ainda não passaram</h2>
            <div className="animais">
              {faltam.map((n) => (
                <button type="button" key={n} className="animal" onClick={() => tirar(n)} title="Toque para tirar do lote">{n}</button>
              ))}
            </div>
            <p className="aviso">Se a vaca não está mais no lote, toque no número para tirar.</p>
          </section>
        )}

        {estranhas.length > 0 && (
          <section className="cartao">
            <h2>Passaram e não são do lote</h2>
            <div className="animais">
              {estranhas.map((l) => (
                <button type="button" key={l.n} className="animal vazia" onClick={() => incluir(l.n)} title="Toque para incluir no lote">{l.n}</button>
              ))}
            </div>
            <p className="aviso">Toque para incluir no {lote.codigo}.</p>
          </section>
        )}

        <div className="botoes" style={{ marginTop: 16 }}>
          <button type="button" onClick={salvar} disabled={!lidos.length}>Encerrar e salvar</button>
          <button type="button" className="fantasma" onClick={fechar}>Sair sem salvar</button>
        </div>
        <p className="aviso">Salvar guarda a conferência e marca a etapa como feita hoje.</p>
      </div>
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
  const [porNum, setPorNum] = useState(!pj);
  const [categoria, setCategoria] = useState(herdar ? catDe(herdar) : pj ? pj.categoria : "vaca");
  const [obs, setObs] = useState(herdar ? `Vazias do ${herdar.codigo}` : pj ? pj.descricao : "");
  const [cabecas, setCabecas] = useState(pj ? String(pj.qtd) : "");
  const [data, setData] = useState(pj && pj.data >= hojeISO() ? pj.data : hojeISO());
  const [pasto, setPasto] = useState(pj ? pj.pasto || "" : "");
  const [nums, setNums] = useState(
    herdar ? herdar.animais.filter((a) => a.s === "vazia").map((a) => a.n).join(" ") : ""
  );

  const f = d.fazendas.find((x) => x.id === fazendaId) || d.fazendas[0];
  const num = d.lotes.filter((l) => l.fazendaId === fazendaId && catDe(l) === categoria).length + 1;
  const sugerido = `${categoria === "novilha" ? "N" : ""}${f.sigla}${num}`;
  const codigo = (cod === null ? sugerido : cod).trim() || sugerido;
  const lista = nums.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

  const enviar = () => {
    const jaFoi = modo === "ja";
    criar({
      id: String(Date.now()),
      fazendaId,
      codigo,
      pasto: pasto.trim(),
      criadoEm: hojeISO(),
      categoria,
      ecc: ecc || null,
      animais: porNum ? [...new Set(lista)].map((n) => ({ n, s: "", entrou: hojeISO() })) : [],
      cabecas: porNum ? null : Number(cabecas) || 0,
      datas: {
        d0: { prev: modo === "sem" ? null : data, feito: jaFoi ? data : null },
        retirada: { feito: null }, iatf: { feito: null }, dg: { feito: null },
      },
      movs: pasto.trim() ? [{ data: hojeISO(), pasto: pasto.trim() }] : [],
      obs: obs.trim(),
    });
  };

  return (
    <Pagina
      titulo={codigo}
      sub={herdar ? `Vazias do ${herdar.codigo}, juntadas para protocolar de novo`
        : pj ? `Da projeção: ${pj.descricao || pj.qtd + " animais"}. Ao criar, ela sai da lista de projeções.` : "Lote novo"}
      voltar={herdar ? { h: "#/lote/" + herdar.id, nome: herdar.codigo } : { h: "#/", nome: "Início" }}
      estreita
    >
      <section className="cartao">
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
          <Abas itens={CATEGORIAS.map((c) => ({ id: c.k, nome: c.nome }))} valor={categoria} mudar={setCategoria} />
          <p className="aviso">
            {CATEGORIAS.find((c) => c.k === categoria).nome}: retira D{proto(d.cfg, categoria).retirada}, insemina D
            {proto(d.cfg, categoria).iatf}. O nome sai como {sugerido}.
          </p>
        </div>

        <div className="campo">
          <label>Escore de condição corporal do lote</label>
          <div className="escores">
            {ESCORES.map((v) => (
              <button type="button" key={v} className={"escore" + (ecc === v ? " on" : "")} onClick={() => setEcc(ecc === v ? "" : v)}>{v}</button>
            ))}
          </div>
          <p className="aviso">Opcional, mas é o que mais explica diferença de prenhez entre lotes.</p>
        </div>

        <div className="campo">
          <label>Protocolo</label>
          <Abas
            itens={[{ id: "ja", nome: "Já protocolei" }, { id: "depois", nome: "Tenho data marcada" }, { id: "sem", nome: "Só formei o lote" }]}
            valor={modo} mudar={setModo} />
          {modo !== "sem" && (
            <input type="date" aria-label="Data do protocolo" value={data} onChange={(e) => setData(e.target.value)} style={{ marginTop: 10 }} />
          )}
          {modo === "sem" && (
            <p className="aviso">
              O lote fica separado na lista, esperando protocolo. Quando você marcar a data, ele entra na agenda e
              as outras etapas se organizam sozinhas.
            </p>
          )}
        </div>

        <div className="campo">
          <label htmlFor="onde">Onde o lote está</label>
          <input id="onde" value={pasto} onChange={(e) => setPasto(e.target.value)} placeholder="ex.: pasto 5 e 6, piquete 2" />
        </div>

        <div className="campo">
          <label htmlFor="obs">Observação</label>
          <textarea id="obs" rows={2} value={obs} onChange={(e) => setObs(e.target.value)}
            placeholder="ex.: novilhas de primeira cria, gado do arrendamento" />
        </div>

        <div className="campo" style={{ marginBottom: 0 }}>
          <label>Animais</label>
          <Abas itens={[{ id: "num", nome: "Por número" }, { id: "qtd", nome: "Só a quantidade" }]}
            valor={porNum ? "num" : "qtd"} mudar={(v) => setPorNum(v === "num")} />
          {porNum ? (
            <>
              <textarea rows={5} aria-label="Números dos animais" value={nums} onChange={(e) => setNums(e.target.value)}
                placeholder="112 118 240 305 ..." style={{ marginTop: 10 }} />
              <p className="aviso">
                <strong>{lista.length} animais.</strong> Pode colar separado por espaço, vírgula ou uma por linha. Repetidos entram uma vez só.
              </p>
            </>
          ) : (
            <>
              <input inputMode="numeric" aria-label="Quantidade de cabeças" value={cabecas} onChange={(e) => setCabecas(e.target.value)}
                placeholder="ex.: 50" style={{ marginTop: 10 }} />
              <p className="aviso">
                O lote roda normal só com a cabeçada. Os números você pode incluir depois, a qualquer momento, e aí
                o controle vaca por vaca começa a valer.
              </p>
            </>
          )}
        </div>
      </section>

      <div className="botoes">
        <button type="button" onClick={enviar} disabled={porNum ? !lista.length : !(Number(cabecas) > 0)}>Criar {codigo}</button>
        <button type="button" className="fantasma" onClick={() => window.history.back()}>Cancelar</button>
      </div>
    </Pagina>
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
                <span className={"situacao " + (x.a.s || "sem")}>{SITUACAO[x.a.s || ""]}</span>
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
                    <p key={j} className="hist ficha-linha">
                      <strong>{h.lote.codigo}</strong>, {h.fazenda}, protocolo {longo(h.protocolo)}
                      {x.a.origem && h.lote.id === x.l.id && <>, veio do {x.a.origem}</>}<br />
                      {h.ia ? `inseminada ${longo(h.ia)}${h.touro ? ` com ${h.touro}` : ""}` : "ainda não inseminada"}
                      {h.s === "prenha" || h.s === "vazia" ? `, ${h.s}` : ""}
                    </p>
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

function Manejo({ d, faz, mudarLote }) {
  const [ondeId, setOndeId] = useState("todas");
  const [aberto, setAberto] = useState(null);
  const [f, setF] = useState({});
  const [rel, setRel] = useState(null);
  const [verFeitos, setVerFeitos] = useState(false);
  const lotes = ondeId === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === ondeId);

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
      acoes={<button type="button" onClick={() => setRel({ tudo: true })}>Relatório dos manejos</button>}
    >
      <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />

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
  const lotes = ondeId === "todas" ? d.lotes : d.lotes.filter((l) => l.fazendaId === ondeId);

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
              const ps = partos(lotes, d.cfg);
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

function Estoque({ d, salvar }) {
  const est = estoqueDe(d);
  const nec = necessidade(d);
  const gravarEst = (novoEst) => salvar({ ...d, estoque: novoEst });
  const prod = (pid) => est.produtos.find((p) => p.id === pid) || { nome: "produto apagado", unidade: "un" };

  /* lançamento */
  const [tipo, setTipo] = useState("entrada");
  const [lanc, setLanc] = useState({ produtoId: est.produtos[0] ? est.produtos[0].id : "", qtd: "", data: hojeISO(), obs: "" });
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
    gravarEst({ ...est, movs: [...est.movs, { id: String(Date.now()), produtoId: lanc.produtoId, data: lanc.data, ...mov }] });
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
  const apagarProduto = (p) => {
    if (!window.confirm(`Tirar ${p.nome} da lista? O histórico dele continua guardado.`)) return;
    gravarEst({ ...est, produtos: est.produtos.filter((x) => x.id !== p.id), uso: est.uso.filter((u) => u.produtoId !== p.id) });
    setUso(uso.filter((u) => u.produtoId !== p.id));
  };

  const [verTudo, setVerTudo] = useState(false);
  const historico = [...est.movs].sort((a, b) => b.data.localeCompare(a.data) || String(b.id).localeCompare(String(a.id)));
  const apagarMov = (m) => {
    const aviso = m.auto ? " A etapa do lote continua marcada como feita; só o desconto do estoque é desfeito." : "";
    if (window.confirm(`Apagar este lançamento?${aviso}`)) gravarEst({ ...est, movs: est.movs.filter((x) => x.id !== m.id) });
  };

  /* quanto um animal usa no protocolo inteiro */
  const porAnimal = (pid, cat) => est.uso.filter((u) => u.produtoId === pid).reduce((s, u) => s + (Number(cat === "novilha" ? u.novilha : u.vaca) || 0), 0);

  return (
    <Pagina titulo="Estoque" sub="Medicamentos e sêmen da inseminação. Cada etapa marcada no lote desconta sozinha.">
      <div className="estoque-grade">
        {est.produtos.length === 0 && <p className="vazio">Nenhum produto cadastrado. Adicione abaixo.</p>}
        {est.produtos.map((p) => {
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
                  {est.produtos.map((p) => <option key={p.id} value={p.id}>{p.nome} ({fmtQtd(saldoDe(est, p.id))} {UNIDADES[p.unidade]})</option>)}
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

          <section className="cartao">
            <button type="button" className="dobra" onClick={() => setVerTudo(!verTudo)} aria-expanded={verTudo}>
              <span>Histórico <span className="contador">{historico.length}</span></span>
              <span className="seta">{verTudo ? "mostrar menos" : "ver tudo"}</span>
            </button>
            {historico.length === 0 && <p className="vazio" style={{ marginTop: 10 }}>Nada lançado ainda.</p>}
            {(verTudo ? historico : historico.slice(0, 8)).map((m) => (
              <div className={"mov mov-" + m.tipo} key={m.id}>
                <span className="mov-qtd">
                  {m.tipo === "entrada" || (m.tipo === "ajuste" && m.qtd > 0) ? "+" : "−"}{fmtQtd(Math.abs(m.qtd))}
                  <small> {UNIDADES[prod(m.produtoId).unidade]}</small>
                </span>
                <span className="mov-corpo">
                  <b>{prod(m.produtoId).nome}</b>
                  <span className="ag-loc">
                    {curto(m.data)} · {m.tipo === "entrada" ? "entrada" : m.tipo === "ajuste" ? "correção de saldo" : m.auto ? `${NOME_ETAPA[m.etapa] || m.etapa} do ${m.loteCodigo}, ${m.animais} animais` : "saída"}
                    {m.obs ? ` · ${m.obs}` : ""}
                  </span>
                </span>
                <button type="button" className="fantasma mini perigo" onClick={() => apagarMov(m)}>Apagar</button>
              </div>
            ))}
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
                    {est.produtos.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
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
              <button type="button" className="fantasma mini" disabled={!est.produtos.length}
                onClick={() => setUso([...uso, { id: "u" + Date.now(), produtoId: est.produtos[0].id, etapa: "d0", vaca: "", novilha: "" }])}>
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
            {est.produtos.map((p) => (
              <div className="linha-lista" key={p.id}>
                <span className="linha-nome">{p.nome}</span>
                <span className="linha-info">em {UNIDADES[p.unidade]}</span>
                <button type="button" className="fantasma mini perigo" onClick={() => apagarProduto(p)}>Tirar</button>
              </div>
            ))}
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
    </Pagina>
  );
}

/* -------------------------------------------------------------- exportar  */

function Exportar({ d, faz, salvar }) {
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
      const l = ["Data;Produto;Unidade;Tipo;Quantidade;Lote;Etapa;Animais;Observacao"];
      [...est.movs].sort((a, b) => a.data.localeCompare(b.data)).forEach((m) => {
        const sinal = m.tipo === "saida" ? -1 : 1;
        l.push([
          longo(m.data), pr(m.produtoId).nome, UNIDADES[pr(m.produtoId).unidade],
          m.tipo === "ajuste" ? "correcao" : m.tipo, String(sinal * m.qtd).replace(".", ","),
          m.loteCodigo || "", m.etapa ? NOME_ETAPA[m.etapa] || m.etapa : "", m.animais || "",
          (m.obs || "").replace(/[;\n]/g, " "),
        ].join(";"));
      });
      l.push("");
      l.push("Saldo atual");
      est.produtos.forEach((p) => l.push([p.nome, UNIDADES[p.unidade], String(saldoDe(est, p.id)).replace(".", ",")].join(";")));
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

  return (
    <Pagina titulo="Exportar" sub="Abre no Excel separado por ponto e vírgula" estreita>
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
