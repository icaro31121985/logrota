# LogRota — aplicativo (PWA)

App instalável para Android e iPhone. A tela roda no celular; a rota é calculada
pelo Google Apps Script (API), usando a cota de mapas da conta dona do script.

## Arquivos
- `index.html` — o app
- `manifest.webmanifest`, `sw.js`, ícones `.png` — instalação e funcionamento offline

## Publicar (uma vez)
1. **API:** no projeto Apps Script "LogRota" (com o Código.gs atualizado, que tem `doPost`):
   Implantar → Nova implantação → App da Web → Executar como **Eu** → Quem pode acessar **Qualquer pessoa** → copiar a URL `/exec`.
2. Em `index.html`, troque `COLE_AQUI_A_URL_DA_API` por essa URL.
3. **Hospedar (grátis):** criar um repositório no GitHub com estes arquivos e ligar
   Settings → Pages → Branch `main` / pasta raiz. O app fica em `https://SEU_USUARIO.github.io/NOME_DO_REPOSITORIO/`.
4. Mandar esse link para os motoristas.

## Instalar no celular
- **Android (Chrome):** abrir o link → aparece "Instalar o LogRota" (ou menu ⋮ → Instalar app).
- **iPhone (Safari):** abrir o link → Compartilhar → Adicionar à Tela de Início.

## Atualizar
Troque os arquivos no GitHub. Para forçar os celulares a baixarem tudo de novo,
mude `VERSAO` em `sw.js` (ex.: `logrota-v2`).

## Segurança
A chave `CHAVE_APP` (no `index.html` e no `Código.gs`) impede uso casual da API.
Se alguém abusar, troque a chave nos dois arquivos.
