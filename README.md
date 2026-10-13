# Controle de Lotes

Site para controlar os lotes de IATF: agenda de protocolo, retirada, inseminação e toque, modo curral,
manejo, resumo para o WhatsApp, índices de prenhez, calendário de parto, repetidoras e exportação para o Excel.

## Rodar no computador

```
npm install
npm run build
npm start
```

Abra http://localhost:3000. O primeiro acesso é `admin` com a senha `lotes123`. Troque a senha em Ajustes.

## Publicar na Railway

1. Crie um repositório vazio no GitHub e envie este projeto para ele.
2. Na Railway, crie um projeto novo a partir desse repositório. A Railway roda `npm run build` e `npm start` sozinha.
3. No quadro do projeto, clique com o botão direito num espaço vazio (ou em **+ Create**), escolha **Volume**,
   ligue ao serviço do site e use `/data` como **Mount path**.
4. Em **Variables**, crie:
   - `DATA_DIR` = `/data` (sem isso os dados somem a cada atualização)
   - `ADMIN_USUARIO` e `ADMIN_SENHA` com o usuário e a senha do primeiro acesso
5. Em **Settings > Networking**, clique em **Generate Domain** para ganhar o endereço do site.

## Trazer os lotes do aplicativo antigo

No aplicativo antigo, abra **Exportar > Backup** e copie o texto. No site novo, abra **Exportar > Backup**,
cole no campo "Trazer de outro aparelho" e clique em **Restaurar**.

## Como os dados ficam guardados

- Tudo fica num banco SQLite dentro da pasta do `DATA_DIR`.
- Cada gravação guarda a versão anterior. As últimas 200 ficam na tabela `historico`.
- Se duas pessoas mexerem ao mesmo tempo, quem gravar depois recebe um aviso e a tela recarrega.
- Sem internet no curral, as mudanças ficam no celular e sobem sozinhas quando o sinal voltar.
