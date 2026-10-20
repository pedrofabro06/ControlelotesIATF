const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");

/* ------------------------------------------------------------------ banco */

const dataDir = process.env.DATA_DIR || __dirname;
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, "controle-lotes.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  usuario TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  admin INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessoes (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS dados (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  versao INTEGER NOT NULL,
  salvo_em TEXT NOT NULL,
  salvo_por TEXT
);
CREATE TABLE IF NOT EXISTS compartilhados (
  id TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  json TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  criado_por TEXT
);
CREATE TABLE IF NOT EXISTS historico (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  json TEXT NOT NULL,
  versao INTEGER NOT NULL,
  salvo_em TEXT NOT NULL,
  salvo_por TEXT
);
`);

if (db.prepare("SELECT COUNT(*) AS c FROM usuarios").get().c === 0) {
  const usuario = (process.env.ADMIN_USUARIO || "admin").trim().toLowerCase();
  const senha = process.env.ADMIN_SENHA || "lotes123";
  db.prepare("INSERT INTO usuarios (nome, usuario, senha_hash, admin) VALUES (?, ?, ?, 1)")
    .run("Administrador", usuario, bcrypt.hashSync(senha, 10));
  console.log(`>> Usuário inicial criado: ${usuario} / ${senha} (troque a senha em Ajustes)`);
}

/* ------------------------------------------------------------------ sessão */

const COOKIE = "lotes_sessao";
const VALIDADE_DIAS = 60;

function lerCookie(req, nome) {
  const bruto = req.headers.cookie || "";
  for (const parte of bruto.split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nome) return decodeURIComponent(v.join("="));
  }
  return null;
}

function gravarCookie(req, res, valor, maxAge) {
  const seguro = req.secure ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(valor)}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax${seguro}`);
}

function usuarioDaSessao(req) {
  const token = lerCookie(req, COOKIE);
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.nome, u.usuario, u.admin FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
    WHERE s.token = ? AND s.criado_em > datetime('now', ?)
  `).get(token, `-${VALIDADE_DIAS} days`) || null;
}

const exigeLogin = (req, res, next) => {
  const u = usuarioDaSessao(req);
  if (!u) return res.status(401).json({ erro: "Entre de novo." });
  req.usuario = u;
  next();
};
const exigeAdmin = (req, res, next) => (req.usuario.admin ? next() : res.status(403).json({ erro: "Só o administrador pode fazer isso." }));

/* tentativas de senha errada por IP, para segurar quem tentar adivinhar */
const tentativas = new Map();
function bloqueado(ip) {
  const t = tentativas.get(ip);
  if (!t) return false;
  if (Date.now() - t.desde > 15 * 60 * 1000) { tentativas.delete(ip); return false; }
  return t.n >= 10;
}
function errou(ip) {
  const t = tentativas.get(ip) || { n: 0, desde: Date.now() };
  t.n++;
  tentativas.set(ip, t);
}

/* -------------------------------------------------------------------- app */

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "20mb" }));

app.post("/api/login", (req, res) => {
  const ip = req.ip;
  if (bloqueado(ip)) return res.status(429).json({ erro: "Muitas tentativas. Espere 15 minutos e tente de novo." });
  const { usuario, senha } = req.body || {};
  const u = db.prepare("SELECT * FROM usuarios WHERE usuario = ?").get(String(usuario || "").trim().toLowerCase());
  if (!u || !bcrypt.compareSync(String(senha || ""), u.senha_hash)) {
    errou(ip);
    return res.status(401).json({ erro: "Usuário ou senha errados." });
  }
  tentativas.delete(ip);
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessoes (token, usuario_id) VALUES (?, ?)").run(token, u.id);
  db.prepare("DELETE FROM sessoes WHERE criado_em <= datetime('now', ?)").run(`-${VALIDADE_DIAS} days`);
  gravarCookie(req, res, token, VALIDADE_DIAS * 86400);
  res.json({ nome: u.nome, usuario: u.usuario, admin: !!u.admin });
});

app.post("/api/logout", (req, res) => {
  const token = lerCookie(req, COOKIE);
  if (token) db.prepare("DELETE FROM sessoes WHERE token = ?").run(token);
  gravarCookie(req, res, "", 0);
  res.json({ ok: true });
});

/* relatório compartilhado: abre sem senha, só com o código do link, e só mostra aquele relatório */
app.get("/api/publico/:id", (req, res) => {
  const r = db.prepare("SELECT tipo, json, criado_em FROM compartilhados WHERE id = ?").get(String(req.params.id || ""));
  if (!r) return res.status(404).json({ erro: "Esse relatório não existe ou foi apagado." });
  res.setHeader("Cache-Control", "no-store");
  res.json({ tipo: r.tipo, relatorio: JSON.parse(r.json), criadoEm: r.criado_em });
});

app.use("/api", exigeLogin);

app.post("/api/compartilhar", (req, res) => {
  const rel = (req.body || {}).relatorio;
  if (!rel || rel.tipo !== "toque" || !Array.isArray(rel.lotes)) return res.status(400).json({ erro: "Relatório inválido." });
  /* código difícil de adivinhar: quem não tem o link não acha o relatório */
  const id = crypto.randomBytes(9).toString("base64url");
  db.prepare("INSERT INTO compartilhados (id, tipo, json, criado_por) VALUES (?, ?, ?, ?)")
    .run(id, rel.tipo, JSON.stringify(rel), req.usuario.nome);
  res.json({ id });
});

app.get("/api/eu", (req, res) => {
  res.json({ nome: req.usuario.nome, usuario: req.usuario.usuario, admin: !!req.usuario.admin });
});

/* na Railway, o banco só sobrevive a um deploy se estiver dentro do volume */
app.get("/api/status", (req, res) => {
  const naRailway = !!(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);
  const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH || "";
  const dentroDoVolume = !!volume && path.resolve(dataDir).startsWith(path.resolve(volume));
  res.json({ risco: naRailway && !dentroDoVolume, volume: volume || null, dataDir: req.usuario.admin ? dataDir : undefined });
});

app.get("/api/dados", (req, res) => {
  const r = db.prepare("SELECT json, versao, salvo_em, salvo_por FROM dados WHERE id = 1").get();
  if (!r) return res.json({ dados: null, versao: 0 });
  res.json({ dados: JSON.parse(r.json), versao: r.versao, salvoEm: r.salvo_em, salvoPor: r.salvo_por });
});

/* grava só se ninguém salvou no meio do caminho; senão devolve o que está no sistema */
app.put("/api/dados", (req, res) => {
  const { dados, versao } = req.body || {};
  if (!dados || !Array.isArray(dados.lotes)) return res.status(400).json({ erro: "Dados inválidos." });

  const resultado = db.transaction(() => {
    const atual = db.prepare("SELECT * FROM dados WHERE id = 1").get();
    const versaoAtual = atual ? atual.versao : 0;
    if (Number(versao) !== versaoAtual) {
      return { conflito: true, dados: atual ? JSON.parse(atual.json) : null, versao: versaoAtual };
    }
    const agora = new Date().toISOString();
    if (atual) {
      db.prepare("INSERT INTO historico (json, versao, salvo_em, salvo_por) VALUES (?, ?, ?, ?)")
        .run(atual.json, atual.versao, atual.salvo_em, atual.salvo_por);
      db.prepare("DELETE FROM historico WHERE id NOT IN (SELECT id FROM historico ORDER BY id DESC LIMIT 200)").run();
    }
    db.prepare(`
      INSERT INTO dados (id, json, versao, salvo_em, salvo_por) VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET json = excluded.json, versao = excluded.versao,
        salvo_em = excluded.salvo_em, salvo_por = excluded.salvo_por
    `).run(JSON.stringify(dados), versaoAtual + 1, agora, req.usuario.nome);
    return { versao: versaoAtual + 1 };
  })();

  if (resultado.conflito) return res.status(409).json(resultado);
  res.json(resultado);
});

app.post("/api/senha", (req, res) => {
  const { atual, nova } = req.body || {};
  const u = db.prepare("SELECT * FROM usuarios WHERE id = ?").get(req.usuario.id);
  if (!bcrypt.compareSync(String(atual || ""), u.senha_hash)) return res.status(400).json({ erro: "A senha atual não confere." });
  if (String(nova || "").length < 6) return res.status(400).json({ erro: "A senha nova precisa ter pelo menos 6 caracteres." });
  db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(bcrypt.hashSync(String(nova), 10), u.id);
  res.json({ ok: true });
});

app.get("/api/usuarios", exigeAdmin, (req, res) => {
  res.json(db.prepare("SELECT id, nome, usuario, admin FROM usuarios ORDER BY nome").all());
});

app.post("/api/usuarios", exigeAdmin, (req, res) => {
  const nome = String((req.body || {}).nome || "").trim();
  const usuario = String((req.body || {}).usuario || "").trim().toLowerCase();
  const senha = String((req.body || {}).senha || "");
  if (!nome || !usuario) return res.status(400).json({ erro: "Preencha nome e usuário." });
  if (senha.length < 6) return res.status(400).json({ erro: "A senha precisa ter pelo menos 6 caracteres." });
  if (db.prepare("SELECT 1 FROM usuarios WHERE usuario = ?").get(usuario)) return res.status(400).json({ erro: "Já existe alguém com esse usuário." });
  db.prepare("INSERT INTO usuarios (nome, usuario, senha_hash, admin) VALUES (?, ?, ?, ?)")
    .run(nome, usuario, bcrypt.hashSync(senha, 10), req.body.admin ? 1 : 0);
  res.json({ ok: true });
});

app.delete("/api/usuarios/:id", exigeAdmin, (req, res) => {
  if (Number(req.params.id) === req.usuario.id) return res.status(400).json({ erro: "Você não pode apagar a si mesmo." });
  db.prepare("DELETE FROM usuarios WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

app.use("/api", (req, res) => res.status(404).json({ erro: "Não encontrado." }));

/* -------------------------------------------------------------- site React */

const dist = path.join(__dirname, "dist");
app.use(express.static(dist, { index: false, maxAge: "1h" }));
app.use((req, res) => {
  const indice = path.join(dist, "index.html");
  if (!fs.existsSync(indice)) return res.status(503).send("Rode npm run build antes de npm start.");
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(indice);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Controle de Lotes rodando em http://localhost:${PORT}`));
