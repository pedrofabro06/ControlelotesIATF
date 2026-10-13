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
const vivos = (l) => l.animais.filter((a) => !a.morta);
const cab = (l) => vivos(l).length + (Number(l.cabecas) || 0);
const semNumeros = (l) => (Number(l.cabecas) || 0) > 0;
const entradaDe = (a, l) => a.entrou || l.criadoEm || l.datas.d0.feito || l.datas.d0.prev || null;
const SITUACAO = { "": "sem resultado", prenha: "prenha", vazia: "vazia", fora: "fora do lote", parida: "parida", morta: "morta" };
/* parida e morta não apagam o resultado do toque: a taxa de prenhez continua valendo */
const situacaoDe = (a) => (a.morta ? "morta" : a.pariu ? "parida" : a.s || "");
const bezerrosVivos = (l) => (l.bezerros || []).filter((b) => !b.morto);

function partoDe(a, l, cfg) {
  if (a.s !== "prenha" || a.pariu || a.morta) return null;
  const ia = dataIAde(a, l);
  return ia ? somaDias(ia, GEST(cfg)) : null;
}

/* todas as prenhas que ainda vão parir, com data prevista, ordenadas */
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

/* ------------------------------------------------- nascimentos e mortes */

const CAT_MORTE = [
  { k: "bezerro", nome: "Bezerro", grupo: "Bezerros" },
  { k: "bezerra", nome: "Bezerra", grupo: "Bezerros" },
  { k: "vaca", nome: "Vaca", grupo: "Vacas" },
  { k: "novilha", nome: "Novilha", grupo: "Novilhas" },
  { k: "touro", nome: "Touro", grupo: "Touros e bois" },
  { k: "boi", nome: "Boi / garrote", grupo: "Touros e bois" },
  { k: "outro", nome: "Outro", grupo: "Outros" },
];
const catMorte = (k) => CAT_MORTE.find((c) => c.k === k) || CAT_MORTE[6];
const CAUSAS = ["Diarreia", "Pneumonia", "Tristeza / carrapato", "Problema no parto", "Picada de cobra", "Raio", "Acidente", "Fraqueza / magreza", "Causa desconhecida"];
const sexoNome = (s, qtd = 1) => (s === "femea" ? (qtd !== 1 ? "fêmeas" : "fêmea") : (qtd !== 1 ? "machos" : "macho"));

/* aplica um lançamento no lote (mãe parida, bezerro no lote, animal morto) e guarda no histórico */
function aplicarEvento(d, ev) {
  const { marcarMae, addBezerro, marcarAnimal, ...limpo } = ev;
  const auto = {};
  const lotes = d.lotes.map((l) => {
    if (!ev.loteId || l.id !== ev.loteId) return l;
    const nl = { ...l };
    if (ev.tipo === "nascimento") {
      if (marcarMae && ev.mae && nl.animais.some((a) => a.n === ev.mae)) {
        nl.animais = nl.animais.map((a) =>
          a.n === ev.mae ? { ...a, pariu: { data: ev.data, sexo: ev.sexo, bezerro: ev.animal || "" } } : a
        );
        auto.maeN = ev.mae;
      }
      if (addBezerro) {
        const novos = Array.from({ length: ev.quantidade }, (_, i) => ({
          id: ev.id + "-" + i,
          n: ev.quantidade === 1 ? ev.animal || "" : "",
          sexo: ev.sexo,
          mae: ev.mae || "",
          nasceu: ev.data,
        }));
        nl.bezerros = [...(nl.bezerros || []), ...novos];
        auto.bezerros = novos.map((b) => b.id);
      }
    } else if (ev.bezerroId) {
      nl.bezerros = (nl.bezerros || []).map((b) => (b.id === ev.bezerroId ? { ...b, morto: { data: ev.data, causa: ev.causa } } : b));
      auto.bezerroMorto = ev.bezerroId;
    } else if (marcarAnimal && ev.animal && nl.animais.some((a) => a.n === ev.animal && !a.morta)) {
      nl.animais = nl.animais.map((a) => (a.n === ev.animal ? { ...a, morta: { data: ev.data, causa: ev.causa } } : a));
      auto.animalN = ev.animal;
    }
    return nl;
  });
  return { ...d, lotes, eventos: [...(d.eventos || []), { ...limpo, auto }] };
}

/* apagar um lançamento desfaz o que ele mudou no lote */
function reverterEvento(d, ev) {
  const a = ev.auto || {};
  const lotes = d.lotes.map((l) => {
    if (!ev.loteId || l.id !== ev.loteId) return l;
    const nl = { ...l };
    if (a.maeN) nl.animais = nl.animais.map((x) => (x.n === a.maeN ? (({ pariu, ...r }) => r)(x) : x));
    if (a.animalN) nl.animais = nl.animais.map((x) => (x.n === a.animalN ? (({ morta, ...r }) => r)(x) : x));
    if (a.bezerros) nl.bezerros = (nl.bezerros || []).filter((b) => !a.bezerros.includes(b.id));
    if (a.bezerroMorto) nl.bezerros = (nl.bezerros || []).map((b) => (b.id === a.bezerroMorto ? (({ morto, ...r }) => r)(b) : b));
    return nl;
  });
  return { ...d, lotes, eventos: (d.eventos || []).filter((x) => x.id !== ev.id) };
}

function resumoEventos(eventos) {
  const r = { nasc: 0, machos: 0, femeas: 0, mortes: 0, porGrupo: {}, porCausa: {}, bezerrosMortos: 0 };
  eventos.forEach((e) => {
    const q = Number(e.quantidade) || 1;
    if (e.tipo === "nascimento") {
      r.nasc += q;
      if (e.sexo === "femea") r.femeas += q; else r.machos += q;
    } else {
      r.mortes += q;
      const g = catMorte(e.categoria).grupo;
      r.porGrupo[g] = (r.porGrupo[g] || 0) + q;
      const c = (e.causa || "").trim() || "Sem causa anotada";
      r.porCausa[c] = (r.porCausa[c] || 0) + q;
      if (g === "Bezerros") r.bezerrosMortos += q;
    }
  });
  return r;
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
  berco: <><path d="M12 21s-7-4.35-7-10a4 4 0 0 1 7-2.65A4 4 0 0 1 19 11c0 5.65-7 10-7 10z" /><path d="M12 11v4M10 13h4" /></>,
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
  { r: "ocorrencias", h: "#/ocorrencias", nome: "Nascimentos e mortes", ic: "berco" },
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

  const salvar = (novo) => {
    if (!leu) {
      setErro("Não vou salvar enquanto não conseguir ler o que já existe, para não apagar seus lotes. Feche e abra de novo.");
      return;
    }
    setD(novo);
    pendente.current = novo;
    local.gravar(PENDENTE, { dados: novo, base: versao.current });
    descarregar();
  };

  const juntar = (destinoId, origemId) => {
    const de = d.lotes.find((l) => l.id === destinoId);
    const o = d.lotes.find((l) => l.id === origemId);
    if (!de || !o || de.id === o.id) return;
    const tem = new Set(de.animais.map((a) => a.n));
    const vindos = o.animais.filter((a) => !tem.has(a.n)).map((a) => ({ ...a, origem: a.origem || o.codigo }));
    const bezerrosVindos = (o.bezerros || []).map((b) => ({ ...b, origem: b.origem || o.codigo }));
    const soma = (k) => ((de.dgTotal && de.dgTotal[k]) || 0) + ((o.dgTotal && o.dgTotal[k]) || 0);
    const novo = {
      ...de,
      animais: [...de.animais, ...vindos],
      bezerros: [...(de.bezerros || []), ...bezerrosVindos],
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
    const bezerrosVoltam = (de.bezerros || []).filter((b) => b.origem === j.codigo).map(({ origem, ...r }) => r);
    const restaurado = {
      ...base,
      id: String(Date.now()),
      codigo: j.codigo,
      animais: voltam,
      bezerros: bezerrosVoltam,
      cabecas: Math.max(0, Number(j.qtd || 0) - voltam.length),
      juncoes: [],
    };
    const sobra = {
      ...de,
      animais: de.animais.filter((a) => a.origem !== j.codigo),
      bezerros: (de.bezerros || []).filter((b) => b.origem !== j.codigo),
      cabecas: Math.max(0, (Number(de.cabecas) || 0) - Math.max(0, Number(j.qtd || 0) - voltam.length)),
      juncoes: (de.juncoes || []).filter((_, i) => i !== indice),
    };
    salvar({ ...d, lotes: [...d.lotes.map((l) => (l.id === destinoId ? sobra : l)), restaurado] });
  };

  const mudarLote = (id, fn) =>
    salvar({ ...d, lotes: d.lotes.map((l) => (l.id === id ? fn(l) : l)) });

  const registrarEvento = (ev) => salvar(aplicarEvento(d, ev));
  const apagarEvento = (id) => {
    const ev = (d.eventos || []).find((e) => e.id === id);
    if (ev) salvar(reverterEvento(d, ev));
  };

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
        registrarEvento={registrarEvento}
      />
    ) : (
      <Pagina titulo="Lote não encontrado" voltar={{ h: "#/", nome: "Início" }}>
        <p className="vazio">Esse lote foi apagado ou juntado em outro.</p>
      </Pagina>
    );
  } else if (r0 === "novo") {
    const herdar = rota[1] === "vazias" ? d.lotes.find((l) => l.id === rota[2]) : null;
    tela = (
      <NovoLote
        key={rota.join("/")}
        d={d}
        herdar={herdar}
        criar={(l) => { salvar({ ...d, lotes: [...d.lotes, l] }); ir("#/lote/" + l.id); }}
      />
    );
  } else if (r0 === "animais") tela = <Animais d={d} faz={faz} mudarLote={mudarLote} />;
  else if (r0 === "manejo") tela = <Manejo d={d} faz={faz} mudarLote={mudarLote} />;
  else if (r0 === "resumo") tela = <Resumo d={d} faz={faz} />;
  else if (r0 === "indices") tela = <Indices d={d} faz={faz} />;
  else if (r0 === "ocorrencias") tela = <Ocorrencias d={d} faz={faz} registrar={registrarEvento} apagar={apagarEvento} />;
  else if (r0 === "exportar") tela = <Exportar d={d} faz={faz} salvar={salvar} />;
  else if (r0 === "ajustes") tela = <Ajustes d={d} salvar={salvar} eu={eu} sair={sair} />;
  else if (r0 === "mais") tela = <Mais sair={sair} eu={eu} />;
  else tela = <Inicio d={d} faz={faz} agenda={agenda} aba={aba} setAba={setAba} />;

  const ativo = (r) => (r === "mais" ? ["mais", "ocorrencias", "resumo", "exportar", "ajustes"].includes(r0) : r === r0 || (r === "" && ["lote", "novo"].includes(r0)));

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

function Inicio({ d, faz, agenda, aba, setAba }) {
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
          {bezerrosVivos(l).length > 0 && ` · ${bezerrosVivos(l).length} bezerros ao pé`}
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

function Detalhe({ lote, d, faz, mudar, apagar, juntar, desfazer, registrarEvento }) {
  const [lancar, setLancar] = useState(null); // 'nascimento' | 'morte' | {morteBezerro}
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
            <h1>{lote.codigo}</h1>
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
            <h2>Animais <span className="contador">{vivos(lote).length}</span></h2>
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
                <button type="button" key={a.n} className={"animal " + situacaoDe(a) + (sel === a.n ? " sel" : "")}
                  onClick={() => setSel(sel === a.n ? null : a.n)}>
                  {a.n}
                </button>
              ))}
            </div>
            {lote.animais.length > 0 && (
              <p className="legenda">
                <span className="ponto prenha" /> prenha <span className="ponto vazia" /> vazia <span className="ponto parida" /> parida
                <span className="ponto fora" /> fora do lote <span className="ponto morta" /> morta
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
              </div>
            )}

            {vazias > 0 && res.modo === "individual" && (
              <button type="button" className="fantasma" style={{ marginTop: 14 }} onClick={() => ir("#/novo/vazias/" + lote.id)}>
                Montar novo lote com as {vazias} vazias
              </button>
            )}
          </section>

          <section className="cartao">
            <h2>Nascimentos e mortes</h2>
            <div className="botoes">
              <button type="button" className={lancar === "nascimento" ? "" : "fantasma"} onClick={() => setLancar(lancar === "nascimento" ? null : "nascimento")}>
                Lançar nascimento
              </button>
              <button type="button" className={lancar === "morte" ? "" : "fantasma"} onClick={() => setLancar(lancar === "morte" ? null : "morte")}>
                Lançar morte
              </button>
            </div>
            {lancar && (
              <FormOcorrencia
                key={typeof lancar === "string" ? lancar : "b" + lancar.bezerroId}
                d={d}
                tipoInicial={typeof lancar === "string" ? lancar : "morte"}
                loteFixo={lote}
                bezerroInicial={typeof lancar === "object" ? lancar.bezerroId : null}
                salvar={(ev) => { registrarEvento(ev); setLancar(null); }}
                cancelar={() => setLancar(null)}
              />
            )}

            {(lote.bezerros || []).length > 0 && (
              <div className="bezerros">
                <p className="rotulo-forte" style={{ marginTop: 16 }}>
                  Bezerros ao pé: {bezerrosVivos(lote).length}
                  {(() => {
                    const v = bezerrosVivos(lote);
                    const f = v.filter((b) => b.sexo === "femea").length;
                    return v.length ? <span className="indice-info"> ({v.length - f} {sexoNome("macho", v.length - f)}, {f} {sexoNome("femea", f)})</span> : null;
                  })()}
                </p>
                {(lote.bezerros || []).map((b) => (
                  <div className={"linha-lista" + (b.morto ? " apagada" : "")} key={b.id}>
                    <span className={"sexo " + b.sexo}>{b.sexo === "femea" ? "F" : "M"}</span>
                    <span className="linha-nome">{b.n || "sem número"}</span>
                    <span className="linha-info">
                      nasceu {longo(b.nasceu)}{b.mae ? `, filho da ${b.mae}` : ""}
                      {b.morto && <span className="alerta-texto">, morreu {longo(b.morto.data)}</span>}
                    </span>
                    {!b.morto && (
                      <button type="button" className="fantasma mini perigo" onClick={() => setLancar({ bezerroId: b.id })}>Morreu</button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <p className="aviso">O histórico completo da fazenda fica em <a className="link" href="#/ocorrencias">Nascimentos e mortes</a>.</p>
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

/* ----------------------------------------------------------- modo curral  */

function Curral({ lote, d, mudar, fechar }) {
  const inicial = (proximaEtapa(lote) || ETAPAS[0]).k;
  const [etapa, setEtapa] = useState(inicial);
  const [lidos, setLidos] = useState([]);
  const [ultimo, setUltimo] = useState(null);
  const [txt, setTxt] = useState("");
  const [touro, setTouro] = useState(lote.touro || "");
  const campo = useRef(null);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = ""; };
  }, []);

  const nomes = vivos(lote).map((a) => a.n);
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
        [etapa]: { data: hojeISO(), presentes: ok, ausentes: faltam, total: vivos(l).length },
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
            <div className="n">{ok.length}<small> de {nomes.length}</small></div>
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
            inputMode="numeric"
            aria-label="Número do animal"
            value={txt}
            placeholder="número"
            onChange={(e) => setTxt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && passar()}
          />
          <button type="button" className="largo grande" onClick={passar}>Passar animal</button>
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

function NovoLote({ d, herdar, criar }) {
  const [fazendaId, setFazendaId] = useState(herdar ? herdar.fazendaId : d.fazendas[0].id);
  const [modo, setModo] = useState(herdar ? "depois" : "ja");
  const [cod, setCod] = useState(null);
  const [ecc, setEcc] = useState("");
  const [porNum, setPorNum] = useState(true);
  const [categoria, setCategoria] = useState(herdar ? catDe(herdar) : "vaca");
  const [obs, setObs] = useState(herdar ? `Vazias do ${herdar.codigo}` : "");
  const [cabecas, setCabecas] = useState("");
  const [data, setData] = useState(hojeISO());
  const [pasto, setPasto] = useState("");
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
      sub={herdar ? `Vazias do ${herdar.codigo}, juntadas para protocolar de novo` : "Lote novo"}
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

function Animais({ d, faz, mudarLote }) {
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
        if (sit !== "todas" && situacaoDe(a) !== sit) return;
        if (touro !== "todos" && t !== touro) return;
        if (busca.trim() && !a.n.includes(busca.trim())) return;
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
          <input id="busca" inputMode="numeric" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="ex.: 505" />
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
            <option value="parida">Paridas</option>
            <option value="fora">Fora do lote</option>
            <option value="morta">Mortas</option>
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
                <span className={"situacao " + (situacaoDe(x.a) || "sem")}>{SITUACAO[situacaoDe(x.a)]}</span>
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

/* ------------------------------------------------ nascimentos e mortes  */

const descEvento = (e) => {
  const q = Number(e.quantidade) || 1;
  if (e.tipo === "nascimento") {
    return `${q} ${q > 1 ? "bezerros" : e.sexo === "femea" ? "bezerra" : "bezerro"} (${sexoNome(e.sexo, q)})` +
      (e.animal ? `, nº ${e.animal}` : "") + (e.mae ? `, mãe ${e.mae}` : "");
  }
  return (q > 1 ? `${q} × ` : "") + catMorte(e.categoria).nome + (e.animal ? ` nº ${e.animal}` : "") + (e.causa ? `, ${e.causa.toLowerCase()}` : "");
};

function FormOcorrencia({ d, tipoInicial, loteFixo, bezerroInicial, salvar, cancelar }) {
  const bezFixo = loteFixo && bezerroInicial ? (loteFixo.bezerros || []).find((b) => b.id === bezerroInicial) : null;
  const [tipo, setTipo] = useState(tipoInicial || "nascimento");
  const [data, setData] = useState(hojeISO());
  const [fazendaId, setFazendaId] = useState(loteFixo ? loteFixo.fazendaId : d.fazendas[0].id);
  const [loteId, setLoteId] = useState(loteFixo ? loteFixo.id : "");
  const [sexo, setSexo] = useState(bezFixo ? bezFixo.sexo : "");
  const [mae, setMae] = useState("");
  const [numero, setNumero] = useState(bezFixo ? bezFixo.n : "");
  const [qtd, setQtd] = useState("1");
  const [categoria, setCategoria] = useState(bezFixo ? (bezFixo.sexo === "femea" ? "bezerra" : "bezerro") : "bezerro");
  const [causa, setCausa] = useState("");
  const [obs, setObs] = useState("");
  const [marcarMae, setMarcarMae] = useState(true);
  const [addBezerro, setAddBezerro] = useState(true);
  const [marcarAnimal, setMarcarAnimal] = useState(true);

  const lote = d.lotes.find((l) => l.id === loteId) || null;
  const lotesDaFazenda = d.lotes.filter((l) => l.fazendaId === fazendaId);
  const prenhas = lote ? lote.animais.filter((a) => a.s === "prenha" && !a.pariu && !a.morta) : [];
  const maeNoLote = lote && mae.trim() ? lote.animais.find((a) => a.n === mae.trim()) : null;
  const quantidade = Math.max(1, parseInt(qtd, 10) || 1);
  const num = numero.trim();
  const bezerroAlvo = bezFixo || (lote && num ? bezerrosVivos(lote).find((b) => b.n === num) : null);
  const animalAlvo = !bezerroAlvo && lote && num ? lote.animais.find((a) => a.n === num && !a.morta) : null;

  const pode = tipo === "nascimento" ? !!sexo : !!categoria;

  const enviar = () => {
    if (!pode) return;
    const nasc = tipo === "nascimento";
    salvar({
      id: String(Date.now()),
      tipo,
      data,
      fazendaId: lote ? lote.fazendaId : fazendaId,
      loteId: lote ? lote.id : null,
      loteCodigo: lote ? lote.codigo : "",
      quantidade: num ? 1 : quantidade,
      sexo: nasc ? sexo : bezerroAlvo ? bezerroAlvo.sexo : "",
      categoria: nasc ? (sexo === "femea" ? "bezerra" : "bezerro") : categoria,
      animal: num,
      mae: nasc ? mae.trim() : "",
      causa: nasc ? "" : causa.trim(),
      obs: obs.trim(),
      bezerroId: !nasc && bezerroAlvo ? bezerroAlvo.id : null,
      marcarMae: nasc && marcarMae && !!maeNoLote,
      addBezerro: nasc && addBezerro && !!lote,
      marcarAnimal: !nasc && marcarAnimal && !!animalAlvo,
    });
  };

  return (
    <div className="form-ocorrencia">
      {!bezFixo && (
        <Abas itens={[{ id: "nascimento", nome: "Nascimento" }, { id: "morte", nome: "Morte" }]} valor={tipo} mudar={setTipo} />
      )}
      {bezFixo && <p className="rotulo-forte">Morte do bezerro {bezFixo.n || "sem número"}{bezFixo.mae ? `, filho da ${bezFixo.mae}` : ""}</p>}

      <div className="dupla" style={{ marginTop: 14 }}>
        <div className="campo">
          <label htmlFor="oc-data">Dia</label>
          <input id="oc-data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
        </div>
        {!loteFixo && (
          <div className="campo">
            <label htmlFor="oc-faz">Fazenda</label>
            <select id="oc-faz" value={fazendaId} onChange={(e) => { setFazendaId(e.target.value); setLoteId(""); }}>
              {d.fazendas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
            </select>
          </div>
        )}
      </div>
      {!loteFixo && (
        <div className="campo">
          <label htmlFor="oc-lote">Lote</label>
          <select id="oc-lote" value={loteId} onChange={(e) => setLoteId(e.target.value)}>
            <option value="">Nenhum, só no histórico da fazenda</option>
            {lotesDaFazenda.map((l) => <option key={l.id} value={l.id}>{l.codigo} ({cab(l)} animais)</option>)}
          </select>
        </div>
      )}

      {tipo === "nascimento" ? (
        <>
          <div className="campo">
            <label>Sexo</label>
            <Abas itens={[{ id: "macho", nome: "Macho" }, { id: "femea", nome: "Fêmea" }]} valor={sexo} mudar={setSexo} />
          </div>
          <div className="campo">
            <label htmlFor="oc-mae">Número da mãe</label>
            <input id="oc-mae" inputMode="numeric" value={mae} onChange={(e) => setMae(e.target.value)} placeholder="opcional" />
            {prenhas.length > 0 && (
              <>
                <p className="aviso">Prenhas deste lote que ainda não pariram, toque para escolher:</p>
                <div className="animais" style={{ marginTop: 6 }}>
                  {prenhas.slice(0, 80).map((a) => (
                    <button type="button" key={a.n} className={"animal prenha" + (mae === a.n ? " sel" : "")} onClick={() => setMae(mae === a.n ? "" : a.n)}>{a.n}</button>
                  ))}
                </div>
              </>
            )}
            {mae.trim() && lote && !maeNoLote && (
              <p className="aviso">A vaca {mae.trim()} não está no {lote.codigo}. O nascimento entra só no histórico.</p>
            )}
          </div>
          <div className="dupla">
            <div className="campo">
              <label htmlFor="oc-num">Número do bezerro</label>
              <input id="oc-num" value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="opcional" />
            </div>
            {!num && (
              <div className="campo">
                <label htmlFor="oc-qtd">Quantos nasceram</label>
                <input id="oc-qtd" inputMode="numeric" value={qtd} onChange={(e) => setQtd(e.target.value)} />
              </div>
            )}
          </div>
          {lote && (
            <div className="opcoes-auto">
              {maeNoLote && (
                <label className="marcador">
                  <input type="checkbox" checked={marcarMae} onChange={(e) => setMarcarMae(e.target.checked)} />
                  Marcar a vaca {maeNoLote.n} como parida
                </label>
              )}
              <label className="marcador">
                <input type="checkbox" checked={addBezerro} onChange={(e) => setAddBezerro(e.target.checked)} />
                Colocar {quantidade > 1 && !num ? `os ${quantidade} bezerros` : "o bezerro"} no {lote.codigo}
              </label>
              <p className="aviso">Desmarque para lançar só no histórico, sem mexer no lote.</p>
            </div>
          )}
        </>
      ) : (
        <>
          {!bezFixo && (
            <div className="campo">
              <label htmlFor="oc-cat">O que morreu</label>
              <select id="oc-cat" value={categoria} onChange={(e) => setCategoria(e.target.value)}>
                {CAT_MORTE.map((c) => <option key={c.k} value={c.k}>{c.nome}</option>)}
              </select>
            </div>
          )}
          {!bezFixo && (
            <div className="dupla">
              <div className="campo">
                <label htmlFor="oc-num">Número do animal</label>
                <input id="oc-num" value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="opcional" />
              </div>
              {!num && (
                <div className="campo">
                  <label htmlFor="oc-qtd">Quantos morreram</label>
                  <input id="oc-qtd" inputMode="numeric" value={qtd} onChange={(e) => setQtd(e.target.value)} />
                </div>
              )}
            </div>
          )}
          {!bezFixo && bezerroAlvo && <p className="aviso">É o bezerro {bezerroAlvo.n} do {lote.codigo}. Ele fica marcado como morto no lote.</p>}
          {animalAlvo && (
            <label className="marcador">
              <input type="checkbox" checked={marcarAnimal} onChange={(e) => setMarcarAnimal(e.target.checked)} />
              Marcar a {animalAlvo.n} como morta no {lote.codigo}
            </label>
          )}
          <div className="campo">
            <label htmlFor="oc-causa">Causa</label>
            <input id="oc-causa" list="oc-causas" value={causa} onChange={(e) => setCausa(e.target.value)} placeholder="escolha ou escreva" />
            <datalist id="oc-causas">{CAUSAS.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
        </>
      )}

      <div className="campo">
        <label htmlFor="oc-obs">Observação</label>
        <input id="oc-obs" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="opcional" />
      </div>
      <div className="botoes">
        <button type="button" onClick={enviar} disabled={!pode}>
          {tipo === "nascimento" ? "Lançar nascimento" : "Lançar morte"}
        </button>
        <button type="button" className="fantasma" onClick={cancelar}>Cancelar</button>
        {tipo === "nascimento" && !sexo && <span className="aviso" style={{ marginTop: 0 }}>Escolha o sexo.</span>}
      </div>
    </div>
  );
}

const PERIODOS = [
  { id: "mes", nome: "Este mês" },
  { id: "30", nome: "30 dias" },
  { id: "ano", nome: "Este ano" },
  { id: "tudo", nome: "Tudo" },
];

function Ocorrencias({ d, faz, registrar, apagar }) {
  const [ondeId, setOndeId] = useState("todas");
  const [periodo, setPeriodo] = useState("mes");
  const [form, setForm] = useState(null);
  const [filtroTipo, setFiltroTipo] = useState("todos");
  const hoje = hojeISO();

  const eventos = (d.eventos || [])
    .filter((e) => ondeId === "todas" || e.fazendaId === ondeId)
    .filter((e) =>
      periodo === "tudo" ? true
        : periodo === "mes" ? e.data.slice(0, 7) === hoje.slice(0, 7)
        : periodo === "ano" ? e.data.slice(0, 4) === hoje.slice(0, 4)
        : emDias(e.data) >= -30
    )
    .sort((a, b) => b.data.localeCompare(a.data) || b.id.localeCompare(a.id));
  const r = resumoEventos(eventos);
  const mortalidade = r.nasc > 0 ? Math.round((r.bezerrosMortos / r.nasc) * 1000) / 10 : null;
  const lista = eventos.filter((e) => filtroTipo === "todos" || e.tipo === filtroTipo);

  const meses = {};
  eventos.forEach((e) => {
    const k = e.data.slice(0, 7);
    meses[k] = meses[k] || { nasc: 0, mortes: 0 };
    if (e.tipo === "nascimento") meses[k].nasc += Number(e.quantidade) || 1;
    else meses[k].mortes += Number(e.quantidade) || 1;
  });
  const listaMeses = Object.entries(meses).sort((a, b) => b[0].localeCompare(a[0]));
  const maxMes = Math.max(1, ...listaMeses.map(([, v]) => Math.max(v.nasc, v.mortes)));

  const onde = ondeId === "todas" ? "Todas as fazendas" : faz(ondeId).nome;
  const nomePeriodo = PERIODOS.find((p) => p.id === periodo).nome.toLowerCase();

  const texto = useMemo(() => {
    let t = `*NASCIMENTOS E MORTES*\n_${onde} · ${nomePeriodo} · emitido ${curto(hojeISO())}_\n`;
    t += `\n🐮 *Nasceram: ${r.nasc}*`;
    if (r.nasc) t += ` (${r.machos} ${sexoNome("macho", r.machos)}, ${r.femeas} ${sexoNome("femea", r.femeas)})`;
    t += `\n✝️ *Morreram: ${r.mortes}*\n`;
    Object.entries(r.porGrupo).sort((a, b) => b[1] - a[1]).forEach(([g, n]) => { t += `   • ${g}: ${n}\n`; });
    if (mortalidade !== null) t += `📉 Mortalidade de bezerros: ${mortalidade}% (${r.bezerrosMortos} mortos para ${r.nasc} nascidos)\n`;
    const causas = Object.entries(r.porCausa).sort((a, b) => b[1] - a[1]);
    if (causas.length) {
      t += `\n*Causas das mortes*\n` + causas.map(([c, n]) => `   • ${c}: ${n}`).join("\n") + "\n";
    }
    if (eventos.length) {
      t += `\n*Lançamentos*\n`;
      eventos.slice(0, 20).forEach((e) => {
        t += `${curto(e.data)} ${e.tipo === "nascimento" ? "🟢" : "🔴"} ${descEvento(e)}${e.loteCodigo ? ` (${e.loteCodigo})` : ""}\n`;
      });
      if (eventos.length > 20) t += `_e mais ${eventos.length - 20}_\n`;
    } else {
      t += `\nNenhum lançamento neste período.\n`;
    }
    return t.trim();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, ondeId, periodo]);

  return (
    <Pagina
      titulo="Nascimentos e mortes"
      sub="Histórico da fazenda, com resumo para mandar no grupo"
      acoes={
        <>
          <button type="button" onClick={() => setForm(form === "nascimento" ? null : "nascimento")}>Lançar nascimento</button>
          <button type="button" className="fantasma" onClick={() => setForm(form === "morte" ? null : "morte")}>Lançar morte</button>
        </>
      }
    >
      {form && (
        <section className="cartao">
          <FormOcorrencia key={form} d={d} tipoInicial={form}
            salvar={(ev) => { registrar(ev); setForm(null); }} cancelar={() => setForm(null)} />
        </section>
      )}

      <div className="filtros-linha">
        <Abas itens={[{ id: "todas", nome: "Todas" }, ...d.fazendas]} valor={ondeId} mudar={setOndeId} />
        <Abas itens={PERIODOS} valor={periodo} mudar={setPeriodo} />
      </div>

      <div className="numeros">
        <div className="numero bom">
          <span className="numero-rot">Nasceram</span>
          <span className="numero-val">{r.nasc}</span>
          <span className="numero-sub">{r.machos} {sexoNome("macho", r.machos)}, {r.femeas} {sexoNome("femea", r.femeas)}</span>
        </div>
        <div className="numero ruim">
          <span className="numero-rot">Morreram</span>
          <span className="numero-val">{r.mortes}</span>
          <span className="numero-sub">{r.bezerrosMortos} {r.bezerrosMortos === 1 ? "bezerro" : "bezerros"}</span>
        </div>
        <div className="numero">
          <span className="numero-rot">Mortalidade de bezerros</span>
          <span className="numero-val">{mortalidade === null ? "—" : mortalidade + "%"}</span>
          <span className="numero-sub">
            {mortalidade === null
              ? "sem nascimento no período"
              : `${r.bezerrosMortos} ${r.bezerrosMortos === 1 ? "morto" : "mortos"} para ${r.nasc} ${r.nasc === 1 ? "nascido" : "nascidos"}`}
          </span>
        </div>
        <div className="numero destaque">
          <span className="numero-rot">Saldo</span>
          <span className="numero-val">{r.nasc - r.mortes > 0 ? "+" : ""}{r.nasc - r.mortes}</span>
          <span className="numero-sub">nascidos menos mortos</span>
        </div>
      </div>

      <div className="colunas">
        <div className="coluna">
          <section className="cartao">
            <div className="cartao-topo">
              <h2>Lançamentos <span className="contador">{lista.length}</span></h2>
              <Abas itens={[{ id: "todos", nome: "Todos" }, { id: "nascimento", nome: "Nascimentos" }, { id: "morte", nome: "Mortes" }]}
                valor={filtroTipo} mudar={setFiltroTipo} />
            </div>
            {lista.length === 0 && <p className="vazio" style={{ marginTop: 10 }}>Nada lançado neste período.</p>}
            {lista.map((e) => (
              <div className={"evento " + e.tipo} key={e.id}>
                <span className="evento-dia"><b>{e.data.slice(8, 10)}</b><small>{MES_C[Number(e.data.slice(5, 7)) - 1]}</small></span>
                <div className="evento-corpo">
                  <span className="evento-tipo">{e.tipo === "nascimento" ? "Nascimento" : "Morte"}</span>
                  <span className="evento-desc">{descEvento(e)}</span>
                  <span className="evento-onde">
                    {faz(e.fazendaId).nome}
                    {e.loteCodigo ? <> · {d.lotes.some((l) => l.id === e.loteId) ? <a className="link" href={"#/lote/" + e.loteId}>{e.loteCodigo}</a> : e.loteCodigo}</> : ""}
                    {e.obs ? ` · ${e.obs}` : ""}
                  </span>
                </div>
                <button type="button" className="fantasma mini perigo" onClick={() => {
                  const extra = e.auto && (e.auto.maeN || e.auto.bezerros || e.auto.animalN || e.auto.bezerroMorto)
                    ? " O que ele mudou no lote também volta como era." : "";
                  if (window.confirm(`Apagar este lançamento?${extra}`)) apagar(e.id);
                }}>Apagar</button>
              </div>
            ))}
          </section>
        </div>

        <div className="coluna">
          <section className="cartao">
            <h2>Mortes por categoria</h2>
            {Object.keys(r.porGrupo).length === 0 && <p className="vazio">Nenhuma morte neste período.</p>}
            {Object.entries(r.porGrupo).sort((a, b) => b[1] - a[1]).map(([g, n]) => (
              <Indice key={g} nome={g} valor={n} cor="var(--ruim)" />
            ))}
          </section>

          <section className="cartao">
            <h2>Causas</h2>
            {Object.keys(r.porCausa).length === 0 && <p className="vazio">Aparece aqui quando lançar uma morte.</p>}
            {Object.entries(r.porCausa).sort((a, b) => b[1] - a[1]).map(([c, n]) => (
              <Indice key={c} nome={c} valor={n} />
            ))}
          </section>

          <section className="cartao">
            <h2>Mês a mês</h2>
            {listaMeses.length === 0 && <p className="vazio">Sem lançamentos no período.</p>}
            {listaMeses.length > 0 && (
              <p className="legenda" style={{ marginTop: 0, marginBottom: 6 }}>
                <span className="ponto prenha" /> nasceram <span className="ponto vazia" /> morreram
              </p>
            )}
            {listaMeses.map(([k, v]) => (
              <div className="mes-barras" key={k}>
                <span className="mes-nome">{nomeMes(k + "-01")}</span>
                <div className="mes-linha" title={`${v.nasc} nasceram`}>
                  <span className="mes-barra nasc" style={{ width: (v.nasc / maxMes) * 100 + "%" }} /><b>{v.nasc}</b>
                </div>
                <div className="mes-linha" title={`${v.mortes} morreram`}>
                  <span className="mes-barra morte" style={{ width: (v.mortes / maxMes) * 100 + "%" }} /><b>{v.mortes}</b>
                </div>
              </div>
            ))}
          </section>
        </div>
      </div>

      <section className="cartao">
        <h2>Resumo para o grupo</h2>
        <div className="resumo" style={{ marginTop: 0, boxShadow: "none" }}>{texto}</div>
        <Copiar texto={texto} />
      </section>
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
    if (tipo === "ocorrencias") {
      const l = ["Data;Tipo;Fazenda;Lote;Categoria;Quantidade;Numero;Mae;Sexo;Causa;Observacao"];
      [...(d.eventos || [])].sort((a, b) => a.data.localeCompare(b.data)).forEach((e) => {
        l.push([
          longo(e.data), e.tipo === "nascimento" ? "nascimento" : "morte", faz(e.fazendaId).nome, e.loteCodigo || "",
          catMorte(e.categoria).nome, e.quantidade || 1, e.animal || "", e.mae || "",
          e.sexo ? sexoNome(e.sexo) : "", (e.causa || "").replace(/[;\n]/g, " "), (e.obs || "").replace(/[;\n]/g, " "),
        ].join(";"));
      });
      return l.join("\n");
    }
    const l = ["Fazenda;Lote;Local;Animal;Entrou;VeioDoLote;Inseminada;Touro;Situacao;PartoPrevisto"];
    d.lotes.forEach((x) =>
      x.animais.forEach((a) =>
        l.push([
          faz(x.fazendaId).nome, x.codigo, x.pasto, a.n,
          entradaDe(a, x) ? longo(entradaDe(a, x)) : "", a.origem || "",
          a.dataIA ? longo(a.dataIA) : "", a.touro || x.touro || "",
          SITUACAO[situacaoDe(a)], partoDe(a, x, d.cfg) ? longo(partoDe(a, x, d.cfg)) : "",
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
          { id: "ocorrencias", nome: "Nascimentos e mortes" },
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
