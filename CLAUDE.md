# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Internal multi-store management panel ("Ninja Metrics" / "Impetrus Vision") for a group of paint/hardware stores that sell on Mercado Livre. Originally built for 4 stores, now managing 16+. Modules: Dashboard, Perguntas, Clonar Anúncio, Produtos, Financeiro, Gestão de Ads, Contas a pagar/receber, Tarefas, Funcionários, Usuários.

## Commands

Backend (`backend/`):
```bash
npm run dev       # tsx watch src/index.ts — dev server on :4000
npm run build     # tsc -p tsconfig.json + copies schema.sql into dist/db/
npm run migrate   # tsx src/db/migrate.ts — applies schema.sql (idempotent, safe to rerun)
npm run seed      # tsx src/db/seed.ts — inserts default lojas if missing
npm run start     # node dist/index.js — prod
```

Frontend (`frontend/`):
```bash
npm run dev       # vite dev server on :5173
npm run build     # tsc -b && vite build
npm run lint      # oxlint
```

There is no test suite in this repo (no `test` script in either `package.json`) and no lint script in the backend. Always run `npx tsc --noEmit` in both `backend/` and `frontend/` after changes, and `npm run build` in `frontend/` before committing — this is the actual verification loop used in this project, not a test runner.

Local dev needs a Postgres instance reachable via `DATABASE_URL` in `backend/.env` (copy from `.env.example`). `npm run migrate` creates/updates tables; `npm run seed` inserts the `LOJAS` array from `backend/src/db/seed.ts` (`ON CONFLICT DO NOTHING`, safe to rerun anytime, including in prod on every deploy).

## Deploy

Push to `master` → GitHub Actions (`.github/workflows/deploy.yml`) SSHes into the VPS, runs `git pull` + `docker compose up -d --build`, then automatically runs `migrate` and `seed` inside the backend container. No manual VPS step needed for schema changes — migrations are idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) and just get reapplied wholesale every deploy.

The "Conectar no VPS e atualizar" step fails intermittently (SSH flake, not code-related) — when it does, click "Re-run all jobs" on the failed run; it always passes on retry.

Stack in prod: Docker Compose (Postgres + backend + frontend/Nginx), with a host-level Nginx doing HTTPS + reverse proxy. See `DEPLOY.md` for full VPS setup steps (only needed once, or if the workflow itself needs rebuilding).

## Regra do servidor: mudança em anúncio é pela tela, não por comando de script

Em vigor desde 10/12/2026, depois da queda do servidor nesse dia. Vale pra qualquer pessoa ou sessão que mexa neste projeto.

- **Não crie rota nova pra alterar anúncio, preço ou promoção por script, sem tela.** Mudança em anúncio passa pela interface do Impetrus Vision, com confirmação e histórico, como todo mundo faz. Se o que você precisa ainda não tem tela, o caminho é criar a tela (e alinhar com os sócios antes de publicar), não abrir mais um comando.
- **Por quê.** Cada comando novo é uma publicação em produção, e publicar reconstrói o painel dentro do servidor e derruba o site por instantes. Em 10/12/2026, na publicação de um desses comandos (12h00), o servidor inteiro parou de responder por pelo menos 15 minutos: site, API e SSH. A causa exata não foi confirmada (ninguém olhou dentro do servidor), mas foram mais de 15 publicações em 24 horas, a maior parte comandos de script. E esses comandos mudam preço e conteúdo de anúncio real sem deixar histórico nenhum no painel.
- **Os comandos que já existem** (`/conteudo`, `/preco-promocao`, `/preco`, `/desconto` e `/retrato`, em `routes/editarAnuncio.ts`) continuam funcionando por enquanto, mas não são o caminho indicado e não devem ganhar irmãos. O que já tem tela: título, descrição, ficha, SKU e preço cheio, inclusive em lote e tirar desconto individual (Editar anúncio), fotos (Editor de fotos), campanha própria e preço promocional (Central de Promoções).
- **Publicação.** Junte as mudanças e publique poucas vezes. Não publique enquanto outra publicação está rodando, e evite o horário de uso pesado do painel.

## Architecture

### Module pattern (backend)

Every module follows the same shape: `routes/<modulo>.ts` (Express router, thin — validates input, calls service, formats response) + `services/<modulo>Service.ts` (SQL via `pool` from `db/pool.ts`, no ORM). Routers are mounted in `index.ts` with `app.use("/api/x", requireAuth, requirePermissao("x"), xRouter)`.

Adding a new permission-gated module touches **all** of these (none of it is automatic):
1. `backend/src/services/usuariosService.ts` — add the key to `MODULOS_VALIDOS` (documentation-only; not actually enforced at insert time)
2. `backend/src/index.ts` — mount the router with `requirePermissao("chave")`
3. `frontend/src/constants/modulos.ts` — add `{ chave, label }` to `MODULOS` (this is what makes it show up as a checkbox in the Usuários admin screen — separate list from the backend one, must be kept in sync manually)
4. `frontend/src/components/Sidebar.tsx` — add to the `View` union, a `temPermissao(usuario, "chave")` check, and a nav button
5. `frontend/src/App.tsx` — import the page, add to `primeiraViewPermitida()`, add the conditional render line
6. `frontend/src/App.tsx` — **also** add the key to `VIEWS_VALIDAS`. Easy to miss, and the failure is silent: the sidebar button renders and clicks, but `viewValidaNaUrl` comes back false and the router bounces you straight back to the initial view. No error anywhere — the menu item just does nothing.

### Loja (store) scoping

Almost every route accepts `?lojaId=` as a specific numeric id, `"todas"`, or `"minhas"`. Each route file duplicates its own `resolverLojaFiltro(req, res)` helper (this is the deliberate convention here — no shared cross-file abstraction) built on `temAcessoLoja` / `lojasEfetivas` from `usuariosService.ts`:
- Admins and users with `todasLojas=true` bypass restriction everywhere (`lojasEfetivas` returns `undefined`, meaning no filter).
- `"minhas"` is special-cased to use the user's raw `usuario.lojas` array directly, **not** `lojasEfetivas` — so an admin selecting "Minhas lojas" gets their own (often empty) assigned-lojas list, not an automatic "all lojas" bypass. This is consistent across the codebase (dashboard/financeiro/ads/contas all do it the same way), not a one-off bug.
- **Exception**: the "Vigilância de preço e margem" panel (`/api/dashboard/precificacao*`) deliberately ignores loja permissions entirely — any user with Dashboard access sees pricing/margin data for all stores, by design, so the whole group can flag undercutting on each other's listings. This is the one intentional hole in an otherwise strict per-loja permission model — see `resolverLojaFiltroVigilancia` in `routes/dashboard.ts`.

### Mercado Livre API integration (`mercadoLivreApi.ts`)

The Product Ads endpoints require a path the public docs don't show correctly: `/marketplace/advertising/MLB/advertisers/{id}/product_ads/campaigns/search` (docs omit `/marketplace`, which 404s without it). Found by systematic trial — don't trust the public docs blindly if an Ads call 404s.

ML's Ads API does **not** expose spend from deleted/excluded campaigns through any known mechanism — the live API "forgets" a campaign's history once it's deleted. This is why `ads_gasto_diario` exists: a snapshot table populated every 4h (`capturarGastoAdsDoDia`, scheduled via `iniciarSnapshotAds` in `adsService.ts`) that preserves cost before a deletion can erase it. `obterGastoAdsHistorico` merges snapshot (for closed/past days — immune to deletion) with a live fetch (always for "today", since today's snapshot can be stale by design; uses `max(live, snapshot)` per loja to avoid losing same-day-deleted-campaign history).

Página de catálogo (`mercadolivre.com.br/<nome>/p/MLB123`): o código do link é o da **página**, dividida por vários vendedores, não o de um anúncio — e o ML não diz quem vende nela (`/products/{id}/items` dá 403 PolicyAgent, `/products/{id}` vem com `buy_box_winner` nulo, e o filtro `catalog_product_id` em `/users/{id}/items/search` é ignorado). Pra achar o anúncio nosso a partir desse link, o caminho é o inverso: listar os anúncios de catálogo de cada loja (`listarAnunciosDeCatalogoAtivos`) e casar pelo `catalog_product_id`. Hoje só a Discrepância faz isso (`localizarAnuncio` em `discrepanciasService.ts`), e pergunta a loja na tela quando mais de uma nossa vende na mesma página; o clonador ainda não entende link de catálogo.

**A lista de anúncios ativos de uma loja (`listarItensAtivos`) parava em 2.500, calada, até 12/12/2026.** O pedido ia sem `limit` (o Mercado Livre devolve 50 por página) e a trava era de 50 páginas. Medido nesse dia: Catedral 3.464 ativos (a lista trazia 2.519), Inga 4.482 (2.500), Perpétua 4.357 (2.507); só a Hangar (2.468) vinha inteira. Tudo que parte dessa lista enxergava só um pedaço dessas lojas: "Quem está fora" da Central de Promoções, o raio-x, a aba Preço, os agentes, Anúncios negativos, a descoberta de campanhas. Hoje vai com `limit: 100` e até 500 páginas, e o total bate com o `paging.total` do Mercado Livre. **Todo número de "ativos" anotado neste arquivo antes dessa data, nessas três lojas, é do pedaço.** Depois da correção, o que varre a loja inteira demora mais nelas.

Contagem de ativos de todas as lojas em 12/12/2026, já com a lista inteira (pelo `GET /api/editar-anuncio/precos/espaco` em produção): Palazzo Collors 27.472, Maringá Full 18.514, Cores Certas 10.028, Rosário Express 9.929, Mestre do Impermeabilizante 7.581, Pinta e Constrói 7.507, Imperium Collor 5.883, Comercial Soares Baleeiro 4.962, Fábrica de Tintas 4.498, Inga 4.482, Perpétua 4.357, Collor Mix 3.784, Catedral 3.464, CASG 3.232, Lux Collor 3.075, Modal Tintas 2.803, Hangar 2.468, Truck 1 2.254, Tinthaus 2.243, Truck 2 2.210, Lumiere 1.480. Ou seja, o teto de 2.500 cortava 16 das 21 lojas com anúncio. Por causa das maiores, os outros tetos de lista também subiram nesse dia: as buscas por `scan` de Excluir anúncios, Revisar anúncios e `idsAtivosPorTipo` (Editar anúncio) foram de 10.000 pra 60.000 por pedido, e a lista de anúncios de uma campanha ou promoção, de 10.000/15.000 pra 50.000. Ler uma loja de 27 mil anúncios inteira (SKU de todos, raio-x, "Carregar todos") leva vários minutos; isso não foi medido.

A busca do Mercado Livre por SKU (`seller_sku=` em `/users/{id}/items/search`) só acha o SKU exato, com as mesmas maiúsculas: o começo do SKU não devolve nada, e `q=` não procura no SKU (medido em 12/12/2026). No site do Mercado Livre a busca pelo começo funciona; pela API, não.

O lote `/items?ids=` volta 403 `ResourceDeprecated` com frequência, e não é só por causa de anúncios específicos (como parecia na Catedral, 13 de 233): em 09/12/2026 a recusa vinha e ia nos mesmos anúncios (6, 33 e 74 recusas em três leituras seguidas), e pedir o lote com um item só era recusado junto. Lidos um a um por `/items/{id}` os anúncios respondem normal (0 recusa em centenas de leituras). Por isso o plano B de `getItemsBasicInfo` é `/items/{id}`, cinco por vez; antes ele repetia pelo lote e quem dependia dela perdia anúncios em silêncio (o feed financeiro de "todas as lojas" ficava sem foto e sem SKU atual em 1 de cada 5 vendas). O feed ainda faz uma repescagem de quem faltou e, em último caso, usa a capa de `curva_abc_itens`.

### Clonar anúncio — o que faz as cores ficarem na mesma família

No modelo em que cada cor é um anúncio (User Product), quem junta as cores é o Mercado Livre, sozinho: mesmo `family_name`, mesma loja, mesmo domínio e **mesmo valor nos atributos `PARENT_PK`** da categoria (o campo `hierarchy` de `/categories/{id}/attributes` diz quais são; em tintas: `BRAND`, `LINE`, `PAINT_TYPE`, `MODEL`). Cor, peso e afins são `CHILD_PK` e podem variar. Foto, preço e SKU não entram na conta.

Uma cor pode ter mais de um anúncio, inclusive encerrado, e `/users/{id}/items/search?user_product_id=` devolve todos sem ordem garantida. `resolverItemIdPorUserProduct` escolhe o ativo (depois pausado; encerrado só se não houver outro). Antes pegava o primeiro: na Hangar (12/2026) a Camurça do Resiflex 18kg saiu numa família separada em 20 clones porque o copiado era um anúncio encerrado com outra "Linha" na ficha.

Duas travas em `publicarFamiliaDeItens`, as duas viram aviso na tela: `igualarFichaDaFamilia` põe o valor da maioria nos campos `PARENT_PK` de todas as cores antes de publicar; `conferirFamiliaDoClone` lê o `family_id` de cada anúncio criado e, se alguma cor ficou fora, iguala esses campos nela com um `PUT` (o Mercado Livre rejunta em segundos, medido) e confere de novo. A conferência nunca derruba o clone. O `family_id` é lido cru (`lerFamiliaEFicha`), pelo mesmo motivo da Curva ABC: 16 dígitos.

Erro interno do Mercado Livre na criação (500 `internal_error`, "Oops! Something went wrong...", `cause: []`) não é do anúncio: `criarItemComFallbacks` repete o mesmo pedido (esperas em `ESPERAS_ERRO_INTERNO_ML_MS`). Antes de repetir, `anuncioCriadoApesarDoErro` procura na loja um anúncio recém-criado com o mesmo SKU e o mesmo nome de família (busca por `seller_sku` com `orders=start_time_desc`), pra não publicar em dobro caso o anúncio tenha nascido apesar do erro. Sem SKU, ou se essa conferência falhar, **não repete** — fica o aviso, que agora diz qual cor ficou de fora. Se a busca do Mercado Livre demora a enxergar anúncio recém-criado não foi medido (precisaria criar anúncio de verdade).

### Clonar anúncio — fotos escolhidas na tela

A seção "Fotos" do clonador (`FotosDoClone.tsx`) deixa tirar, reordenar e juntar fotos antes de publicar. O que não é óbvio:

- A tela só guarda **endereços** de imagem. Foto do computador vai antes pro Mercado Livre (`POST /pictures/items/upload`, com o token da loja de destino — `enviarFoto`), sem ligar a anúncio nenhum, e volta o endereço. `fotosEnviadas` (memória, em `clonarAnuncioService.ts`) lembra o id de cada uma: na mesma loja o anúncio usa `{ id }`; em outra loja, ou depois de um deploy, usa `{ source }` como as fotos do original.
- As fotos só vão no pedido quando mudaram (`imagensPersonalizadas` pro anúncio inteiro, `imagensPorVariacao` pela posição em `PreviewAnuncio.variacoes`). Sem mexer, o clone sai como sempre saiu.
- O padrão é diferente por modelo: em **família** cada variação é um anúncio com as próprias fotos (a tela já abre "por variação"); no anúncio **com as variações dentro**, todas dividem as fotos do anúncio e nada é ligado por variação. Nesse segundo modelo, "por variação" junta as listas sem repetir, corta em 12 no total e liga cada variação às suas com um `PUT` depois de criar.

### Editor de fotos (fotos de anúncio que já está no ar)

`editorFotosService.ts` + `routes/editorFotos.ts` + `EditarAnuncioFotos.tsx`. **Desde 11/12/2026 é a aba "Fotos" do Editar anúncio**, não mais um módulo com tela própria (pedido do dono); o endereço antigo `/editor_fotos` cai no Editar anúncio. O que não é óbvio:

- **Quem entra:** quem entra no Editar anúncio (usuário com loja marcada). A rota `/api/editor-fotos` continua montada só com `requireAuth`, e cada pedido passa por `temAcessoLoja`. Antes a tela era aberta a todo usuário logado (`VIEWS_ABERTAS`, hoje vazia); quem não tem loja nenhuma já não conseguia usar.
- **Em família abre todas as cores** (`buscarFamiliaDeFotos`, `GET /familia`): o anúncio buscado primeiro e as outras cores depois, cada uma um anúncio com as próprias fotos. Medido na Hangar: 15 cores em 2s. A gravação vai **cor por cor** pelo mesmo `alterarFotos` de sempre (assinatura, conferência e uma linha de histórico por anúncio); uma cor que falha não segura as outras e aparece num aviso. Só as cores alteradas são gravadas. Família que não dá pra listar abre só a cor buscada, com aviso.
- **Três jeitos de editar várias listas** (cores de uma família, ou variações de dentro de um anúncio): uma a uma; **"fotos em comum"**, que mexe só nas fotos que aparecem em todas e devolve a foto própria de cada cor pra posição que ela tinha (`encaixar` — a regra do dono é capa, foto da cor em segundo, depois as demais); ou a mesma lista inteira em todas, que apaga a foto própria. "Fotos em comum" só é oferecido quando existe foto em comum e alguma lista tem foto só dela. Uma foto vale pra qualquer anúncio da mesma loja: o id é reaproveitado entre as cores.
- A lista enviada **substitui** a do anúncio (`PUT /items/{id}` com `pictures: [{ id }]`). Por isso a leitura devolve uma `assinatura` das fotos, que volta no pedido: se o anúncio mudou no meio, o servidor recusa em vez de gravar por cima.
- Só entra foto que o Mercado Livre já tem: as do anúncio e as enviadas do computador (`POST /pictures/items/upload`, que devolve o id). Não tem "adicionar por link" aqui, diferente do clonador — com id dá pra ligar foto a variação sem depender de endereço.
- Em anúncio com as variações dentro, o pedido leva **todas** as variações só com `id` e `picture_ids` (o Mercado Livre apaga a variação que não for enviada; preço, estoque e SKU delas não vão no pedido). As fotos do anúncio são a soma das variações, sem repetir.
- Cor de família que tem variações dentro com fotos diferentes entre si fica travada na visão de família (uma lista só achataria as fotos delas): edita buscando o código dela. Cor encerrada também fica travada.
- `anuncio_fotos_historico` guarda antes e depois. "Usar as fotos de antes" não grava nada sozinho: recarrega o anúncio com a lista antiga na tela, e a gravação passa pelo mesmo caminho e pelas mesmas travas.
- A tela reaproveita o `FotosDoClone` do clonador (classes `.cl-*`, feitas pro tema escuro) dentro do tema claro `.rp`: `EditorFotos.css` só reaponta as variáveis de cor em `.ef-fotos`.
- A gravação em família e o modo "fotos em comum" **só foram testados com a gravação simulada** (leitura de verdade na Hangar e na Catedral).

### Editar anúncio — abas Título, Descrição e Ficha técnica

A tela Editar anúncio (`EditarAnuncio.tsx`) tem seis abas: SKU (a original), três de texto, Fotos (`EditarAnuncioFotos.tsx`, ver "Editor de fotos") e Preço. As de texto moram em `EditarAnuncioTextos.tsx` e usam `editarTextosService.ts` + `routes/editarTextos.ts` (montado **dentro** de `editarAnuncioRouter`, em `/api/editar-anuncio/textos`). As rotas `/conteudo`, `/preco-promocao` e `/retrato` do mesmo módulo são outra coisa: comandos pra script, sem tela e sem histórico. O que não é óbvio:

- **Quem entra:** a tela inteira (todas as abas, a de Preço incluída) é aberta a todo usuário que tem loja marcada no cadastro, desde 12/2026; não tem chave em `MODULOS` nem caixinha em Usuários (`VIEWS_DE_QUEM_TEM_LOJA` + `temLojaLiberada`). O que barra é a loja, em cada rota. Os três comandos de script continuam só pros logins de `USUARIOS_LIBERADOS` (`soLiberados` em `routes/editarAnuncio.ts`) — nem outro admin entra, porque um deles muda preço e nenhum deixa histórico. A aba SKU mostra o custo do SKU, e `/custo` responde pra qualquer usuário logado.

- **Na família, título e campos `PARENT_PK` vão sempre em todas as cores.** O que se edita na aba Título é o `family_name` (o Mercado Livre monta o título de cada cor a partir dele); trocar em uma cor só a tiraria da família. A cor aberta na tela vai primeiro, sozinha: se o Mercado Livre recusar nela, as outras não são tocadas. Se uma cor falhar no meio, gravar de novo o mesmo valor altera só quem faltou.
- **Papel de cada campo da ficha** vem do `hierarchy` da categoria: `PARENT_PK` vai em todas as cores; `CHILD_PK` e `CHILD_DEPENDENT` (cor, acabamento, rendimento...) só no anúncio aberto, nunca copiados; o resto só no anúncio aberto, ou em todas as cores se a pessoa marcar. Descrição segue a mesma opção.
- A ficha da tela são os campos da categoria que não são `hidden` nem `read_only`, menos `SELLER_SKU` (aba própria) e `GTIN`. Inclui campo que o anúncio ainda não tem, pra dar pra preencher. Em anúncio com as variações dentro, os campos que moram nas variações ficam de fora. Não tem "esvaziar campo".
- `lerDescricao` é rígida de propósito: `getItemDescriptionComToken` devolve "" em qualquer falha, e na tela isso viraria caixa vazia pronta pra gravar por cima.
- Travas: a tela manda o que tinha na frente (`base`) e o servidor recusa se o anúncio mudou; tudo é relido depois de gravar, e "aceitou mas não mudou" vira aviso por cor, não sucesso.
- `anuncio_conteudo_historico` guarda antes e depois, uma linha por anúncio, com `lote_id` igual quando a gravação foi em várias cores. "Usar o de antes" só recarrega o texto antigo no editor; a gravação passa pelo caminho normal.
- **Nunca foi gravado de verdade pela tela antes do deploy**: todos os testes de gravação foram com o Mercado Livre simulado. Em aberto: se o Mercado Livre aceita trocar `family_name` de anúncio que já vendeu, e se campo de vários valores entra por `PUT` no formato `values: [{ name }]` (é o formato que a criação aceita).
- Pra testar localmente sem risco: interceptar o axios pra responder toda chamada que não seja GET. O interceptor precisa de `import axios from "axios"` **estático**; com `await import("axios")` o Node carrega outra cópia e a trava não pega nada (medido: 0 de 4 gravações seguradas).

### Editar anúncio — aba Preço

`editarPrecoService.ts` + `routes/editarPreco.ts` + `EditarAnuncioPreco.tsx`. Troca o preço cheio de um anúncio, ou de vários de uma vez (colar código e preço), e tira o desconto individual. Existe pra troca de preço sair dos comandos de script (`/preco`, `/desconto`, `/preco-promocao`), que continuam lá mas sem histórico. O que não é óbvio:

- **Aberta como as outras abas** (pedido do dono, 10/12/2026): todo usuário que tem loja marcada troca o preço nas lojas a que tem acesso. Nasceu restrita aos logins de `USUARIOS_LIBERADOS` e foi aberta antes de ir pro ar. O que segura é a loja em cada rota, mais a confirmação, a trava de 50% e o histórico. Os comandos de script continuam só pros logins liberados.
- **O preço do anúncio não diz se ele está em promoção.** Às vezes o Mercado Livre devolve o cheio em `original_price` e o promocional em `price`; às vezes `price` fica no cheio com a promoção rodando (medido na Hangar em 10/12/2026: anúncio com `price` 69,90, sem `original_price`, e desconto individual ativo de 47,90). Por isso a aba lê as promoções em `/seller-promotions/items/{id}`, anúncio por anúncio, e leitura que falha conta como "não dá pra mexer". Os comandos de script `/preco` e `/desconto` ainda decidem pelo `original_price > price` e deixam passar esse caso.
- Só troca o preço cheio de anúncio **sem promoção ativa** (ativo ou pausado) e **sem as cores dentro** (variações). Com desconto individual, tira o desconto primeiro; em campanha própria, tira pela Central de Promoções.
- Mudança de mais de 50% (pra cima ou pra baixo) só passa com confirmação própria: é a trava do erro de digitação. Acontece bastante de propósito, porque várias lojas deixam o preço cheio bem acima da tabela e vendem pela promoção.
- A tabela mostrada é `precoClassico` ou `precoPremium` da planilha, conforme o tipo do anúncio; a margem vem de `calcularMargens` da Central de Promoções (inclui frete).
- A tela grava em levas de 10 e manda o mesmo `loteId` em todas, pra operação aparecer inteira em `anuncio_preco_historico`. No histórico, "Voltar ao preço de antes" (um anúncio) e "Desfazer o lote" só recolocam os preços antigos na tela; a gravação passa pelo caminho normal.
- Como nas abas de texto, **nenhuma gravação real foi feita antes do deploy**: os testes foram com o Mercado Livre simulado.
- **Modo "Abrir espaço pra promoção"** (terceiro modo da aba, pedido do dono, 12/12/2026): a campanha própria só aceita preço promocional com pelo menos 5% de desconto sobre o preço cheio (`max_discounted_price` vem sempre em 95% do preço), então anúncio com o cheio igual ou abaixo da tabela não entra pelo preço da tabela, e o "Usar a tabela nos marcados" da Central não tem o que preencher. O modo acha esses anúncios e sobe o cheio de todos pra "tabela + X%" (padrão 20, de 6 a 100, arredondando pra terminar em ,90). A busca é em dois passos, só leitura: `GET /espaco` devolve os códigos dos ativos que não estão em promoção no ar, ordenados pelas vendas de 60 dias, e a tela pede os dados em levas de 50 (`POST /espaco/conferir`). Desconto individual não aparece nas listas das campanhas: por isso cada anúncio que vai pra lista ainda tem as promoções lidas uma a uma. A gravação é o `trocarPrecos` de sempre (mesmas travas, mesmo histórico, dá pra desfazer o lote) e pode ser parada entre uma leva e outra. Preço novo acima do dobro do atual fica de fora até a pessoa incluir (costuma ser SKU errado).
- Medido na Catedral em 12/12/2026, **ainda com a lista de ativos parando em 2.500** (com a lista inteira são 3.464 ativos, 1.155 em promoção e 2.309 fora): 2.519 ativos, 1.154 em promoção, 1.365 fora. Dos de fora: 492 sem espaço (os que a tela lista), 71 já com espaço, 624 sem preço de tabela, 174 com as cores dentro (a troca de preço não cobre), 3 com outro desconto. A busca levou menos de 2 minutos; a gravação simulada, uns 10 anúncios a cada 5 segundos. A campanha não tinha perdido ninguém na renovação (973 → 1.144): quem estava fora nunca tinha entrado.
- **Subir o preço cheio NÃO abre espaço na hora** (medido na Hangar em 12/12/2026, primeira gravação de verdade desse modo, 12 anúncios): depois da subida o anúncio continua `candidate`, mas o teto do preço promocional (`max_discounted_price`) fica em **99% do preço que o anúncio tinha antes**, não em 95% do preço novo. Ex.: de R$ 237,90 pra R$ 293,90, o Mercado Livre aceita até R$ 235,52. Então a tabela só cabe em quem já estava um pouco ACIMA dela (3 dos 12, que entraram na campanha pela tabela); quem estava igual ou abaixo da tabela só entra por 1% a menos do que já vendia. É a trava do Mercado Livre contra subir o preço pra dar desconto. **Por quanto tempo ele lembra do preço antigo não se sabe**: a documentação não diz (procurado em 12/12/2026) e ficaram 9 anúncios da Hangar com o preço subido, sem promoção, de propósito, pra medir (a lista está na memória do projeto, `project_teste_preco_cheio_hangar.md`). Nenhum dos 12 foi pausado por preço atípico logo depois da subida. A tela ainda diz que depois da subida é só colocar na campanha pela tabela: isso só vale pro grupo "pouco acima da tabela".
- **Não medido:** se uma subida de 15% a 20% dispara a pausa por preço atípico horas ou dias depois (o que se viu disparar foi preço cheio a três vezes a tabela). Entre subir o cheio e entrar na campanha o anúncio fica à venda no preço mais alto: a tela avisa e leva pra Central de Promoções.

### Excluir anúncios

`excluirAnunciosService.ts` + `routes/excluirAnuncios.ts` + `ExcluirAnuncios.tsx`. Exclusão no Mercado Livre é `PUT /items/{id}` com `status: "closed"` e depois `deleted: "true"` — **não tem volta**. Por isso:

- Cada um só exclui nas lojas **marcadas** no cadastro (`usuario.lojas`) — admin ou "todas as lojas" não bastam, de propósito; o login `pedroca` pode em todas. Regra na rota e em `podeExcluirNaLoja`; não é módulo da tela de Usuários.
- O anúncio inteiro e a descrição vão pra `anuncio_exclusoes.retrato` **antes** de qualquer mudança; se a cópia falhar, não exclui.
- A tela pede a palavra EXCLUIR, avisa quantos marcados estão ativos ou já venderam e envia em lotes de 5.
- **A tela não listava nada da estreia (10/12/2026) até 11/12/2026**: `lojas.ml_user_id` é `BIGINT` e chega do banco como texto, e a conferência "o anúncio é dessa loja" comparava com o `seller_id` (número) por `!==`. Nunca batia: `/detalhes` voltava vazio e toda exclusão seria recusada. Hoje é `ehDaLoja`, com `Number()` dos dois lados. O tipo `number` de `ml_user_id` em `tokenStore.ts` mente no resto do código também: comparar sempre com `Number()`. Por causa disso, **nenhuma exclusão de verdade foi feita pela tela até essa data** (o histórico estava vazio).
- **Filtros pra achar o que excluir** (pedido do dono, 11/12/2026): a lista é lida inteira no navegador ("Ler todos", 50 por pedido, 3 pedidos juntos; sozinho até 150 anúncios) e os filtros rodam ali, sem consulta nova. Medido na Hangar: 3.013 anúncios (ativos + pausados) em 19s. Filtros: envio (`shipping.mode` `not_specified` = "a combinar com o comprador"), sem venda há X meses, criado há mais de X, motivo da pausa (`sub_status` `out_of_stock` / `paused_by_seller`), SKU fora da Tabela de Preços ou sem SKU, nunca vendeu, sem estoque e SKU repetido na lista. Eles se somam, e trocar um filtro desmarca tudo (senão ficaria marcado, fora da vista, anúncio escolhido com outro filtro).
- **"Sem venda há X meses" vem do histórico da Curva ABC** (`curva_abc_vendas_dia`), por `GET /vendas`, e só vale dentro da **cobertura**: a corrente de dias seguidos em `curva_abc_dias_lidos` até hoje. Dia ainda não lido não é dia sem venda — sem cobertura o filtro fica desligado, e anúncio criado dentro do período não conta como parado. O teto é o da Curva ABC (180 dias). A coluna "Vendidos" é outra coisa: o total do Mercado Livre desde que o anúncio existe.
- Com filtro ligado dá pra marcar todos os filtrados mesmo sendo ativos (sem filtro, "marcar todos" continua barrado em lista com ativos). A confirmação avisa quantos estão ativos, quantos venderam nos últimos 30 dias (com botão pra desmarcar esses) e quantos estão pausados só por falta de estoque.

### Revisar anúncios (pausados por preço atípico e por falta de estoque)

`revisarAnunciosService.ts` + `routes/revisarAnuncios.ts` + `RevisarAnuncios.tsx`, de 11/12/2026. Acha os anúncios que o Mercado Livre parou por dois motivos que a API oficial deixa resolver, e resolve dali. Aberta a quem tem loja marcada (`VIEWS_DE_QUEM_TEM_LOJA`; a rota confere a loja de cada pedido). O que não é óbvio:

- **Preço atípico** = `status: paused` + etiqueta `moderation_penalty` + última moderação de nome `PAUSED_PREVENTION_PRICE` (`GET /moderations/last_moderation/{id}-ITM`, com o sufixo `-ITM`; sem ele dá 500). A etiqueta sozinha não basta: pausa por política de envio (`PAUSED_HAZMAT`) usa a mesma (na Catedral, 34 de 80). Reativar é `PUT /items/{id}` com `status: "active"` (documentado). O pedido leva o preço que a tela mostrou, e o servidor recusa se o preço mudou.
- **Sem estoque** = `paused` + `sub_status` `out_of_stock`. Repor é `PUT` com `available_quantity`; o Mercado Livre reativa sozinho. Em anúncio com cores dentro, só as cores zeradas recebem a quantidade e TODAS vão no pedido (só `id` e estoque). **Full** (`shipping.logistic_type` `fulfillment`) não se repõe por aqui. Quem também está `paused_by_seller` fica com estoque e continua pausado (histórico `parcial`).
- Medido na Catedral: 46 pausados por preço em 4s; 217 sem estoque em 6s. Quase todos os de preço estavam com o preço cheio bem acima da tabela (R$ 1.299,50 contra R$ 417,90): é a prática de preço cheio alto, e é a subida brusca que dispara a pausa.
- A margem da tela vem de `/api/central-promocoes/margens`, só das linhas da página aberta.
- **Nenhuma reativação nem reposição de verdade foi feita antes do deploy**: 20 conferências com o Mercado Livre simulado e a tela com gravação simulada.
- **Catálogo ("inativos para revisar") não dá pra resolver pela API.** São `under_review` + `waiting_for_patch`, moderação `OPT_OBEY` ("Verifique o produto de catálogo que sugerimos"); na busca aparecem em `status=pending`. Na Catedral eram 771 de 835. A documentação diz que reativa com optin "ou marcando que não encontrou um produto", mas não dá o comando. Testado em 11/12/2026, com autorização do dono, em MLB6597753794 e MLB5066479826: `PUT /items/{id}` com `catalog_product_id: null` → 400 `catalog_product_id.not_modificable` (com e sem vendas); `PUT` com `status: "active"` → 200 e nada muda; `PUT`/`PATCH /user-products/{id}` → 404. Dos anúncios que já voltaram dessa moderação, 45 de 56 ficaram sem `catalog_product_id` — é o efeito do "não é o mesmo produto" do site. Não mexer na ficha (marca, modelo, GTIN) pra driblar o casamento, e não clicar no site do Mercado Livre pelo navegador (decisão do dono). A tela só conta quantos são.

### Raio-x das lojas

`raioXService.ts` + `routes/raioX.ts` + `RaioX.tsx`, de 11/12/2026. Um retrato por loja e por dia com onde ela está perdendo e a lista do que atacar primeiro, cada item com botão pra tela que resolve. **Só leitura**: não muda anúncio, preço nem promoção. O que não é óbvio:

- **Por enquanto só as 4 lojas do dono (`LOJAS_RAIO_X`, ids 1 a 4) e só o login `pedroca` vê** (`DONO_DO_RAIO_X`, conferido na rota; `podeVerRaioX` no frontend). Nem outro admin entra. Não é módulo da tela de Usuários. Pra abrir pra mais lojas ou mais gente, é nessas duas constantes.
- **A tela só lê o que está guardado** em `raio_x_retratos` (um JSON por loja e dia). O retrato é montado em segundo plano, uma loja por vez (`pedirRetrato`, fila única): sozinho, uma vez por dia a partir das 3h (confere de hora em hora, e 10 min depois de o servidor subir, só pra loja que ainda não tem o de hoje), ou pelo botão "Atualizar". Medido: de 1 min 36 s a 3 min por loja, nenhuma gravação no Mercado Livre. Essa medida e os retratos de 11 e 12/12/2026 são de quando a lista de ativos parava em 2.500 (ver "Mercado Livre API integration"): Catedral, Inga e Perpétua tinham bem mais, então esses retratos contam só um pedaço delas e os próximos demoram mais.
- **O preço comparado com a tabela é o que o comprador paga agora.** Como o preço do anúncio não diz se ele está em promoção, o retrato lista quem está em cada promoção no ar, de qualquer tipo (`lerPromocoes`: campanha própria, DEAL, SMART... — `/seller-promotions/promotions/{id}/items` com o `promotion_type` de cada uma funciona pra todas), e vale o menor preço. **Desconto individual não aparece nessa lista**: anúncio com desconto individual e o preço ainda no cheio conta como "sem promoção". Diferença de até 1% conta como "no preço da tabela" (a renovação das campanhas deixa centavos).
- Abaixo da tabela dentro de campanha do Mercado Livre (12.12, relâmpago, "Impulsione suas vendas") fica num item separado, sem valor de perda: pode ser de propósito e em algumas o Mercado Livre paga parte do desconto. Vendendo a menos de 60% da tabela ganha a nota "confira o SKU": costuma ser SKU errado no anúncio, não desconto.
- **Os valores em reais são de naturezas diferentes** e servem pra ordenar, não pra somar: "a menos em 30 dias" é (tabela − preço) × unidades vendidas em 30 dias; "vendiam por mês" é a média de 90 dias dos anúncios parados; "gasto sem venda" é Ads em anúncio com zero unidade no período. Vendas vêm de `curva_abc_vendas_dia` (nenhuma consulta ao Mercado Livre); o Ads vem de `obterAdsCurvaAbc`.
- A margem da Curva ABC não desconta Ads; o cartão de vendas mostra também "margem depois do Ads" (margem − gasto do mesmo período).
- Reputação: `GET /users/{id}` traz `seller_reputation` (cor, medalha e reclamações, atrasos e cancelamentos de 60 dias); tempo de resposta em `/users/{id}/questions/response_time` (minutos). A tela mostra os números e a cor que o Mercado Livre dá, sem inventar limite.
- Reaproveita `resumoDaRevisao`, `listarPausadosPorPreco`, `listarSemEstoque` e `buscarCodigos` do Revisar anúncios.

### Experiência de compra — de onde vem a nota (medido em 11/12/2026)

Pergunta do dono: anúncio novo nasce com experiência ruim "por causa da categoria"; apagar anúncio ou variação limpa? O que foi medido, só lendo, na Catedral (amostra de 630 dos 2.519 ativos):

- A leitura `/reputation/items/{id}/purchase_experience/integrators` responde **302** pra anúncio que já está no modelo novo, apontando pra `/reputation/user_products/{UP}/purchase_experience/integrators` (a nota passa a ser do cadastro de produto, não do anúncio). `getPurchaseExperienceDoItem` segue o redirecionamento sozinho (axios), então nunca se notou. 510 dos 630 já estavam no modelo novo.
- Quando o anúncio não tem histórico próprio, o texto do Mercado Livre diz: "Como não temos informações suficientes, calculamos com base nas suas **vendas** de produtos na mesma categoria". Essas notas vêm em degraus (30 vermelha, 65 laranja, 75 verde) e só aparecem no modelo novo.
- **Anúncio novo (menos de 90 dias) sem venda: 108 de 108 com nota 100.** A nota "pela categoria" aparece em anúncio antigo e se concentra em poucas categorias: Argamassas (36 de 36 anúncios da amostra), "Acessórios para Cabelo > Véus" (11 de 11), Massas corridas, Mantas asfálticas. Nas categorias grandes de tinta é minoria (19 de 215 antigos sem venda em Proteção de Superfícies). O que separa um do outro dentro da mesma categoria não foi descoberto.
- Dos anúncios sem venda com nota ruim pela categoria, 23 de 25 estavam sozinhos no cadastro de produto e nenhum tinha "irmão" que vendeu: a nota não vem de outro anúncio do mesmo produto. Anúncio encerrado fica sem nota (cinza).
- **Se apagar anúncio ou variação limpa a nota não foi testado** (exclusão não tem volta). O que se sabe aponta que não: a conta é feita sobre vendas e reclamações, que ficam na conta. A janela de tempo dessa conta não está em nenhuma resposta da API, e a página da documentação recusou a leitura automática (403).
- O filtro `category=` de `/users/{id}/items/search` é ignorado (devolve a loja inteira).

### Financeiro vs Contas a pagar/receber

These are deliberately separate and non-overlapping:
- **Financeiro** (`financeiroService.ts`) is 100% automatic — it re-derives revenue/cost/margin from live Mercado Livre order data on every request (with a 15-min cache), never manually entered.
- **Contas a pagar/receber** (`contasService.ts`) is a manual ledger for money that does *not* flow through ML — supplier bills, rent, salaries. It intentionally does **not** auto-create entries from ML sales (that would double-count against Financeiro). Supports parcelamento (installments) and rateio (splitting one shared cost like rent across a chosen subset of lojas in equal parts) — both use the same "first row is the anchor" grouping pattern (`grupo_parcelamento_id` / `grupo_rateio_id` self-referencing the first inserted row's own id) rather than a separate group table.

O Feed de vendas Shopee (`FinanceiroShopee.tsx`) usa o tema claro `.rp` (`Repricing.css` + `FinanceiroShopee.css`, classes `fs-*`), com pizza própria (`DonutFaturamento.tsx`) e o `Top5Produtos` na `variante="claro"`. O feed do Mercado Livre (`Financeiro.tsx`) segue no tema escuro com as classes `financeiro-*` — os dois dividem só o `Top5Produtos`.

No feed do Mercado Livre cada linha tem a foto (`FotoVenda.tsx`, abre grande ao passar o mouse). Cada venda leva dois endereços: `thumbnail` é a **capa do anúncio** e `fotoVariacao` é a primeira foto da **cor vendida**, quando as cores ficam dentro do mesmo MLB (a capa pode ser de outra cor). A linha mostra `fotoVariacao ?? thumbnail`; `thumbnail` não muda de sentido porque o Top 5 e a Curva ABC (`curva_abc_itens.thumbnail`) guardam a capa por anúncio. Não custa chamada nova: sai do mesmo `getItemsBasicInfo` que o feed já fazia.

### Planilha de custos (Tabela de Preços)

Custo e preço de tabela do sistema inteiro vêm de **uma** planilha do Google Sheets, lida por CSV público em `produtosService.ts` (`listarProdutos`, cache de 1h; `?atualizar=1` em `/api/produtos` fura o cache). Financeiro (ML e Shopee), Curva ABC, Repricing, Promoções, Agente de Catálogo, Consultor de preço, Anúncios negativos, Correções, Discrepâncias, Controle de Ads, a aba Produtos e a conferência da Fábrica bebem todos dali — nenhum guarda custo próprio.

- Desde 30/11/2026 a fonte é a aba **"Tabela de Preços"** de uma planilha nova. Ela substituiu a antiga "SKU MASTER LOJAS" de uma vez, por decisão do dono: **as duas não trabalham juntas e não existe reserva**. SKU que só existia na antiga fica "sem custo" até alguém acertar a planilha ou o SKU do anúncio — é o comportamento combinado, não um bug. O id da antiga está anotado em `produtosService.ts` só pra consulta.
- Na troca, ~450 SKUs da antiga não existiam na nova (vários renomeados, ex.: `AQUASUPREMA/16L` → `AQUASUPREMA-18KG`) e ~2.200 custos mudaram, quase todos pra baixo.
- Comentários e nomes antigos no código ainda dizem "SKU MASTER" / "master": leia como "a planilha de custos".
- O casamento venda ↔ custo é pelo texto do SKU depois de `normalizarSku` (sem acento, maiúsculas, sem hífen/espaço/barra; o ponto fica, é decimal).
- Como o Financeiro recalcula na hora, trocar custo na planilha muda a margem do passado também. A Curva ABC grava margem por dia; pra recalcular o histórico inteiro, o padrão é um marco em `curva_abc_marcos` que apaga `curva_abc_dias_lidos` uma única vez (ver o fim do `schema.sql`).

### Promoções — campanha própria e renovação automática

`promocoesService.ts`. A cada 4h (`iniciarSincronizacaoPromocoes`), toda campanha própria (SELLER_CAMPAIGN) que vence em até 2 dias é recriada sozinha em todas as lojas (`recriarCampanha`). O que não é óbvio:

- **A lista de anúncios de uma campanha fica numa fila no banco** (`promocoes_itens_pendentes`), não na memória. Cada item sai da fila ao ser processado, tenha entrado ou não. Um deploy no meio não perde nada: `retomarCampanhasInterrompidas` (na subida) e o ciclo de 4h continuam de onde parou. Antes disso, um deploy no meio fazia a campanha perder o resto pra sempre.
- **A renovação não copia só quem entrou na anterior** (`itensParaRenovar`): leva também quem ficou na fila e quem falhou, até `MAX_FALHAS_SEGUIDAS` renovações seguidas. Quando só os que entraram eram copiados, as promoções encolhiam a cada renovação (Hangar: 801 anúncios em 09/2026, 112 em 12/2026). Campanha com status `deleted` no ML renova só com quem estava nela.
- Recusa passageira do Mercado Livre ("Oops! Something went wrong", "internal capacity constraint", 429/5xx) é repetida na hora e ganha uma repescagem no fim da fila.
- O piso de desconto é 5%, não 10% (campanhas criadas direto no ML rodam com 5-6%), e o percentual é gravado em `promocoes_itens.percentual` — refazer a conta a partir dos preços dava 9,9999% e o próprio painel recusava o anúncio.
- Anúncio criado depois da campanha não entra sozinho: a renovação só conhece quem já passou por ela.

### Central de Promoções (campanha própria, anúncio por anúncio)

`centralPromocoesService.ts` + `routes/centralPromocoes.ts` + `CentralPromocoes.tsx`. Abre uma campanha própria como ela está **agora** no Mercado Livre e deixa colocar anúncio, trocar o preço promocional e tirar anúncio. **Aberta a todo usuário que tem loja marcada no cadastro** (pedido do dono, 12/2026): a rota é montada só com `requireAuth` e cada pedido passa por `temAcessoLoja`; na tela entra por `VIEWS_DE_QUEM_TEM_LOJA` no `App.tsx` (`temLojaLiberada`). A tela "Promoções" continua pedindo a permissão `promocoes`. Quem abre vê custo e margem dos anúncios das lojas dele.

- **Dá pra listar os anúncios de uma campanha**, ao contrário do que o comentário antigo em `mercadoLivreApi.ts` sugere: o que não funciona é o `offset`. Com `search_after` + `status=started|pending` a lista vem completa (medido: 450 de 450 na Hangar, ~5s). O filtro `status=candidate` devolve lista vazia; pra saber se um anúncio **pode** entrar, a consulta é `item_id=` (volta `candidate` com a faixa de preço aceita). Essa leitura dá 409 "internal capacity constraints" de vez em quando: `paginaDeItensDaCampanha` repete.
- **"Quem está fora"** (primeiro modo da aba Adicionar, abre sozinho): os anúncios ativos da loja que não estão na campanha, pra colocar sem colar código. É leve porque a lista é só a diferença entre duas listas de códigos (`listarItensAtivos` menos os da campanha), sem consulta por anúncio; os dados e a situação de cada um são lidos só da página pedida, 50 por vez (`listarForaDaCampanha`). Medido na Hangar: 1.658 fora de 810 na campanha, 17s na primeira página (monta a lista) e 5s nas seguintes. A lista de códigos fica 10 min na memória por loja+campanha e sai ordenada pelas unidades vendidas em 60 dias (`curva_abc_vendas_dia`). "Fora desta campanha" não quer dizer "sem promoção": o anúncio pode estar em outra. O desconto mais comum da campanha aparece só como dica — não preenche o campo, porque em loja de preço cheio alto ele passa de 30%.
- **Busca pelo começo do SKU** (pedido do dono, 12/12/2026): no modo "SKU" da aba Adicionar, `RESIFLEX-18KG-` traz todas as cores (hífen, espaço e maiúsculas não contam; mínimo de 3 letras). Como o Mercado Livre só acha SKU exato, o painel lê o SKU de todos os ativos da loja (`indiceDeSkus`, guardado meia hora na memória, um por loja; conta o SKU do anúncio e o de cada cor de dentro) e filtra ali. A tela manda começar essa leitura quando a pessoa escolhe o modo "SKU" (`/skus/aquecer`). Medido na Catedral: primeira busca 81s, seguintes 20s; `RESIFLEX-18KG-` achou 320 anúncios, e dos 300 lidos só 21 estavam na campanha. O teto da busca por SKU é 600 (por título e código continua 100).
- **Primeira gravação grande de verdade** (12/12/2026, a pedido do dono, pela tela em produção): Catedral, "Quem está fora" inteira (2.320), "Usar o preço da tabela" nos 2.257 que podiam entrar. Ficaram prontos 685 (559 com a tabela fora da faixa aceita, quase sempre preço cheio baixo demais; 1.013 sem preço de tabela), 39 saíram por margem negativa, e dos 646 gravados **582 entraram e 64 foram recusados** com "No candidates found for item". A campanha foi de 1.147 pra 1.729, conferido direto no Mercado Livre. Os 64 recusados tinham todos desconto individual ativo: a consulta `item_id=` devolve `candidate` mesmo assim, e a recusa só vem na hora de entrar. Tempos: carregar os 2.320, uns 6 min; margem de 682, 1 min; gravar 646, 3 min.
- **Loja com duas campanhas próprias** (Inga e Perpétua, medido em 12/12/2026): o Mercado Livre aceita o mesmo anúncio em duas campanhas próprias ao mesmo tempo (325 da Inga estavam nas duas) e devolve `candidate` numa pra quem já está na outra. Por isso "Quem está fora" não lista quem já está em outra campanha própria da loja (`codigosDeFora`; a tela diz quantos são): senão "marcar todos" poria o anúncio em duas campanhas, com dois preços. As buscas por código, SKU e título não têm essa trava.
- **Em massa** (pedido do dono, 10/12/2026): "Carregar todos" traz as páginas de "quem está fora" uma atrás da outra (dá pra parar e continuar); "Usar a tabela nos marcados" só preenche o campo do preço promocional com o preço da tabela, não grava. Medido nos 100 mais vendidos de fora na Hangar: 57 ficam prontos, 20 têm o preço cheio igual ou abaixo da tabela, 13 dariam menos de 5% de desconto, 5 passam do máximo aceito e 5 não têm tabela — pra esses o caminho é subir o preço cheio antes (aba Preço). Antes da confirmação a tela calcula a margem de **todos** os que vão ser gravados (`pedirGravacao`), não só da página aberta, e oferece deixar de fora os de margem negativa (na prévia: 21 de 106). Quem o Mercado Livre recusa continua na lista, marcado, e aparece num aviso juntado por motivo; quem entra sai da lista. A lista guardada no servidor não encolhe (as páginas mudariam de lugar): quem entrou fica anotado em `entraram` e some das páginas e do total. Uma leva sem resposta é pedida de novo uma vez — é seguro porque `aplicarPrecos` relê cada anúncio antes de gravar.
- **Onde grava**: a barra de gravar fica no fim da lista. Quando ela está fora da tela aparece um botão flutuante (`.cp-flutuante`, `position: fixed`) que faz o mesmo papel; `sticky` não serve aqui porque o `.app-main` tem `overflow-x: auto` e a rolagem vertical é da janela. Nasceu porque o dono pôs o preço e não achou onde gravar (10/12/2026). "Dar esse desconto" e "Usar o preço da tabela" só preenchem o preço dos marcados, nunca gravam; pôr preço numa linha de "Adicionar" já marca a linha.
- **Coluna "Tabela"**: preço da Tabela de Preços pro tipo do anúncio (`precoClassico` ou `precoPremium`), em `LinhaDaCentral.precoTabela`. Clicar no valor só copia pro campo do preço promocional. Em anúncio com as cores dentro, só aparece se todas as cores têm o mesmo preço de tabela; se uma cor não está na planilha ou os preços diferem, fica vazio de propósito. Pra isso (e pro custo da margem) as leituras de `infoDosAnuncios` vão com `include_attributes=all`: sem ele o SKU de cada cor não vem, e esses anúncios apareciam sem SKU, "sem custo na planilha" e sem tabela (18 de 50 na Hangar).
- Entrar é `POST /seller-promotions/items/{id}`, trocar preço de quem já está é `PUT` no mesmo endereço (só em campanha `FLEXIBLE_PERCENTAGE`, que é o tipo das nossas), sair é `DELETE`. Só o preço vai no pedido.
- **Tudo é espelhado em `promocoes_itens`**, porque é dali que a renovação tira a lista: quem entra por aqui renova junto, e quem sai é apagado também da fila e de `falhas_itens`, senão a renovação o traria de volta. Campanha que o painel ainda não acompanhava passa a ser acompanhada (e renovada) na primeira gravação.
- A tela grava em levas de 20 (o servidor aceita 25 por pedido) pra não estourar o tempo do proxy; cada anúncio volta com o seu resultado.
- Os dados dos anúncios não vêm de `getItemsBasicInfo` (ela perde os anúncios do lote 403 e espera 1,5s por lote que falha: a campanha de 450 levava 62s); `infoDosAnuncios` lê os lotes em paralelo e relê sozinho quem falhou (~12s).
- A margem mostrada inclui frete (`getFreteEstimadoPreVenda`, guardado 6h) e é calculada só pras linhas da página aberta, no preço digitado.
- **Margem negativa no preço da tabela é quase sempre frete, e o frete depende do peso cadastrado no anúncio** (medido em 13/12/2026, 1.756 anúncios fora de promoção das 4 lojas, 255 negativos: todos ficariam positivos sem o frete; custo, taxa e imposto são iguais aos dos positivos). O frete estimado segue o `SELLER_PACKAGE_WEIGHT` da ficha, e ele está errado em muitos anúncios: lata de 3,6 L com 18 kg, 22 kg e até 36 kg cadastrados (frete de R$ 55 a R$ 107 num anúncio de R$ 75 a R$ 105; com o peso certo, R$ 16 a R$ 18), e balde de 18 L com 1,4 kg ou 4,8 kg (frete de R$ 25 a R$ 32; com os 23 kg de verdade, R$ 106,85, e aí a tabela não fecha). Só 11 anúncios tiveram a ficha lida; os grupos que concentram o problema são BRILHATELHA-3.6L (64 de 64 negativos), RECICLADA-5L, RECICLADA-18L, RESIFLEX-3.6KG e INGAFLEX-3.6KG. Não foi comparado com o frete cobrado em venda de verdade.

### Repricing (precificação automática)

Módulo `repricing` (`repricingService.ts` + `routes/repricing.ts` + `Repricing.tsx`/`RepricingPromocoes.tsx`), inspirado no PriceBot. **É o único lugar do sistema que muda preço de anúncio e aceita promoção sem clique do dono** — tudo desligado por padrão (robô por anúncio, promoções por loja) e com uma pausa geral (`repricing_config.robo_pausado`). Três peças:

- **Espelho** (a cada 30 min): lê todos os anúncios ativos e calcula margem e `preco_piso` — o menor preço que ainda deixa a margem mínima do dono depois de custo (planilha de produtos), taxa do ML, **frete** e imposto.
- **Robô de catálogo** (a cada 10 min, só anúncios de catálogo com `robo_ligado`): segue o `price_to_win` do ML pra ganhar o "Comprar". Toda a regra está em `decidirPreco`, função pura — o preço que sai dela fica sempre entre `preco_piso` e `preco_maximo`. Quando não dá pra ganhar dentro da margem, volta pro máximo; de madrugada tenta subir o preço de quem está ganhando (senão o preço só desceria pra sempre).
- **Promoções automáticas** (`promocoes_automaticas`): aceita as pendentes de `promocoes_oportunidades` (a varredura diária que já existia) cuja margem fica na mínima ou acima, via `aprovarOportunidade`.

Coisas que não são óbvias:

- A automatização de preços **nativa** do ML (`/pricing-automation`) não serve aqui: testado ao vivo na Inga Collors, o ML devolve `rules: []` pra todos os anúncios, inclusive os de catálogo. Por isso o robô é próprio. `mercadoLivreAutomacaoPrecos.ts` só lista quem tem a nativa ligada, porque nesses o ML recusa `PUT /items` com `price` (`item.price.not_modifiable`).
- Fora de catálogo não existe preço-alvo: o ML não informa concorrente (e `/suggestions/items/{id}/details` dá 404 mesmo pros itens que ele lista como tendo referência). Esses anúncios só têm monitoramento de margem.
- A margem daqui inclui frete estimado; `calcularMargem` do Agente de Catálogo não inclui. São números diferentes de propósito (o piso erra pro lado seguro). Anúncio com frete grátis fora do Mercado Envios (`shipping.mode` ≠ `me2`, ex.: tinta inflamável) entra com frete zero — o ML não cobra e não tem cotação.
- `LOJAS_REPRICING` limita o módulo às lojas em teste — hoje só a Inga Collors (id 3). O servidor recusa qualquer outra loja.
- Em `repricing_itens`, a sincronização só grava as colunas-espelho (`COLUNAS_ESPELHO`); margem mínima, preço máximo, `robo_ligado` e última ação são do dono/robô e nunca são sobrescritas por ela.
- A tela usa tema claro próprio, isolado em `.rp` (`Repricing.css`), diferente do resto do painel — é intencional.
- **Não rode o backend local com o robô ligado em anúncio real**: o banco local tem token válido do Mercado Livre, então um clique no toggle muda preço de verdade.

### Curva ABC

Módulo `curva_abc` (`curvaAbcService.ts` + `routes/curvaAbc.ts` + `CurvaAbc.tsx`). Classifica produtos (por SKU) ou anúncios (por MLB) em A/B/C por faturamento, margem ou unidades, e monta listas prontas pra decidir verba de campanha.

- **O gasto de Ads é a exceção: vem ao vivo**, por rota própria (`/api/curva-abc/ads`, cache de 30 min), e a tela encaixa nas vendas quando chega (`juntarAds`). Não é gravado por dia porque a soma dia a dia diverge do número oficial do ML. Medido: ~6s por loja na primeira consulta. Campanha excluída some dessa consulta. Anúncio que gastou e não vendeu vira linha própria na tela.
- **As vendas não consultam o Mercado Livre na hora.** Ficam em `curva_abc_vendas_dia` (soma por loja, dia, anúncio e SKU), gravadas em segundo plano a partir de `listarVendasFinanceiras` — mesmos números do Financeiro. Cruzar meses de todas as lojas ao vivo levaria minutos.
- A cada 3h os últimos 3 dias são regravados (10 dias uma vez por dia): venda recente cancela e o frete de envio novo demora a fechar. O resto do histórico (`DIAS_HISTORICO`, 180 dias) é preenchido do mais recente pro mais antigo; `curva_abc_dias_lidos` marca o que já foi buscado, inclusive dia sem venda. Depois de um deploy a tela pode avisar que o histórico ainda está carregando.
- A classificação A/B/C é feita no navegador (`frontend/src/utils/curvaAbc.ts`), porque muda com critério, agrupamento e cortes. O backend só devolve a soma do período e do período anterior de mesmo tamanho (pra tendência).
- Cada item mostra o **código da família** (`family_id` do ML, o que liga as cores quando cada cor é um MLB separado), guardado em `curva_abc_itens.familia_id` como TEXTO: o número tem 16 dígitos e o JavaScript arredondaria — `getFamiliasDosItens` lê a resposta crua por isso. Anúncio no formato antigo (cores dentro do mesmo MLB) não tem família.
- A coluna **"Agora"** é a situação do anúncio neste momento, não no período. Promoção ativa (`original_price > price`) e status vêm de `curva_abc_itens`, regravados em segundo plano a cada rodada (`atualizarEstadoDosAnuncios`, junto com a família) — a tela não consulta o ML pra isso; `estado_em` nulo = ainda não conferido ("Promoção: —"). "Ads ativo" vem na mesma consulta ao vivo do gasto e significa anúncio ativo **dentro de campanha ativa**: anúncio ativo em campanha pausada conta como não anunciando.
- Na tabela, o MLB fica embaixo do título e a família numa coluna própria, cada um com seu botão de copiar — o dono cola o código da família em promoções pra trazer todas as variações juntas.
- Só Mercado Livre. Shopee ficou de fora: o extrato lá é uma chamada por pedido.
- Divide o tema claro `.rp` com o Repricing (`Repricing.css`); `CurvaAbc.css` só tem o que é próprio dela.

### Caching

No single caching strategy — each service picks a TTL matching how "live" that data needs to feel:
- `dashboardService.ts` main endpoint: 60s in-memory cache (many concurrent viewers, external API latency is the bottleneck, not staleness tolerance).
- `financeiroService.ts` / `precificacaoService.ts`: 15-min cache (feed of recent activity, not truly live).
- `adsService.ts` (`listarCampanhasAds`): 15 min **por loja e período**, e leitura que falhou no Mercado Livre não é guardada como "loja sem campanha" (fica 1 min, marcada como falha). `listarCampanhasAdsComFalhas` devolve também `lojasComFalha`; o Diretor de Ads e o Analista de Ads usam essa pra dizer "a leitura falhou" em vez de "gasto zero". Antes a falha de uma loja ficava 15 min no cache do conjunto inteiro e o Diretor respondia zerado (Hangar, 09/12/2026). `buscarAdvertiserId` é a versão de `getAdvertiserId` que lança erro em vez de devolver null quando a consulta falha.
- `dashboardService.ts` top-vendidos ("diagnóstico de promoções"): very expensive (60 days × all lojas × per-item promo/ads checks, can take 20-30s), so it's cached per anchor-hour-window (8h/15h) rather than TTL, and proactively **prewarmed** in the background (`promoPrewarm.ts`, `iniciarPrewarmPromocoes`) for "todas as lojas" and every unique per-user "minhas lojas" subset — so no live user ever pays the 20-30s cost cold. Warming resets on every deploy (process restart), so a deploy briefly reintroduces the cold-start window until the prewarm job catches up.

### Known gotcha: day-boundary timezone

Several `atrasado`/`diasParaVencer`-style "is this late / how many days until due" computations (see `contasService.ts`) derive "hoje" from `new Date().toISOString().slice(0,10)`, which is a **UTC** calendar day, not `America/Sao_Paulo`. This can be off by a day depending on time of day. Known, not yet fixed — be aware of it if you touch date-boundary logic anywhere in `contasService.ts` or similar derived-field calculations.

### Frontend data-fetching

`frontend/src/hooks/useBuscaComCancelamento.ts` is the standard hook for any filter-driven fetch (loja/período/status changes). It tags each call with a sequential id and discards responses that arrive after a newer call has already started, preventing the classic "changed the filter twice quickly, UI shows data from the stale request" race condition. Use it instead of a raw `useEffect` + `fetch` for anything filterable.

Permission checks on the frontend go through `temPermissao(usuario, "chave")` from `frontend/src/constants/modulos.ts`, checking against the `permissoes` array the backend returns at login (`/api/session/me`) — mirrors (but is a separate list from) the backend's `MODULOS_VALIDOS`.
