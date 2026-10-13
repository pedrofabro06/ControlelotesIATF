import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { api } from "./api.js";
import "./estilo.css";

function Entrar({ entrou }) {
  const [usuario, setUsuario] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState("");
  const [indo, setIndo] = useState(false);

  const enviar = async (e) => {
    e.preventDefault();
    setIndo(true);
    setErro("");
    try {
      const r = await api.entrar(usuario, senha);
      if (r.ok) entrou(r.j);
      else setErro((r.j && r.j.erro) || "Não deu para entrar.");
    } catch {
      setErro("Sem conexão com o servidor. Confira a internet.");
    }
    setIndo(false);
  };

  return (
    <div className="entrada">
      <form className="entrada-cartao" onSubmit={enviar}>
        <div className="entrada-marca">
          <img src="/logo.png" alt="" className="entrada-logo" width="128" height="128" />
          <p className="entrada-fabro">FABRO</p>
          <p className="entrada-tag">Fruticultura e Agropecuária</p>
        </div>
        <div className="entrada-titulo">
          <h1>Controle de Lotes</h1>
          <p className="sub">IATF, curral, manejo e toque, tudo num lugar só.</p>
        </div>
        <div className="campo">
          <label htmlFor="u">Usuário</label>
          <input id="u" autoComplete="username" autoCapitalize="none" value={usuario} onChange={(e) => setUsuario(e.target.value)} required />
        </div>
        <div className="campo">
          <label htmlFor="s">Senha</label>
          <input id="s" type="password" autoComplete="current-password" value={senha} onChange={(e) => setSenha(e.target.value)} required />
        </div>
        {erro && <p className="erro-texto">{erro}</p>}
        <button type="submit" className="largo" disabled={indo}>{indo ? "Entrando…" : "Entrar"}</button>
      </form>
    </div>
  );
}

function Raiz() {
  const [eu, setEu] = useState(undefined);

  useEffect(() => {
    api.eu()
      .then((r) => setEu(r.ok ? r.j : null))
      .catch(() => setEu("offline"));
  }, []);

  const sair = async () => {
    try { await api.sair(); } catch { /* sem conexão, só sai da tela */ }
    setEu(null);
  };

  if (eu === undefined) return <div className="carregando">Abrindo o caderno…</div>;
  if (eu === null) return <Entrar entrou={setEu} />;
  /* sem internet ao abrir: entra com a cópia do aparelho */
  return <App eu={eu === "offline" ? { nome: "", admin: false, offline: true } : eu} sair={sair} expirou={() => setEu(null)} />;
}

createRoot(document.getElementById("raiz")).render(
  <StrictMode>
    <Raiz />
  </StrictMode>
);
