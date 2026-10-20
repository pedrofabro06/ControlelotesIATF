/* conversa com o servidor; fetch só lança erro quando não há conexão */
async function chamar(metodo, url, corpo) {
  const r = await fetch(url, {
    method: metodo,
    headers: corpo ? { "Content-Type": "application/json" } : {},
    body: corpo ? JSON.stringify(corpo) : undefined,
    credentials: "same-origin",
  });
  let j = null;
  try { j = await r.json(); } catch { /* resposta sem corpo */ }
  return { status: r.status, ok: r.ok, j };
}

export const api = {
  eu: () => chamar("GET", "/api/eu"),
  status: () => chamar("GET", "/api/status"),
  compartilhar: (relatorio) => chamar("POST", "/api/compartilhar", { relatorio }),
  publico: (id) => chamar("GET", "/api/publico/" + encodeURIComponent(id)),
  entrar: (usuario, senha) => chamar("POST", "/api/login", { usuario, senha }),
  sair: () => chamar("POST", "/api/logout"),
  ler: () => chamar("GET", "/api/dados"),
  gravar: (dados, versao) => chamar("PUT", "/api/dados", { dados, versao }),
  senha: (atual, nova) => chamar("POST", "/api/senha", { atual, nova }),
  usuarios: () => chamar("GET", "/api/usuarios"),
  criarUsuario: (u) => chamar("POST", "/api/usuarios", u),
  apagarUsuario: (id) => chamar("DELETE", "/api/usuarios/" + id),
};

/* cópia no aparelho, para seguir trabalhando no curral sem sinal */
export const local = {
  ler(chave) {
    try { const v = localStorage.getItem(chave); return v ? JSON.parse(v) : null; } catch { return null; }
  },
  gravar(chave, valor) {
    try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* aparelho sem espaço ou modo privado */ }
  },
  apagar(chave) {
    try { localStorage.removeItem(chave); } catch { /* idem */ }
  },
};
