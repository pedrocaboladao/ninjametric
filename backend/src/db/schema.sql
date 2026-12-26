-- Esquema base do Painel de Vendas (4 lojas Mercado Livre)

CREATE TABLE IF NOT EXISTS lojas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE,
  ml_user_id BIGINT UNIQUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tokens OAuth2 do Mercado Livre, um registro por loja
CREATE TABLE IF NOT EXISTS contas_ml (
  loja_id INTEGER PRIMARY KEY REFERENCES lojas(id) ON DELETE CASCADE,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expira_em TIMESTAMPTZ NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tokens OAuth2 da Shopee Open Platform, um registro por loja (fase 1 —
-- sandbox, ver shopeeAuth.ts). shop_id é da própria Shopee, precisa ir
-- assinado em toda chamada de API (diferente do Mercado Livre, que só usa
-- o access_token).
CREATE TABLE IF NOT EXISTS contas_shopee (
  loja_id INTEGER PRIMARY KEY REFERENCES lojas(id) ON DELETE CASCADE,
  shop_id BIGINT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expira_em TIMESTAMPTZ NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tokens do app SEPARADO de Ads da Shopee ("ADS impetrus vision", categoria
-- "Ads Service" no Open Platform Console) — precisou ser um app à parte
-- porque o app principal ("impetrus vision", Seller In House System) não
-- vem com o escopo de Ads liberado por padrão (ver comentário histórico em
-- routes/shopee.ts sobre o /ads-teste). Cada loja precisa autorizar os dois
-- apps separadamente, daí a tabela própria em vez de reaproveitar
-- contas_shopee.
CREATE TABLE IF NOT EXISTS contas_shopee_ads (
  loja_id INTEGER PRIMARY KEY REFERENCES lojas(id) ON DELETE CASCADE,
  shop_id BIGINT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expira_em TIMESTAMPTZ NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pedidos (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  ml_order_id BIGINT NOT NULL,
  data_criacao TIMESTAMPTZ NOT NULL,
  valor_total NUMERIC(12, 2) NOT NULL,
  status TEXT NOT NULL,
  comprador TEXT,
  raw JSONB,
  UNIQUE (loja_id, ml_order_id)
);

CREATE INDEX IF NOT EXISTS idx_pedidos_loja_data ON pedidos (loja_id, data_criacao);

CREATE TABLE IF NOT EXISTS itens_pedido (
  id SERIAL PRIMARY KEY,
  pedido_id INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  sku TEXT,
  titulo TEXT NOT NULL,
  quantidade INTEGER NOT NULL,
  preco_unitario NUMERIC(12, 2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_itens_pedido_pedido ON itens_pedido (pedido_id);

CREATE TABLE IF NOT EXISTS perguntas (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  ml_question_id BIGINT NOT NULL,
  ml_item_id TEXT NOT NULL,
  texto TEXT NOT NULL,
  respondida BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ NOT NULL,
  raw JSONB,
  UNIQUE (loja_id, ml_question_id)
);

CREATE TABLE IF NOT EXISTS anuncios (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  ml_item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  raw JSONB,
  UNIQUE (loja_id, ml_item_id)
);

-- Módulo Tarefas (quadro estilo Trello)
CREATE TABLE IF NOT EXISTS tarefas_colunas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  especial TEXT, -- 'concluidos' marca a coluna fixa; NULL para colunas normais
  ordem INTEGER NOT NULL DEFAULT 0,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE tarefas_colunas ADD COLUMN IF NOT EXISTS cor TEXT;

CREATE TABLE IF NOT EXISTS tarefas_cartoes (
  id SERIAL PRIMARY KEY,
  coluna_id INTEGER NOT NULL REFERENCES tarefas_colunas(id) ON DELETE CASCADE,
  titulo TEXT NOT NULL,
  concluido BOOLEAN NOT NULL DEFAULT false,
  arquivado BOOLEAN NOT NULL DEFAULT false,
  ordem INTEGER NOT NULL DEFAULT 0,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tarefas_cartoes_coluna ON tarefas_cartoes (coluna_id, ordem);

-- Compartilhar um cartão com outro usuário (ex.: dono cria, funcionário
-- executa) — 1 destinatário só, não lista (ver tarefasService.ts). O
-- cartão continua fisicamente na coluna do dono; no quadro do destinatário
-- ele aparece numa coluna sintética montada em memória, não numa linha do
-- banco.
ALTER TABLE tarefas_cartoes ADD COLUMN IF NOT EXISTS compartilhado_com_usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL;

-- Texto detalhado do cartão (abre num modal pra editar, separado do título
-- curto que já existia).
ALTER TABLE tarefas_cartoes ADD COLUMN IF NOT EXISTS descricao TEXT;

-- Módulo Funcionários (ranking gamificado de empacotadores)
CREATE TABLE IF NOT EXISTS empacotadores (
  id SERIAL PRIMARY KEY,
  numero INTEGER NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS empacotadores_pacotes (
  id SERIAL PRIMARY KEY,
  empacotador_id INTEGER NOT NULL REFERENCES empacotadores(id) ON DELETE CASCADE,
  data DATE NOT NULL,
  pacotes INTEGER NOT NULL DEFAULT 0,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (empacotador_id, data)
);

CREATE INDEX IF NOT EXISTS idx_empacotadores_pacotes_data ON empacotadores_pacotes (data);

-- Meta diária e bonificação por pacote excedente
ALTER TABLE empacotadores ADD COLUMN IF NOT EXISTS meta_diaria INTEGER;

CREATE TABLE IF NOT EXISTS empacotadores_bonus_fechamentos (
  id SERIAL PRIMARY KEY,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS empacotadores_bonus_pagamentos (
  id SERIAL PRIMARY KEY,
  empacotador_id INTEGER NOT NULL REFERENCES empacotadores(id) ON DELETE CASCADE,
  valor NUMERIC(10, 2) NOT NULL,
  origem TEXT NOT NULL, -- 'fechamento' ou 'avulso'
  fechamento_id INTEGER REFERENCES empacotadores_bonus_fechamentos(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_empacotadores_bonus_pagamentos_empacotador
  ON empacotadores_bonus_pagamentos (empacotador_id);

-- Usuários e permissões por módulo
CREATE TABLE IF NOT EXISTS usuarios (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  nome TEXT NOT NULL,
  admin BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS todas_lojas BOOLEAN NOT NULL DEFAULT false;

-- Permite liberar o Clonar Anúncio para todas as lojas independentemente da
-- lista de "lojas com acesso" (usada pelo Dashboard/Perguntas/Tarefas).
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS clonar_todas_lojas BOOLEAN NOT NULL DEFAULT false;

-- "Online" no chat (Mensagens) é derivado disso: usuário com atividade
-- recente o suficiente (ver ONLINE_THRESHOLD_MS em usuariosService.ts)
-- conta como online. Atualizado a cada request autenticado (requireAuth),
-- não só nas telas de Mensagens — assim funciona mesmo pra quem está numa
-- tela sem nenhuma relação com chat.
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS ultima_atividade TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS usuarios_permissoes (
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  modulo TEXT NOT NULL,
  PRIMARY KEY (usuario_id, modulo)
);

CREATE TABLE IF NOT EXISTS usuarios_lojas (
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  PRIMARY KEY (usuario_id, loja_id)
);

-- Torna o quadro de Tarefas exclusivo por usuário (cada login tem seu próprio
-- quadro). As colunas já existentes (do usuário admin original) são migradas
-- para a conta admin.
ALTER TABLE tarefas_colunas ADD COLUMN IF NOT EXISTS usuario_id INTEGER REFERENCES usuarios(id) ON DELETE CASCADE;
UPDATE tarefas_colunas SET usuario_id = (SELECT id FROM usuarios WHERE admin = true ORDER BY id LIMIT 1)
  WHERE usuario_id IS NULL;
ALTER TABLE tarefas_colunas ALTER COLUMN usuario_id SET NOT NULL;
DROP INDEX IF EXISTS idx_tarefas_colunas_especial;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tarefas_colunas_usuario_especial
  ON tarefas_colunas (usuario_id, especial) WHERE especial IS NOT NULL;

-- Painel de estudo: canais do YouTube acompanhados no Painel ao vivo
CREATE TABLE IF NOT EXISTS canais_youtube (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  channel_id TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Financeiro: alíquota de imposto usada no cálculo de margem, editável por
-- loja (cada empresa/CNPJ pode ter um regime tributário diferente).
ALTER TABLE lojas ADD COLUMN IF NOT EXISTS imposto_percentual NUMERIC(5, 2) NOT NULL DEFAULT 7.00;

-- Financeiro: custo fixo mensal (aluguel, salários etc.) — por loja, cada
-- uma é um negócio próprio. O ponto de equilíbrio de "todas"/"minhas lojas"
-- soma o custo fixo das lojas incluídas no filtro.
ALTER TABLE lojas ADD COLUMN IF NOT EXISTS custo_fixo_mensal NUMERIC(12, 2) NOT NULL DEFAULT 0;
DROP TABLE IF EXISTS financeiro_config;

-- Ads: snapshot do gasto diário por campanha, capturado periodicamente (a
-- cada 4h) enquanto a campanha ainda existe. O Mercado Livre "esquece" o
-- gasto de campanhas excluídas na API de campanhas — guardando aqui antes
-- disso acontecer, o histórico sobrevive mesmo depois da campanha sumir.
CREATE TABLE IF NOT EXISTS ads_gasto_diario (
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  campanha_id BIGINT NOT NULL,
  data DATE NOT NULL,
  nome TEXT NOT NULL,
  custo NUMERIC(12, 2) NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loja_id, campanha_id, data)
);
CREATE INDEX IF NOT EXISTS idx_ads_gasto_diario_loja_data ON ads_gasto_diario (loja_id, data);
-- ACOS Meta capturado junto no mesmo snapshot — a API do Mercado Livre só
-- devolve a meta ATUAL configurada, sem histórico; guardando aqui a cada
-- captura dá pra comparar "meta de então" com "meta de agora" num período
-- passado (ver acosMetaAnterior em listarCampanhasAds).
ALTER TABLE ads_gasto_diario ADD COLUMN IF NOT EXISTS acos_meta NUMERIC(6, 2);

-- Total gasto em Ads por loja e por dia, pela soma dos anúncios (inclui o que
-- gastaram os anúncios que já saíram de campanha, que a lista de campanhas
-- deixa de fora). É a fonte do gasto de Ads do Financeiro e do DRE de
-- 17/12/2026 em diante (INICIO_GASTO_PELOS_ANUNCIOS em adsService.ts). Fica
-- guardado porque o Mercado Livre só devolve métrica dos últimos 90 dias.
CREATE TABLE IF NOT EXISTS ads_gasto_loja_dia (
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  data DATE NOT NULL,
  custo NUMERIC(12, 2) NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loja_id, data)
);

-- Contas a pagar e receber: lançamentos manuais de despesas/receitas que não
-- vêm de pedidos do Mercado Livre (essas já são rastreadas automaticamente
-- no Financeiro) — fornecedores, aluguel, salários, impostos etc. Por loja,
-- igual ao resto do sistema. "Atrasado" não é armazenado: é derivado em
-- tempo de leitura (status = 'pendente' E vencimento < hoje) — não precisa
-- de cron pra manter em dia.
CREATE TABLE IF NOT EXISTS contas_lancamentos (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('pagar', 'receber')),
  descricao TEXT NOT NULL,
  categoria TEXT,
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  vencimento DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'pago', 'cancelado')),
  data_pagamento DATE,
  observacao TEXT,
  criado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contas_lancamentos_loja_status ON contas_lancamentos (loja_id, status);
CREATE INDEX IF NOT EXISTS idx_contas_lancamentos_vencimento ON contas_lancamentos (vencimento);

-- Contas a pagar e receber (fase 1.5): cadastro central de fornecedores e
-- clientes (uma tabela só, discriminada por `tipo` — a estrutura é idêntica
-- pros dois, então duas tabelas gêmeas seriam duplicação). Global, não por
-- loja: um fornecedor normalmente atende mais de uma loja.
CREATE TABLE IF NOT EXISTS contas_contatos (
  id SERIAL PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('fornecedor', 'cliente')),
  nome TEXT NOT NULL,
  documento TEXT,
  dados_bancarios TEXT,
  contato TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contas_contatos_tipo ON contas_contatos (tipo);

-- Liga um lançamento a um fornecedor/cliente cadastrado (opcional — lançamento
-- avulso sem cadastro continua funcionando, só com a descrição). Parcelamento:
-- sem tabela de grupo separada — a primeira parcela criada é a "âncora"
-- (grupo_parcelamento_id de todas, incluindo ela mesma, aponta pro id dela).
ALTER TABLE contas_lancamentos ADD COLUMN IF NOT EXISTS contato_id INTEGER REFERENCES contas_contatos(id) ON DELETE SET NULL;
ALTER TABLE contas_lancamentos ADD COLUMN IF NOT EXISTS grupo_parcelamento_id INTEGER REFERENCES contas_lancamentos(id) ON DELETE SET NULL;
ALTER TABLE contas_lancamentos ADD COLUMN IF NOT EXISTS parcela_numero INTEGER;
ALTER TABLE contas_lancamentos ADD COLUMN IF NOT EXISTS parcela_total INTEGER;
CREATE INDEX IF NOT EXISTS idx_contas_lancamentos_grupo_parcelamento ON contas_lancamentos (grupo_parcelamento_id);

-- Rateio de custo compartilhado entre lojas escolhidas, em partes iguais.
-- Mesma ideia do grupo_parcelamento_id: a primeira linha criada é a âncora
-- do grupo (grupo_rateio_id aponta pro id dela, inclusive nela mesma). Sem
-- coluna de "posição" — rateio não tem ordem, só as N lojas participantes.
ALTER TABLE contas_lancamentos ADD COLUMN IF NOT EXISTS grupo_rateio_id INTEGER REFERENCES contas_lancamentos(id) ON DELETE SET NULL;
ALTER TABLE contas_lancamentos ADD COLUMN IF NOT EXISTS rateio_total INTEGER;
CREATE INDEX IF NOT EXISTS idx_contas_lancamentos_grupo_rateio ON contas_lancamentos (grupo_rateio_id);

-- Custo de Fabricação: custo de produção das próprias fórmulas (a fábrica do
-- grupo, não revenda) — matéria-prima cadastrada uma vez (nome + custo/kg),
-- reaproveitada em várias fórmulas. Sem loja_id: a fábrica é única, atende
-- todas as lojas.
CREATE TABLE IF NOT EXISTS materias_primas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE,
  custo_por_kg NUMERIC(12, 4) NOT NULL DEFAULT 0,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Histórico de compras de cada matéria-prima — valor pago + frete já
-- embutido, dividido pela quantidade, dá o custo/kg real daquela compra.
-- Ao registrar uma compra, materias_primas.custo_por_kg é atualizado pra
-- esse valor (vira o custo "atual" usado no cálculo das fórmulas), mas a
-- edição manual do custo/kg continua existindo em paralelo pra ajustes
-- rápidos sem precisar lançar uma compra formal.
CREATE TABLE IF NOT EXISTS materia_prima_compras (
  id SERIAL PRIMARY KEY,
  materia_prima_id INTEGER NOT NULL REFERENCES materias_primas(id) ON DELETE CASCADE,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  quantidade_kg NUMERIC(12, 3) NOT NULL,
  valor_pago NUMERIC(12, 2) NOT NULL,
  valor_frete NUMERIC(12, 2) NOT NULL DEFAULT 0,
  custo_por_kg NUMERIC(12, 4) NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_materia_prima_compras_materia ON materia_prima_compras (materia_prima_id, data DESC);

-- Fórmula = receita em % (ver formula_itens) aplicada sobre peso_lote_kg —
-- desde a expansão pro "Custo de Fabricação", peso_lote_kg é o LOTE INTEIRO
-- fabricado (ex.: 1400kg), não mais o peso de uma unidade vendida. Uma
-- fórmula pode ser uma "Base" (matéria-prima pura, ex.: Base A) ou um
-- produto final que usa uma Base como ingrediente (ver sub_formula_id em
-- formula_itens) — não existe coluna de "tipo", isso é implícito por quem
-- referencia quem. sku/custo_embalagem antigos ficam sem uso (substituídos
-- por formula_embalagens, que suporta vários tamanhos de envase por
-- fórmula) — não removidos do banco pra evitar migração destrutiva.
CREATE TABLE IF NOT EXISTS formulas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  sku TEXT,
  peso_lote_kg NUMERIC(12, 3) NOT NULL DEFAULT 1,
  custo_embalagem NUMERIC(12, 2) NOT NULL DEFAULT 0,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Item da fórmula: OU matéria-prima crua OU outra fórmula (sub-receita,
-- ex.: uma cor usando uma Base) — nunca os dois. O custo de uma fórmula que
-- referencia outra é calculado recursivamente em fabricacaoService.ts, com
-- proteção contra ciclo (A usar B que usa A) feita na validação de escrita,
-- não aqui no banco. CREATE primeiro (banco novo já nasce com o formato
-- certo), ALTER depois (banco existente, criado antes da sub_formula_id
-- existir, é atualizado por cima — os ALTER viram no-op num banco novo).
CREATE TABLE IF NOT EXISTS formula_itens (
  id SERIAL PRIMARY KEY,
  formula_id INTEGER NOT NULL REFERENCES formulas(id) ON DELETE CASCADE,
  materia_prima_id INTEGER REFERENCES materias_primas(id) ON DELETE RESTRICT,
  sub_formula_id INTEGER REFERENCES formulas(id) ON DELETE RESTRICT,
  percentual NUMERIC(6, 3) NOT NULL,
  CONSTRAINT formula_itens_um_tipo CHECK (
    (materia_prima_id IS NOT NULL AND sub_formula_id IS NULL) OR
    (materia_prima_id IS NULL AND sub_formula_id IS NOT NULL)
  )
);
ALTER TABLE formula_itens ALTER COLUMN materia_prima_id DROP NOT NULL;
ALTER TABLE formula_itens ADD COLUMN IF NOT EXISTS sub_formula_id INTEGER REFERENCES formulas(id) ON DELETE RESTRICT;
-- Postgres não tem "ADD CONSTRAINT IF NOT EXISTS" — checa em pg_constraint antes.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'formula_itens_um_tipo') THEN
    ALTER TABLE formula_itens ADD CONSTRAINT formula_itens_um_tipo CHECK (
      (materia_prima_id IS NOT NULL AND sub_formula_id IS NULL) OR
      (materia_prima_id IS NULL AND sub_formula_id IS NOT NULL)
    );
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_formula_itens_formula ON formula_itens (formula_id);
CREATE INDEX IF NOT EXISTS idx_formula_itens_sub_formula ON formula_itens (sub_formula_id);

-- Tamanhos de envase de uma fórmula (Bombona 45kg, Balde 18kg...) — cada um
-- com seu próprio custo de embalagem e, opcionalmente, seu próprio SKU (cada
-- tamanho costuma ser um anúncio separado no Mercado Livre).
CREATE TABLE IF NOT EXISTS formula_embalagens (
  id SERIAL PRIMARY KEY,
  formula_id INTEGER NOT NULL REFERENCES formulas(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  peso_kg NUMERIC(12, 3) NOT NULL,
  custo_embalagem NUMERIC(12, 2) NOT NULL DEFAULT 0,
  sku TEXT,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_formula_embalagens_formula ON formula_embalagens (formula_id);

-- Histórico de lotes de produção real — cada vez que a fórmula é fabricada
-- de verdade, registra o peso real de saída pra comparar com o teórico da
-- fórmula (déficit/superávit calculado na leitura, não guardado aqui).
-- peso_real_kg é derivado da soma dos envases reais (ver formula_lote_envases)
-- — não é mais digitado direto, fica guardado aqui só pra não precisar somar
-- toda vez que listar.
CREATE TABLE IF NOT EXISTS formula_lotes (
  id SERIAL PRIMARY KEY,
  formula_id INTEGER NOT NULL REFERENCES formulas(id) ON DELETE CASCADE,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  peso_previsto_kg NUMERIC(12, 3) NOT NULL,
  peso_real_kg NUMERIC(12, 3) NOT NULL,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE formula_lotes ADD COLUMN IF NOT EXISTS hora_inicio TIME;
ALTER TABLE formula_lotes ADD COLUMN IF NOT EXISTS hora_termino TIME;
CREATE INDEX IF NOT EXISTS idx_formula_lotes_formula ON formula_lotes (formula_id, data DESC);

-- Quantas unidades de cada tamanho de envase saíram de um lote específico
-- — um lote pode ser fracionado em mais de um tamanho (ex.: parte em
-- balde de 18kg, parte em galão de 4kg), e as sobras/faltas de cada
-- tamanho é o que soma pro peso_real_kg do lote. Guarda nome/peso/custo
-- de embalagem como SNAPSHOT (não FK pra formula_embalagens) porque
-- editar a fórmula recria as linhas de formula_embalagens do zero (ver
-- salvarEmbalagens em fabricacaoService.ts) — um FK quebraria o histórico
-- de lotes antigos toda vez que a fórmula fosse editada.
CREATE TABLE IF NOT EXISTS formula_lote_envases (
  id SERIAL PRIMARY KEY,
  lote_id INTEGER NOT NULL REFERENCES formula_lotes(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  peso_kg NUMERIC(12, 3) NOT NULL,
  custo_embalagem NUMERIC(12, 2) NOT NULL DEFAULT 0,
  quantidade INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formula_lote_envases_lote ON formula_lote_envases (lote_id);

-- Promoções: campanha do vendedor (SELLER_CAMPAIGN) no Mercado Livre tem
-- prazo máximo de 14 dias — não existe renovação automática nativa da
-- plataforma, e a API não tem endpoint pra "listar minhas campanhas" (só
-- consulta por id já conhecido). O painel precisa ser a própria fonte de
-- verdade de quais campanhas existem e quando vencem, senão não tem como
-- avisar/recriar. Só rastreia campanhas criadas a partir de daqui, pelo
-- próprio painel (v1 não importa histórico já existente no Mercado Livre).
CREATE TABLE IF NOT EXISTS promocoes_campanhas (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  promotion_id TEXT NOT NULL,
  nome TEXT NOT NULL,
  percentual_desconto NUMERIC(5, 2) NOT NULL,
  data_inicio DATE NOT NULL,
  data_fim DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  campanha_anterior_id INTEGER REFERENCES promocoes_campanhas(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_promocoes_campanhas_loja ON promocoes_campanhas (loja_id);

-- deal_price é o preço final calculado (percentual sobre o preço do
-- produto NO MOMENTO da criação/renovação) — guardado aqui porque o
-- preço do produto pode mudar depois, e a renovação precisa recalcular
-- em cima do preço atual, não repetir esse valor congelado.
CREATE TABLE IF NOT EXISTS promocoes_itens (
  id SERIAL PRIMARY KEY,
  campanha_id INTEGER NOT NULL REFERENCES promocoes_campanhas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  preco_original NUMERIC(12, 2) NOT NULL,
  deal_price NUMERIC(12, 2) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_promocoes_itens_campanha ON promocoes_itens (campanha_id);

-- Oportunidades de promoções do Mercado Livre ("Promoções da Conta").
-- Cobria só tipo SMART no início (único que revela meli_percentual/
-- seller_percentual, quanto o ML banca vs. quanto sai do bolso do
-- vendedor) — decisão do próprio dono, que na época não queria automatizar
-- os demais tipos sem essa transparência. Ampliado depois pra cobrir
-- qualquer tipo (exceto SELLER_CAMPAIGN, que tem fluxo próprio em
-- "Campanhas") porque a tela deixou de ser automática: o usuário sempre
-- escolhe o preço e decide entrar/sair manualmente (ver
-- promocoesOportunidadesService). meli_percentual/seller_percentual
-- continuam null pra tipos que não revelam isso — só não são mais motivo
-- pra excluir a linha.
CREATE TABLE IF NOT EXISTS promocoes_oportunidades (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  item_id TEXT NOT NULL,
  titulo TEXT,
  sku TEXT,
  promotion_id TEXT,
  tipo TEXT NOT NULL,
  nome TEXT,
  preco_original NUMERIC(12, 2) NOT NULL,
  preco_escolhido NUMERIC(12, 2) NOT NULL,
  custo_unitario NUMERIC(12, 2),
  taxa_ml NUMERIC(12, 2),
  margem NUMERIC(12, 2),
  elegivel BOOLEAN NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  erro TEXT,
  descoberto_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  decidido_em TIMESTAMPTZ,
  CONSTRAINT promocoes_oportunidades_unica UNIQUE (loja_id, item_id, tipo, promotion_id)
);
CREATE INDEX IF NOT EXISTS idx_promocoes_oportunidades_loja ON promocoes_oportunidades (loja_id, status);
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS meli_percentual NUMERIC(5, 2);
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS seller_percentual NUMERIC(5, 2);
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS permalink TEXT;
-- ref_id da resposta do Mercado Livre (só tipo SMART) — descoberto que a
-- API exige esse campo (como "offer_id") pra confirmar participação; sem
-- ele, aprovar dá 400 "Offer id is required".
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS offer_id TEXT;
-- Estimativa de frete grátis pré-venda (ver getFreteEstimadoPreVenda) —
-- descoberto comparando com o "Você recebe" real da tela do ML que a
-- margem sem contar isso ficava sistematicamente maior que o real.
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS frete_estimado NUMERIC(12, 2);
-- Tabela criada sem dado real em produção ainda (nenhuma varredura rodada
-- lá) quando a chave era só loja_id+item_id+tipo — trocada pra incluir
-- promotion_id porque um mesmo item pode ter VÁRIAS propostas SMART
-- simultâneas (nomes/preços diferentes), não 1 só por tipo. Par
-- DROP+ADD é seguro de rodar de novo (drop vira no-op depois da 1ª vez).
ALTER TABLE promocoes_oportunidades DROP CONSTRAINT IF EXISTS promocoes_oportunidades_loja_id_item_id_tipo_key;
ALTER TABLE promocoes_oportunidades DROP CONSTRAINT IF EXISTS promocoes_oportunidades_unica;
ALTER TABLE promocoes_oportunidades ADD CONSTRAINT promocoes_oportunidades_unica UNIQUE (loja_id, item_id, tipo, promotion_id);

-- "Promoções da Conta": varredura deixou de filtrar só tipo SMART com
-- meli/seller percentual (única automação que o dono tinha autorizado
-- antes) — agora cobre qualquer tipo (exceto SELLER_CAMPAIGN, que já tem
-- fluxo próprio em "Campanhas") e também itens JÁ participantes (status
-- 'participando'), não só candidatos. category_id/listing_type_id guardados
-- na varredura pra recalcular margem (getTaxaMlParaPreco) sem rebuscar o
-- anúncio inteiro a cada preço digitado pelo usuário.
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS category_id TEXT;
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS listing_type_id TEXT;
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS min_discounted_price NUMERIC(12, 2);
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS max_discounted_price NUMERIC(12, 2);
ALTER TABLE promocoes_oportunidades ADD COLUMN IF NOT EXISTS suggested_discounted_price NUMERIC(12, 2);

-- Agente Analista de Ads: feed persistente das mesmas regras de "Insights"
-- que já existem na tela de Gestão de Ads (Ads.tsx), só que salvas aqui pra
-- parecer observação contínua (não recalculada do zero a cada carregamento
-- de tela) e pra dar pra marcar "resolvido". Chave (loja+campanha) garante
-- no máximo 1 observação PENDENTE por campanha por vez.
-- NÃO recebe mais registros novos — o Analista de Ads passou a reportar só
-- em texto corrido (ver agente_ads_pensamentos). Tabela mantida só pelo
-- histórico já gravado (idempotente, não custa nada deixar).
CREATE TABLE IF NOT EXISTS agente_ads_observacoes (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  campanha_id TEXT NOT NULL,
  campanha_nome TEXT NOT NULL,
  chave TEXT NOT NULL,
  tipo TEXT NOT NULL,
  contexto TEXT NOT NULL,
  acao TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  resolvido_por TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolvido_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agente_ads_obs_status ON agente_ads_observacoes (status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agente_ads_obs_chave_pendente ON agente_ads_observacoes (chave) WHERE status = 'pendente';
-- 'janela' distingue de qual verificação a observação veio ('7dias' ou
-- 'hoje') — mesma tabela/feed, mas cada janela fecha só as próprias
-- pendências (ver executarVerificacao em agenteAdsService.ts).
ALTER TABLE agente_ads_observacoes ADD COLUMN IF NOT EXISTS janela TEXT NOT NULL DEFAULT '7dias';

-- Raciocínio real da IA (Claude, "adaptive thinking") em cada verificação —
-- separado das observações porque é um registro por RODADA (o "diário" do
-- agente), não por campanha.
CREATE TABLE IF NOT EXISTS agente_ads_pensamentos (
  id SERIAL PRIMARY KEY,
  pensamento TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- loja_id fica NULL nos registros antigos (de antes dessa coluna existir) —
-- eles só não aparecem quando o filtro por loja está ativo, continuam
-- normais em "todas as lojas".
ALTER TABLE agente_ads_pensamentos ADD COLUMN IF NOT EXISTS loja_id INTEGER REFERENCES lojas(id);
-- Mesma distinção 'janela' que existia nas observações ('7dias' ou 'hoje') —
-- registros antigos (de antes dessa coluna) caem no default '7dias'.
ALTER TABLE agente_ads_pensamentos ADD COLUMN IF NOT EXISTS janela TEXT NOT NULL DEFAULT '7dias';

-- Growth Hacker: agente separado do Analista de Ads acima — 1x/dia, olha as
-- 4 lojas pessoais como um negócio só (não por loja) e escreve um briefing
-- de negócio (não um registro por campanha). Sem loja_id/janela de propósito.
CREATE TABLE IF NOT EXISTS agente_growth_hacker_pensamentos (
  id SERIAL PRIMARY KEY,
  pensamento TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Perfis de marca salvos pro Agente de Imagens (Kit de fotos) — não é
-- aprendizado de IA, é só lembrar configurações que se repetem entre
-- produtos da mesma marca (cores, foto de referência de estilo, benefícios
-- e locais de aplicação comuns), pra não digitar tudo de novo a cada anúncio.
CREATE TABLE IF NOT EXISTS agente_imagens_perfis (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  cores TEXT NOT NULL DEFAULT '',
  imagem_referencia_base64 TEXT,
  beneficios_padrao TEXT NOT NULL DEFAULT '',
  onde_aplicar_padrao TEXT NOT NULL DEFAULT '',
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Registro de toda vez que o dono edita um campo que a IA sugeriu (a partir
-- de "buscar anúncio") antes de gerar o kit — mesma ideia de "memória" do
-- Analista de Ads: não é a IA aprendendo de verdade, é o sistema guardando
-- o padrão de correção e devolvendo como contexto extra na próxima sugestão.
CREATE TABLE IF NOT EXISTS agente_imagens_correcoes (
  id SERIAL PRIMARY KEY,
  campo TEXT NOT NULL,
  valor_sugerido TEXT NOT NULL,
  valor_final TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Galeria de referências visuais por perfil de marca — memória de estilo de
-- verdade: em vez de só UMA foto de referência fixa, o dono "favorita"
-- resultados que gostou e a IA passa a usar até 3 delas como exemplo real
-- de cor/composição/tipografia nas próximas gerações do mesmo perfil.
CREATE TABLE IF NOT EXISTS agente_imagens_perfil_referencias (
  id SERIAL PRIMARY KEY,
  perfil_id INTEGER NOT NULL REFERENCES agente_imagens_perfis(id) ON DELETE CASCADE,
  imagem_base64 TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Foto (snapshot) do estoque de todo anúncio ativo de cada loja, capturada
-- periodicamente em segundo plano (ver iniciarSnapshotEstoque) — escanear
-- ao vivo toda loja/todo item a cada carregamento do Dashboard seria lento
-- demais (até 1000 itens por loja, em lotes de 20 chamadas à API do ML).
-- Guarda o estoque de TODO item ativo (não só os com estoque baixo), pra
-- poder mudar o limite de alerta depois sem precisar re-escanear.
CREATE TABLE IF NOT EXISTS estoque_snapshot (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  estoque INTEGER NOT NULL,
  thumbnail TEXT,
  permalink TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loja_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_estoque_snapshot_estoque ON estoque_snapshot (estoque);

-- Foto (snapshot) das vendas cuja margem real deu negativa (últimos 7 dias),
-- capturada periodicamente em segundo plano (ver iniciarSnapshotVendasNegativas)
-- — mesma ideia do estoque_snapshot: reaproveita o cálculo já pronto do
-- Financeiro (custo/taxa/frete reais, não estimados) só que roda 1x a cada
-- 4h em vez de recalcular ao vivo toda vez que alguém abre o Dashboard.
CREATE TABLE IF NOT EXISTS vendas_negativas_snapshot (
  id SERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL,
  item_id TEXT NOT NULL,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  data_criacao TIMESTAMPTZ NOT NULL,
  titulo TEXT NOT NULL,
  sku TEXT,
  quantidade INTEGER NOT NULL,
  receita_total NUMERIC(12, 2) NOT NULL,
  custo_total NUMERIC(12, 2),
  taxa_ml_total NUMERIC(12, 2) NOT NULL,
  frete_vendedor_total NUMERIC(12, 2),
  imposto_total NUMERIC(12, 2) NOT NULL,
  margem_contribuicao NUMERIC(12, 2) NOT NULL,
  margem_percentual NUMERIC(6, 2),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_vendas_negativas_snapshot_loja ON vendas_negativas_snapshot (loja_id);

-- Agente de Oportunidades: SKUs que vendem bem no GRUPO INTEIRO (16 lojas)
-- mas têm pouca ou nenhuma representação nas 4 lojas pessoais do dono —
-- sinal de produto que ele poderia adicionar/dar mais destaque. Sem IA de
-- propósito (o número já conta a história sozinho, e o dono já pediu pra
-- evitar chamada de IA de alto volume) — recalculado do zero 1x por dia,
-- a tabela sempre reflete só a leitura mais recente.
CREATE TABLE IF NOT EXISTS agente_oportunidades (
  id SERIAL PRIMARY KEY,
  sku TEXT NOT NULL,
  titulo TEXT NOT NULL,
  quantidade_grupo INTEGER NOT NULL,
  quantidade_minhas_lojas INTEGER NOT NULL,
  contexto TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Chave pra diferenciar "oportunidade que já estava na lista" (upsert,
-- mantém o criado_em original) de "oportunidade nova" (insert, criado_em
-- novo) — sem isso toda rodada reescreveria a lista inteira com o mesmo
-- horário, e o feed nunca pareceria dinâmico.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agente_oportunidades_sku ON agente_oportunidades (sku);

-- Agente de Catálogo: anúncios de catálogo (concorrência "Comprar") das 4
-- lojas pessoais que NÃO estão ganhando agora — guarda só os que valem
-- atenção (status != 'winning'), com o preço pra ganhar (price_to_win, API
-- do ML) e a margem real (custo cadastrado + taxa ML real pro preço
-- hipotético + imposto da loja) no preço atual vs no price_to_win. Fonte de
-- dados pro resumo em texto corrido montado por código (sem IA, ver
-- agente_catalogo_pensamentos) — não é mostrado direto pro usuário.
CREATE TABLE IF NOT EXISTS agente_catalogo_snapshot (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  thumbnail TEXT,
  permalink TEXT,
  status TEXT NOT NULL,
  preco_atual NUMERIC(12, 2) NOT NULL,
  price_to_win NUMERIC(12, 2),
  sku TEXT,
  custo_unitario NUMERIC(12, 2),
  margem_atual NUMERIC(12, 2),
  margem_no_price_to_win NUMERIC(12, 2),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loja_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_agente_catalogo_loja ON agente_catalogo_snapshot (loja_id);

-- Agente de Conversão: análise em texto corrido (mesmo padrão do Analista
-- de Ads) comparando taxa de conversão (visitas x vendas) de cada anúncio
-- com a média da própria loja — separa quem tem muita visita e converte mal
-- (photo/preço/copy) de quem converte bem mas tem pouca visita (vale
-- empurrar tráfego). 1 registro por rodada por loja, não por anúncio.
CREATE TABLE IF NOT EXISTS agente_conversao_pensamentos (
  id SERIAL PRIMARY KEY,
  pensamento TEXT NOT NULL,
  loja_id INTEGER REFERENCES lojas(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agente_conversao_pensamentos_loja ON agente_conversao_pensamentos (loja_id);

-- Agente de Criação de Ads: olha anúncios ATIVOS sem nenhuma campanha,
-- com venda orgânica e tráfego real, e recomenda em texto corrido quais têm
-- mais chance de performar bem se virarem campanha nova (ver
-- agenteCriacaoAdsService.ts). 1x/semana (o sinal de 30 dias não muda
-- rápido o bastante pra rodar diário como o resto dos agentes).
CREATE TABLE IF NOT EXISTS agente_criacao_ads_pensamentos (
  id SERIAL PRIMARY KEY,
  pensamento TEXT NOT NULL,
  loja_id INTEGER REFERENCES lojas(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agente_criacao_ads_pensamentos_loja ON agente_criacao_ads_pensamentos (loja_id);

-- Histórico real de perguntas respondidas — cada resposta de verdade
-- enviada (via IA aceita/editada ou digitada na mão) vira 1 linha aqui.
-- Serve de "memória" pro perguntasIAService.ts: exemplos reais (não
-- inventados) de como a loja já respondeu, usados como referência nas
-- próximas sugestões. Não é fine-tuning nem aprendizado automático do
-- modelo — é só contexto real injetado no prompt a cada sugestão nova.
CREATE TABLE IF NOT EXISTS perguntas_ia_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  produto_titulo TEXT,
  pergunta_texto TEXT NOT NULL,
  resposta_sugerida TEXT,
  resposta_enviada TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_perguntas_ia_historico_loja ON perguntas_ia_historico (loja_id, criado_em DESC);

-- Registro de toda mensagem de chat da Shopee respondida automaticamente
-- pela IA (ver shopeeChatAutoService.ts) — diferente de perguntas_ia_historico
-- (Mercado Livre), aqui a IA envia sozinha, sem revisão humana antes (decisão
-- explícita do dono, pelo prazo de 5h da Shopee). Essa tabela é ao mesmo
-- tempo o log de auditoria (só forma de saber o que foi enviado sem
-- revisão) e a trava de idempotência: (conversation_id, mensagem_id) evita
-- responder a mesma mensagem duas vezes se a checagem rodar de novo antes
-- da Shopee refletir a resposta.
CREATE TABLE IF NOT EXISTS shopee_chat_ia_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER REFERENCES lojas(id),
  conversation_id TEXT NOT NULL,
  mensagem_id TEXT NOT NULL,
  cliente_nome TEXT,
  mensagem_cliente TEXT NOT NULL,
  resposta_enviada TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shopee_chat_ia_historico_conversation ON shopee_chat_ia_historico (conversation_id);
CREATE INDEX IF NOT EXISTS idx_shopee_chat_ia_historico_loja ON shopee_chat_ia_historico (loja_id, criado_em DESC);

-- Resumo em texto corrido do Agente de Catálogo (mesmo padrão visual dos
-- outros agentes) — montado por código puro a partir do snapshot
-- (agente_catalogo_snapshot), sem IA (número já diz se vale baixar ou não,
-- não tem julgamento a fazer). O dono pediu formato único em texto corrido
-- pra todos os agentes, sem card colorido por item.
CREATE TABLE IF NOT EXISTS agente_catalogo_pensamentos (
  id SERIAL PRIMARY KEY,
  pensamento TEXT NOT NULL,
  loja_id INTEGER REFERENCES lojas(id),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agente_catalogo_pensamentos_loja ON agente_catalogo_pensamentos (loja_id);

-- Agente de Plano do Dia: 1x/dia, lê o que os outros 4 agentes (Ads,
-- Conversão, Catálogo, Oportunidades) escreveram/encontraram nas últimas 24h
-- — já são resumos por loja, não dado bruto — e cruza tudo num plano do dia
-- só, priorizado entre as 4 lojas juntas. Não tem loja_id de propósito: ao
-- contrário dos outros agentes, esse é deliberadamente cross-loja (o dono
-- vê as 4 lojas juntas, não uma por vez) — é o único jeito de comparar
-- "vale mais resolver isso na loja X ou aquilo na loja Y hoje".
CREATE TABLE IF NOT EXISTS agente_plano_diario (
  id SERIAL PRIMARY KEY,
  pensamento TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Itens marcáveis do plano do dia (checklist) — só o plano gerado às 10h
-- (o "de verdade") tem itens; a cobrança das 18h é só texto, reaproveita os
-- mesmos itens em aberto em vez de duplicar. Marcar como concluído é ação
-- do próprio dono (não tem "resolvido pelo sistema" aqui, diferente dos
-- outros agentes — ninguém além do dono sabe se ele realmente fez ou não).
CREATE TABLE IF NOT EXISTS agente_plano_diario_itens (
  id SERIAL PRIMARY KEY,
  plano_id INTEGER NOT NULL REFERENCES agente_plano_diario(id) ON DELETE CASCADE,
  descricao TEXT NOT NULL,
  concluido BOOLEAN NOT NULL DEFAULT false,
  concluido_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Anúncios ATIVOS (não vendas passadas, ver vendas_negativas_snapshot) cujo
-- preço efetivo (considerando promoção ativa, se tiver) já nasce abaixo do
-- custo+taxa ML+imposto — ou seja, "estruturalmente" no prejuízo: a próxima
-- venda desse jeito vai dar negativo, não é um acaso pontual. Não entra
-- frete no cálculo (não existe frete real sem um pedido pra basear —
-- mesma limitação que agente_catalogo_snapshot já aceita pro price_to_win),
-- então a margem real de uma venda pode ser ainda pior que a estimada aqui.
CREATE TABLE IF NOT EXISTS anuncios_negativos_snapshot (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  thumbnail TEXT,
  permalink TEXT,
  sku TEXT,
  preco_efetivo NUMERIC(12, 2) NOT NULL,
  em_promocao BOOLEAN NOT NULL DEFAULT false,
  custo_unitario NUMERIC(12, 2) NOT NULL,
  taxa_ml NUMERIC(12, 2) NOT NULL,
  margem_estimada NUMERIC(12, 2) NOT NULL,
  margem_percentual NUMERIC(6, 2) NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loja_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_anuncios_negativos_snapshot_loja ON anuncios_negativos_snapshot (loja_id);

CREATE TABLE IF NOT EXISTS experiencia_compra_snapshot (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id),
  item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  thumbnail TEXT,
  permalink TEXT,
  sku TEXT,
  reputation_color TEXT NOT NULL,
  reputation_value NUMERIC(5, 1) NOT NULL,
  reputation_text TEXT,
  motivo_texto TEXT,
  recomendacao_texto TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loja_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_experiencia_compra_snapshot_loja ON experiencia_compra_snapshot (loja_id);
CREATE INDEX IF NOT EXISTS idx_agente_plano_diario_itens_plano ON agente_plano_diario_itens (plano_id);

-- Histórico do chat manual do Growth Hacker — pedido do dono pra continuar
-- a conversa mesmo depois de atualizar a página ou trocar de computador
-- (antes só vivia na memória da aba do navegador). Mantida sempre com no
-- máximo LIMITE_HISTORICO_CHAT linhas (20 = 10 perguntas + 10 respostas,
-- ver growthHackerService.ts) — a limpeza acontece a cada mensagem nova,
-- não precisa de índice (tabela sempre pequena de propósito).
CREATE TABLE IF NOT EXISTS growth_hacker_mensagens (
  id SERIAL PRIMARY KEY,
  papel TEXT NOT NULL,
  texto TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pesquisa_categorias (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pesquisa_mercado (
  id SERIAL PRIMARY KEY,
  categoria_id INTEGER NOT NULL REFERENCES pesquisa_categorias(id) ON DELETE CASCADE,
  mes DATE NOT NULL,
  vendedor TEXT NOT NULL,
  qtde INTEGER NOT NULL,
  total_reais NUMERIC(14, 2) NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (categoria_id, mes, vendedor)
);

CREATE INDEX IF NOT EXISTS idx_pesquisa_mercado_categoria_mes ON pesquisa_mercado (categoria_id, mes DESC);

CREATE TABLE IF NOT EXISTS pesquisa_anuncios (
  id SERIAL PRIMARY KEY,
  categoria_id INTEGER NOT NULL REFERENCES pesquisa_categorias(id) ON DELETE CASCADE,
  data_snapshot DATE NOT NULL,
  vendedor TEXT NOT NULL,
  produto TEXT NOT NULL,
  marca TEXT,
  frete_gratis BOOLEAN NOT NULL DEFAULT false,
  qtde INTEGER NOT NULL,
  preco_unitario NUMERIC(12, 2) NOT NULL,
  modo_entrega TEXT,
  total NUMERIC(14, 2) NOT NULL,
  catalogo BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pesquisa_anuncios_categoria_data ON pesquisa_anuncios (categoria_id, data_snapshot DESC);
CREATE INDEX IF NOT EXISTS idx_pesquisa_anuncios_vendedor ON pesquisa_anuncios (vendedor);

-- ==========================================================================
-- FÁBRICA DISTRIBUIDORA
-- Operação própria: produz tinta e vende para as 20 lojas do grupo. Fica
-- separada das tabelas das lojas de propósito — nada aqui é lido ou escrito
-- pelos módulos do Mercado Livre. Prefixo fabrica_ em tudo.
-- ==========================================================================

-- Produto acabado da fábrica. O custo NÃO fica guardado aqui: sai da fórmula
-- ligada (custo/kg × peso da embalagem + custo da embalagem), então acompanha
-- sozinho qualquer mudança de preço de matéria-prima. O único valor digitado
-- é preco_venda; markup, margem e % de lucro são derivados na leitura.
CREATE TABLE IF NOT EXISTS fabrica_produtos (
  id SERIAL PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  formula_id INTEGER REFERENCES formulas(id) ON DELETE SET NULL,
  embalagem_id INTEGER REFERENCES formula_embalagens(id) ON DELETE SET NULL,
  preco_venda NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_produtos_formula ON fabrica_produtos (formula_id);

-- Cliente da Fábrica Distribuidora: as lojas do grupo e clientes de fora.
-- Só nome e tipo são obrigatórios — os campos fiscais e de endereço já
-- existem porque a fábrica pretende emitir NFe, e é mais barato ter a
-- coluna vazia agora do que migrar depois com os cadastros em uso.
CREATE TABLE IF NOT EXISTS fabrica_clientes (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'LOJA',   -- LOJA | EXTERNO
  cnpj TEXT,
  inscricao_estadual TEXT,
  email TEXT,
  telefone TEXT,
  cep TEXT,
  logradouro TEXT,
  numero TEXT,
  complemento TEXT,
  bairro TEXT,
  cidade TEXT,
  uf TEXT,
  observacao TEXT,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_clientes_tipo ON fabrica_clientes (tipo, nome);

-- Como o ERP chama cada cliente.
--
-- O Bling escreve razão social — "MESTRE DO IMPERMEABILIZANTE E PRODUTOS LTDA"
-- — e aqui o cadastro é o nome de porta, "Mestre do Impermeabilizante". Casar
-- por nome exato deixava 1.673 de 1.832 linhas de agosto/2026 sem cliente, e
-- linha sem cliente não vira pedido: a importação inteira parava.
--
-- A maioria o prefixo resolve sozinho, sem apelido nenhum. Esta tabela é pros
-- que não têm nada a ver: Truck Ponto Com é "F.A. CADORIN", Modal Tech é
-- "GOMES E TAVARES", Fábrica de Tintas é "IMPETRUS".
--
-- A chave é única no banco todo, não por cliente: um nome de fora aponta pra
-- um cliente só, senão a importação teria que escolher.
CREATE TABLE IF NOT EXISTS fabrica_cliente_apelidos (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES fabrica_clientes(id) ON DELETE CASCADE,
  apelido TEXT NOT NULL,
  -- o apelido sem acento, sem espaço e sem pontuação: é por ele que casa
  chave TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fabrica_cliente_apelidos_chave
  ON fabrica_cliente_apelidos (chave);
CREATE INDEX IF NOT EXISTS idx_fabrica_cliente_apelidos_cliente
  ON fabrica_cliente_apelidos (cliente_id);

-- Como o ERP chama cada produto.
--
-- O par do apelido de cliente, e pela mesma razão: o Bling escreve
-- RECICLADA-18KG-PRETO onde o catálogo tem RECICLADA-18L-PRETO, e a linha não
-- casa. Em agosto/2026 foram 88 códigos, R$ 424.857, 15% da venda do mês.
--
-- Renomear no ERP não resolve o passado: o Bling **grava o código dentro do
-- pedido**, congelado na hora da venda. Os 74 códigos padronizados em
-- 27/08/2026 valem da próxima venda em diante; agosto continua com a foto do
-- código velho, e quem resolve é esta tabela.
CREATE TABLE IF NOT EXISTS fabrica_produto_apelidos (
  id SERIAL PRIMARY KEY,
  produto_id INTEGER NOT NULL REFERENCES fabrica_produtos(id) ON DELETE CASCADE,
  apelido TEXT NOT NULL,
  -- o apelido normalizado; é por ele que casa
  chave TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fabrica_produto_apelidos_chave
  ON fabrica_produto_apelidos (chave);
CREATE INDEX IF NOT EXISTS idx_fabrica_produto_apelidos_produto
  ON fabrica_produto_apelidos (produto_id);

-- Cadastro de embalagem da Fábrica Distribuidora: o balde, a bombona, o galão.
-- Antes disso o custo da embalagem era um número digitado dentro de cada
-- fórmula — o mesmo balde de 18 kg tinha o preço repetido em 23 lugares, e
-- não existia entidade "balde" pra ter saldo, mínimo ou alerta de compra.
CREATE TABLE IF NOT EXISTS fabrica_embalagens (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  peso_kg NUMERIC(12, 3) NOT NULL,
  custo_unitario NUMERIC(12, 2) NOT NULL DEFAULT 0,
  estoque NUMERIC(12, 2) NOT NULL DEFAULT 0,
  estoque_minimo NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ligação opcional: enquanto a embalagem de uma fórmula não estiver ligada a
-- um cadastro, ela segue usando o custo digitado nela. Assim a migração pode
-- ser feita fórmula a fórmula, sem nada parar de funcionar no meio.
ALTER TABLE formula_embalagens
  ADD COLUMN IF NOT EXISTS fabrica_embalagem_id INTEGER
  REFERENCES fabrica_embalagens(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_formula_embalagens_fabrica
  ON formula_embalagens (fabrica_embalagem_id);

-- Estoque mínimo por matéria-prima. Zero significa "não controlo essa",
-- não "está sempre em falta" — o alerta só dispara com mínimo definido.
ALTER TABLE materias_primas
  ADD COLUMN IF NOT EXISTS estoque_minimo NUMERIC(12, 3) NOT NULL DEFAULT 0;

-- Ajuste de estoque de matéria-prima: inventário, perda, quebra, correção.
-- Positivo entra, negativo sai. O saldo nunca é guardado — sai sempre de
-- comprado (materia_prima_compras) menos consumido (explodindo a receita de
-- cada lote até a MP crua) mais estes ajustes. Guardar saldo daria
-- divergência silenciosa: um lote lançado com atraso deixaria o número
-- parado sem ninguém perceber.
CREATE TABLE IF NOT EXISTS fabrica_estoque_ajustes (
  id SERIAL PRIMARY KEY,
  materia_prima_id INTEGER NOT NULL REFERENCES materias_primas(id) ON DELETE CASCADE,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  quantidade_kg NUMERIC(12, 3) NOT NULL,
  motivo TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_estoque_ajustes_mp
  ON fabrica_estoque_ajustes (materia_prima_id, data DESC);

-- Estoque de embalagem: mesmo princípio do estoque de matéria-prima — o saldo
-- não é digitado, sai de comprado − consumido + ajustes. A coluna "estoque"
-- que existia guardava um número solto que ninguém atualizava depois da
-- primeira digitação; sai daqui.
ALTER TABLE fabrica_embalagens DROP COLUMN IF EXISTS estoque;

-- Balde de 18, 16 e 15 kg são o MESMO balde físico — muda só quanto se põe
-- dentro. Sem isso o sistema acharia que tem três estoques separados e nunca
-- avisaria pra comprar. Nulo significa "sou o balde raiz".
ALTER TABLE fabrica_embalagens
  ADD COLUMN IF NOT EXISTS equivale_a_id INTEGER REFERENCES fabrica_embalagens(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS fabrica_embalagem_compras (
  id SERIAL PRIMARY KEY,
  embalagem_id INTEGER NOT NULL REFERENCES fabrica_embalagens(id) ON DELETE CASCADE,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  quantidade INTEGER NOT NULL,
  custo_unitario NUMERIC(12, 2) NOT NULL DEFAULT 0,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_embalagem_compras_emb ON fabrica_embalagem_compras (embalagem_id);

CREATE TABLE IF NOT EXISTS fabrica_embalagem_ajustes (
  id SERIAL PRIMARY KEY,
  embalagem_id INTEGER NOT NULL REFERENCES fabrica_embalagens(id) ON DELETE CASCADE,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  quantidade INTEGER NOT NULL,
  motivo TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_embalagem_ajustes_emb ON fabrica_embalagem_ajustes (embalagem_id);

-- Pedido de venda da Fábrica Distribuidora: a fábrica vendendo para as 20
-- lojas do grupo e para clientes de fora. Nada a ver com as vendas do Mercado
-- Livre que o Financeiro já acompanha — ali é a loja vendendo pro consumidor.
CREATE TABLE IF NOT EXISTS fabrica_pedidos (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES fabrica_clientes(id) ON DELETE RESTRICT,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  -- ABERTO: separado, ainda não saiu. ENTREGUE: a loja levou.
  -- CANCELADO: não aconteceu — é o único que não baixa estoque.
  status TEXT NOT NULL DEFAULT 'ABERTO',
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_pedidos_cliente ON fabrica_pedidos (cliente_id, data DESC);
CREATE INDEX IF NOT EXISTS idx_fabrica_pedidos_data ON fabrica_pedidos (data DESC);

-- preco_unitario e custo_unitario são gravados no item, não calculados depois.
-- É a exceção deliberada à regra de "nada derivável é guardado": uma venda que
-- aconteceu é um fato. Recalcular a margem de um pedido de março com o preço
-- da resina de hoje reescreveria a história.
CREATE TABLE IF NOT EXISTS fabrica_pedido_itens (
  id SERIAL PRIMARY KEY,
  pedido_id INTEGER NOT NULL REFERENCES fabrica_pedidos(id) ON DELETE CASCADE,
  produto_id INTEGER NOT NULL REFERENCES fabrica_produtos(id) ON DELETE RESTRICT,
  quantidade NUMERIC(12, 3) NOT NULL,
  preco_unitario NUMERIC(12, 2) NOT NULL DEFAULT 0,
  custo_unitario NUMERIC(12, 4) NOT NULL DEFAULT 0,
  ordem INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fabrica_pedido_itens_pedido ON fabrica_pedido_itens (pedido_id);
CREATE INDEX IF NOT EXISTS idx_fabrica_pedido_itens_produto ON fabrica_pedido_itens (produto_id);

-- Estoque de produto acabado: entra pelo envase do lote, sai pelo pedido.
-- Este ajuste cobre o resto — inventário, quebra, amostra, devolução.
CREATE TABLE IF NOT EXISTS fabrica_produto_ajustes (
  id SERIAL PRIMARY KEY,
  produto_id INTEGER NOT NULL REFERENCES fabrica_produtos(id) ON DELETE CASCADE,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  quantidade NUMERIC(12, 3) NOT NULL,
  motivo TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_produto_ajustes_produto ON fabrica_produto_ajustes (produto_id);

ALTER TABLE fabrica_produtos ADD COLUMN IF NOT EXISTS estoque_minimo NUMERIC(12, 3) NOT NULL DEFAULT 0;

-- Nem toda materia-prima e comprada. Agua sai da torneira e e 30 a 39% de
-- cada receita: sem esta marca ela vira o gargalo de TODAS as formulas, com
-- saldo zero, e a tela "Da pra fabricar" responde zero pra tudo. Insumo nao
-- controlado sai do calculo de gargalo, do alerta de minimo e do valor em
-- estoque — mas continua no custo, porque custar ele custa.
ALTER TABLE materias_primas ADD COLUMN IF NOT EXISTS controla_estoque BOOLEAN NOT NULL DEFAULT TRUE;


-- Contas a pagar e receber da FABRICA — o barracao da fabricacao, que paga
-- aluguel, agua e luz proprios.
--
-- Deliberadamente separado de contas_lancamentos, que e das lojas. Aquela
-- tabela exige loja_id NOT NULL: lancar a agua do barracao ali obrigaria a
-- escolher uma das 20 lojas, e a despesa da fabrica entraria no resultado
-- daquela loja. Nao existe "loja fabrica" — a loja chamada Fabrica de Tintas e
-- outra coisa, uma loja que compra da fabrica e vende no Mercado Livre.
--
-- custo_fixo separa o que o DRE precisa somar de aluguel e salario do que
-- varia com a producao.
--
-- A agua entra aqui como conta comum (categoria AGUA). O preco por quilo dela
-- fica fixo em R$ 0,01 no cadastro da materia-prima e e ajustado a mao quando
-- precisa: o custo da agua no produto e estavel e pequeno, e amarrar ele na
-- conta do mes faria o custo de todo produto oscilar por causa de uma variacao
-- de consumo que nao tem nada a ver com a receita.
CREATE TABLE IF NOT EXISTS fabrica_contas (
  id SERIAL PRIMARY KEY,
  tipo TEXT NOT NULL DEFAULT 'pagar' CHECK (tipo IN ('pagar', 'receber')),
  descricao TEXT NOT NULL,
  categoria TEXT,
  contraparte TEXT,
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  vencimento DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'pago', 'cancelado')),
  data_pagamento DATE,
  custo_fixo BOOLEAN NOT NULL DEFAULT TRUE,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_contas_venc ON fabrica_contas (vencimento DESC);
CREATE INDEX IF NOT EXISTS idx_fabrica_contas_status ON fabrica_contas (status, tipo);

-- Anexo da conta: boleto, comprovante, relatorio de rateio.
--
-- O arquivo mora no banco, nao no disco. O deploy reconstroi o container a cada
-- push; arquivo em disco sumiria e ninguem perceberia ate precisar dele. O
-- volume do Postgres ja e o unico lugar persistente que existe aqui.
--
-- ON DELETE CASCADE: anexo sem conta nao serve pra nada.
CREATE TABLE IF NOT EXISTS fabrica_conta_anexos (
  id SERIAL PRIMARY KEY,
  conta_id INTEGER NOT NULL REFERENCES fabrica_contas(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL,
  tamanho INTEGER NOT NULL,
  conteudo BYTEA NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_conta_anexos_conta
  ON fabrica_conta_anexos (conta_id);

DROP TABLE IF EXISTS fabrica_contas_insumo;
ALTER TABLE fabrica_contas DROP COLUMN IF EXISTS materia_prima_id;
ALTER TABLE fabrica_contas DROP COLUMN IF EXISTS percentual_producao;

-- Recebimento das lojas. Uma forma so: PIX no fechamento de terca.
--
-- Nao existe tabela de "conta a receber": o que a loja deve sai de pedidos
-- menos pagamentos, recalculado. Gerar um recebivel por pedido criaria dois
-- lugares dizendo a mesma coisa, e o pagamento parcial — que e a regra aqui,
-- nao a excecao — obrigaria a decidir qual pedido foi quitado primeiro. Com
-- conta corrente, pagar 90 de 100 simplesmente deixa 10 rolando pra semana
-- seguinte, que e como a fabrica ja funciona.
CREATE TABLE IF NOT EXISTS fabrica_pagamentos (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES fabrica_clientes(id) ON DELETE RESTRICT,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_pagamentos_cliente
  ON fabrica_pagamentos (cliente_id, data DESC);

-- Aliquota de imposto sobre a venda da fabrica, por mes.
--
-- Por mes e nao um numero so porque a aliquota muda, e um valor global faria
-- o resultado de marco mudar sozinho quando a de agosto fosse ajustada. Mes
-- sem aliquota herda a do mes anterior mais recente — assim nao precisa
-- digitar todo mes, mas o historico fica preso ao que valia na epoca.
--
-- E provisao, nao caixa: a fabrica vende e o imposto vem depois. O DRE do mes
-- da venda ja mostra a mordida; quando a guia chegar, ela e lancada no contas
-- a pagar e o DRE a joga no bloco "fora do resultado", senao o mesmo imposto
-- apareceria duas vezes em dois meses diferentes.
CREATE TABLE IF NOT EXISTS fabrica_impostos (
  competencia DATE PRIMARY KEY,
  percentual NUMERIC(6, 3) NOT NULL CHECK (percentual >= 0 AND percentual <= 100),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Devolucao: o caminho de volta da mercadoria.
--
-- Fabrica > vende > loja > cliente final. O cliente nao quis, nao estava em
-- casa ou o pedido extraviou, e o produto volta pra loja e da loja pra ca.
-- Acontece com todas as 21, toda semana.
--
-- Tres finais possiveis, e eles nao sao a mesma coisa nem no estoque nem no
-- dinheiro:
--
--   BOM        produto inteiro. Volta pro estoque de produto acabado e a loja
--              ganha credito, abatido no fechamento de terca.
--   ESTOURADO  vazou. Embalagem descartada, produto perdido. A loja pede
--              ressarcimento ao Mercado Livre e recebe direto na conta dela,
--              entao NAO ganha credito da fabrica — senao receberia duas vezes.
--   QUEBRADO   trincado mas com tinta. A tinta vai pros tambores pra
--              reprocesso, a embalagem e descartada. Tambem sem credito, pela
--              mesma razao do estourado.
--
-- credito fica editavel em vez de calculado: a regra acima e o padrao, mas
-- caso a caso muda, e uma regra rigida obrigaria a mentir a condicao pra
-- conseguir o valor certo.
--
-- custo_unitario e copiado do cadastro no lancamento, igual ao item do pedido.
-- Uma devolucao que aconteceu e um fato: recalcular com o custo de hoje mudaria
-- o resultado de um mes ja fechado.
CREATE TABLE IF NOT EXISTS fabrica_devolucoes (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES fabrica_clientes(id) ON DELETE RESTRICT,
  produto_id INTEGER NOT NULL REFERENCES fabrica_produtos(id) ON DELETE RESTRICT,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  quantidade NUMERIC(12, 3) NOT NULL CHECK (quantidade > 0),
  condicao TEXT NOT NULL DEFAULT 'BOM' CHECK (condicao IN ('BOM', 'ESTOURADO', 'QUEBRADO')),
  credito NUMERIC(12, 2) NOT NULL DEFAULT 0,
  custo_unitario NUMERIC(12, 4) NOT NULL DEFAULT 0,
  -- a fabrica emite nota em 100% das vendas, entao TODA devolucao deixa uma
  -- nota pra cancelar. Fica como pendencia visivel ate alguem marcar: esquecer
  -- de cancelar significa pagar imposto sobre uma venda que foi desfeita.
  nota_fiscal TEXT,
  nota_cancelada BOOLEAN NOT NULL DEFAULT FALSE,
  recebido_por TEXT,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_devolucoes_nota
  ON fabrica_devolucoes (nota_cancelada, data DESC);
CREATE INDEX IF NOT EXISTS idx_fabrica_devolucoes_cliente
  ON fabrica_devolucoes (cliente_id, data DESC);
CREATE INDEX IF NOT EXISTS idx_fabrica_devolucoes_produto
  ON fabrica_devolucoes (produto_id, data DESC);

-- Ressarcimento do Mercado Livre pela avaria.
--
-- O funcionario que recebe a devolucao manda foto pro ML e pede ressarcimento.
-- O dinheiro cai na conta da LOJA, nao da fabrica — a venda no ML era dela.
-- Entao isso nao e receita da fabrica: e o controle de quanto a loja foi
-- coberta, que e o que decide se ela ainda merece credito.
--
-- ML pagou o valor cheio? A loja esta inteira, credito zero. Pagou parcial ou
-- negou? A diferenca ficou no colo da loja, e ai o credito entra pra cobrir.
-- Sem isso o funcionario teria que fazer essa conta de cabeca, balde a balde.
ALTER TABLE fabrica_devolucoes
  ADD COLUMN IF NOT EXISTS ressarcimento_status TEXT NOT NULL DEFAULT 'NAO_PEDIDO'
    CHECK (ressarcimento_status IN ('NAO_PEDIDO', 'PEDIDO', 'RECEBIDO', 'NEGADO'));
ALTER TABLE fabrica_devolucoes
  ADD COLUMN IF NOT EXISTS ressarcimento_valor NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE fabrica_devolucoes ADD COLUMN IF NOT EXISTS ressarcimento_data DATE;
ALTER TABLE fabrica_devolucoes ADD COLUMN IF NOT EXISTS ressarcimento_protocolo TEXT;
CREATE INDEX IF NOT EXISTS idx_fabrica_devolucoes_ressarcimento
  ON fabrica_devolucoes (ressarcimento_status, data DESC);

-- Roteiro de producao: a ordem exata de fazer, com os tempos de espera.
--
-- Fica em tabela propria e NAO em formula_itens de proposito. O Custo de
-- Fabricacao salva a formula com DELETE + INSERT dos itens (salvarItens em
-- fabricacaoService), entao qualquer coluna de ordem ou instrucao que morasse
-- la seria apagada na primeira edicao da formula — sem erro, sem aviso, so
-- sumiria.
--
-- O roteiro guarda o proprio percentual em vez de apontar pro item da formula.
-- Os ids de formula_itens sao recriados a cada save, entao nao ha o que
-- apontar. Guardando o percentual, o roteiro imprime sozinho e ainda da pra
-- comparar com a formula e avisar quando os dois discordam.
--
-- Duas naturezas de passo na mesma tabela:
--   materia_prima_id ou sub_formula_id preenchido -> passo de ADICAO
--   os dois nulos                                 -> passo de INSTRUCAO
--     ("deixar em dispersao de 40 min a 1 hora ate abrir a fineza")
--
-- E por isso que a agua pode aparecer duas vezes: sao dois momentos
-- diferentes de adicao, que e justamente o que a folha impressa precisa dizer.
CREATE TABLE IF NOT EXISTS fabrica_roteiro_passos (
  id SERIAL PRIMARY KEY,
  formula_id INTEGER NOT NULL REFERENCES formulas(id) ON DELETE CASCADE,
  ordem INTEGER NOT NULL,
  materia_prima_id INTEGER REFERENCES materias_primas(id) ON DELETE RESTRICT,
  sub_formula_id INTEGER REFERENCES formulas(id) ON DELETE RESTRICT,
  percentual NUMERIC(6, 3),
  codigo TEXT,
  etapa TEXT,
  instrucao TEXT
);
CREATE INDEX IF NOT EXISTS idx_fabrica_roteiro_passos_formula
  ON fabrica_roteiro_passos (formula_id, ordem);

-- Controle de qualidade que vai no rodape da folha, pro operador preencher.
CREATE TABLE IF NOT EXISTS fabrica_roteiro_qc (
  id SERIAL PRIMARY KEY,
  formula_id INTEGER NOT NULL REFERENCES formulas(id) ON DELETE CASCADE,
  ordem INTEGER NOT NULL,
  teste TEXT NOT NULL,
  especificacao TEXT
);
CREATE INDEX IF NOT EXISTS idx_fabrica_roteiro_qc_formula
  ON fabrica_roteiro_qc (formula_id, ordem);

-- Forma de pagamento da conta da Fábrica. A planilha do financeiro separa
-- Boleto, Cheque e Pix, e não é enfeite: são 62 cheques em aberto de uma vez,
-- e cheque tem data de compensação própria. Sem esse campo, "quanto tem de
-- cheque a compensar essa semana" não tem resposta.
--
-- Texto livre em vez de CHECK: o banco de hoje é o SICOOB, mas a forma nova
-- que aparecer amanhã não pode derrubar o INSERT.
ALTER TABLE fabrica_contas ADD COLUMN IF NOT EXISTS forma_pagamento TEXT;

-- Nº do documento: a planilha traz "352340-1", "NFE 7616", "700235" (o número
-- do cheque). É por ele que a conciliação bancária vai casar o movimento do
-- extrato com a conta lançada.
ALTER TABLE fabrica_contas ADD COLUMN IF NOT EXISTS documento TEXT;
CREATE INDEX IF NOT EXISTS idx_fabrica_contas_documento
  ON fabrica_contas (documento) WHERE documento IS NOT NULL;

-- Provisão: despesa que o mês já causou e que ninguém vai pagar como boleto.
-- 13º e férias nascem um pouco a cada mês e saem de uma vez lá na frente; sem
-- isso o resultado de janeiro a novembro sai melhor do que foi e dezembro leva
-- o golpe inteiro.
--
-- Precisa de flag própria porque provisão é despesa SEM ser conta a pagar. Se
-- entrasse como pendente comum, inflaria o "a pagar" e depois o "atrasado"
-- para sempre; se entrasse como paga, apareceria na conciliação como dinheiro
-- que saiu do banco e nunca saiu. O DRE conta, o caixa ignora, e o Bling nem
-- fica sabendo — lá só entra o que é título de verdade.
ALTER TABLE fabrica_contas ADD COLUMN IF NOT EXISTS provisao BOOLEAN NOT NULL DEFAULT FALSE;

-- Competência: o mês que CAUSOU a despesa, que nem sempre é o mês em que ela
-- vence. A luz que vence 10/09 é o consumo de agosto; o salário pago no dia 4
-- é o mês trabalhado antes; a compra a 30 dias acontece na data da nota.
--
-- O DRE passa a agrupar por aqui. O caixa (a pagar, atrasado, conciliação)
-- continua no vencimento — são perguntas diferentes: "quanto este mês custou"
-- e "quanto eu tenho que pagar este mês".
--
-- Nasce igual ao vencimento, inclusive no que já estava lançado: assim a
-- virada não muda nenhum número sozinha. O que diverge se corrige conta a
-- conta, que é exatamente o que foi feito no Bling em 22/09/2026.
ALTER TABLE fabrica_contas ADD COLUMN IF NOT EXISTS competencia DATE;
UPDATE fabrica_contas SET competencia = vencimento WHERE competencia IS NULL;
CREATE INDEX IF NOT EXISTS idx_fabrica_contas_competencia
  ON fabrica_contas (competencia DESC);

-- Bens da Fábrica: maquinário, veículos, o que a empresa comprou e continua
-- tendo. Comprar não é gastar — o dinheiro virou um bem que segue valendo.
-- O que empobrece é o desgaste, e ele acontece um pouco por mês.
--
-- É daqui que sai a linha de depreciação do DRE. A parcela do financiamento
-- continua no contas a pagar (tem cheque pra pagar dia 17), mas não abate o
-- lucro: quem abate é o desgaste, senão o mês em que a última parcela cai
-- pareceria muito melhor que o anterior sem nada ter mudado no negócio.
--
-- valor é sempre o de compra, cheio. Não desconta o que já foi pago: o
-- caminhão vale o que vale, quitado ou não.
CREATE TABLE IF NOT EXISTS fabrica_bens (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL DEFAULT 'movel' CHECK (tipo IN ('movel', 'imovel')),
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  data_compra DATE NOT NULL,
  -- 10 anos pra máquina, 5 pra veículo: o padrão que a contabilidade usa.
  -- Imóvel costuma ser 25. Editável porque quem manda é o contador.
  vida_util_anos NUMERIC(5, 2) NOT NULL DEFAULT 10 CHECK (vida_util_anos > 0),
  observacao TEXT,
  -- bem vendido ou baixado para de depreciar, mas não some do histórico
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_bens_data ON fabrica_bens (data_compra DESC);

-- Fornecedor da Fábrica Distribuidora.
--
-- O nome do fornecedor era texto digitado em cada conta, e o resultado
-- apareceu sozinho na primeira carga: "METALLOG" e "MATALLOG BRASIL" são a
-- mesma empresa, "ATACADAO DO EPI" e "ATACADAO DO EPI0" também. Cada erro de
-- digitação vira um fornecedor novo no relatório, e o total por fornecedor
-- deixa de fechar.
--
-- A conta continua guardando o nome em `contraparte` (texto): as 271 já
-- lançadas seguem valendo, e o cadastro entra como a fonte da busca, para o
-- nome sair sempre igual.
CREATE TABLE IF NOT EXISTS fabrica_fornecedores (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  cnpj TEXT,
  email TEXT,
  telefone TEXT,
  cidade TEXT,
  uf TEXT,
  -- o que ele fornece: REVENDA, MATÉRIA-PRIMA, EMBALAGEM… sugere a categoria
  -- da conta na hora de lançar
  categoria_padrao TEXT,
  observacao TEXT,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_fornecedores_nome ON fabrica_fornecedores (nome);

-- Endereço e inscrição do fornecedor: os mesmos campos que o cliente já tem.
-- A fábrica vai emitir NFe e precisa dos dados do fornecedor tanto quanto dos
-- do cliente — e é mais barato ter a coluna vazia do que migrar depois.
ALTER TABLE fabrica_fornecedores ADD COLUMN IF NOT EXISTS inscricao_estadual TEXT;
ALTER TABLE fabrica_fornecedores ADD COLUMN IF NOT EXISTS cep TEXT;
ALTER TABLE fabrica_fornecedores ADD COLUMN IF NOT EXISTS logradouro TEXT;
ALTER TABLE fabrica_fornecedores ADD COLUMN IF NOT EXISTS numero TEXT;
ALTER TABLE fabrica_fornecedores ADD COLUMN IF NOT EXISTS complemento TEXT;
ALTER TABLE fabrica_fornecedores ADD COLUMN IF NOT EXISTS bairro TEXT;

-- Produto de revenda na Fábrica Distribuidora.
--
-- Hoje a fábrica vende dois tipos de coisa para as lojas: o que ela fabrica
-- (sai de uma fórmula, e o custo se recalcula quando a resina muda de preço) e
-- o que ela compra pronto e revende (o custo é o que se pagou ao fornecedor).
-- São regras de custo diferentes, e é `origem` que separa as duas.
--
-- `custo_compra` só existe para a revenda: no produto de fábrica o custo vem da
-- fórmula, e ter um número digitado ao lado dele criaria duas verdades.
ALTER TABLE fabrica_produtos
  ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'FABRICA';
ALTER TABLE fabrica_produtos
  ADD COLUMN IF NOT EXISTS custo_compra NUMERIC(12, 2);
ALTER TABLE fabrica_produtos ADD COLUMN IF NOT EXISTS ean TEXT;
-- família do catálogo (Resiflex, Selaturbo…): a planilha agrupa por ela, e é
-- o que dá pra filtrar quando são 5 mil SKUs
ALTER TABLE fabrica_produtos ADD COLUMN IF NOT EXISTS familia TEXT;

-- Pra que serve o produto.
--
-- REVENDA vai pro catálogo do Mercado Livre — a loja compra pra anunciar e
-- revender. INSUMO a fábrica consome na expedição: caixa, saco, fita, filme
-- stretch. Nunca vai virar anúncio.
--
-- Sem essa distinção todo insumo aparecia como "falta no SKU MASTER", quando
-- na verdade ele nunca deveria estar lá — e a conferência contra o master
-- nunca ia fechar, por construção.
ALTER TABLE fabrica_produtos
  ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'REVENDA';

CREATE INDEX IF NOT EXISTS idx_fabrica_produtos_origem
  ON fabrica_produtos (origem, familia);
CREATE INDEX IF NOT EXISTS idx_fabrica_produtos_tipo
  ON fabrica_produtos (tipo);
CREATE INDEX IF NOT EXISTS idx_fabrica_produtos_ean
  ON fabrica_produtos (ean) WHERE ean IS NOT NULL;

-- Liga o cliente da Fábrica à loja do Mercado Livre.
--
-- As lojas trabalham com estoque zero: só pegam o que venderam, e a expedição
-- fica no mesmo galpão. Então a venda no ML É a retirada do estoque da fábrica
-- — não é aproximação, é o mesmo evento visto de outro lado.
--
-- Casar por nome funcionaria hoje (20 de 21 batem), mas quebra em silêncio no
-- dia em que alguém renomear a loja. O id fica gravado.
ALTER TABLE fabrica_clientes
  ADD COLUMN IF NOT EXISTS loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_fabrica_clientes_loja ON fabrica_clientes (loja_id);

-- Venda do ML que já virou pedido da fábrica.
--
-- O ciclo do Hudson é de 7 dias, mas o dia 8 já gera compra nova, e sobra do
-- dia 7 que ficou fora do fechamento. Sem marcar o que já entrou, a mesma
-- venda entraria em dois pedidos e ele faturaria duas vezes a mesma coisa.
--
-- A chave é o item da ordem no ML (order_id + item_id): uma ordem pode ter
-- vários itens, e cada um vira uma linha do pedido.
CREATE TABLE IF NOT EXISTS fabrica_ml_importado (
  order_id BIGINT NOT NULL,
  item_id TEXT NOT NULL,
  pedido_id INTEGER REFERENCES fabrica_pedidos(id) ON DELETE CASCADE,
  loja_id INTEGER,
  sku TEXT,
  quantidade NUMERIC(12, 3) NOT NULL DEFAULT 0,
  data_venda DATE,
  importado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_fabrica_ml_importado_pedido
  ON fabrica_ml_importado (pedido_id);

-- Venda que não vem da API do Mercado Livre: Shopee e venda direta.
--
-- A API só enxerga o que passou pelo ML — medido num período de 7 dias, isso é
-- 65% do que a fábrica realmente vendeu. O resto sai da Shopee e da venda
-- direta, e hoje o funcionário digita tudo à mão.
--
-- Guarda a origem e a linha crua do que foi colado: se o mesmo arquivo for
-- importado duas vezes, dá pra ver o que já entrou em vez de duplicar o
-- faturamento.
CREATE TABLE IF NOT EXISTS fabrica_venda_importada (
  id SERIAL PRIMARY KEY,
  origem TEXT NOT NULL,
  -- identificador do pedido no canal de origem, quando existe
  documento TEXT,
  cliente_id INTEGER REFERENCES fabrica_clientes(id) ON DELETE SET NULL,
  pedido_id INTEGER REFERENCES fabrica_pedidos(id) ON DELETE CASCADE,
  data_venda DATE NOT NULL,
  sku TEXT,
  quantidade NUMERIC(12, 3) NOT NULL DEFAULT 0,
  valor NUMERIC(12, 2) NOT NULL DEFAULT 0,
  importado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_venda_importada_pedido
  ON fabrica_venda_importada (pedido_id);
-- a mesma venda não entra duas vezes: canal + documento + sku é a identidade
CREATE UNIQUE INDEX IF NOT EXISTS idx_fabrica_venda_importada_unica
  ON fabrica_venda_importada (origem, documento, sku)
  WHERE documento IS NOT NULL;

-- Conta pai do cliente.
--
-- Vinte e duas lojas vendem, mas quem paga são dez contas. Cores Certas,
-- Hangar, Inga Collors e Perpétua vendem no próprio nome e a cobrança inteira
-- vai para a Catedral Impermeabilizantes; Palazzo e Rosário caem na Pinta e
-- Constrói. É assim desde sempre, e é por isso que o fechamento tem 15 linhas
-- para 22 lojas.
--
-- Sem esse vínculo, ou se perde de vista quanto cada loja gira (agrupando tudo
-- no pai, como a planilha faz hoje) ou se cobra de quem não paga. Com ele, o
-- pedido fica na loja que vendeu e a cobrança vai para o pai — as duas
-- leituras, sem escolher uma.
--
-- Pai nulo significa que a própria loja paga: é o caso da CASG, da Lux Collor
-- e das outras que fecham em nome próprio.
ALTER TABLE fabrica_clientes
  ADD COLUMN IF NOT EXISTS cliente_pai_id INTEGER REFERENCES fabrica_clientes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_fabrica_clientes_pai ON fabrica_clientes (cliente_pai_id);

-- Crédito do cliente na Fábrica Distribuidora.
--
-- Duas coisas geram crédito, e as duas viram abatimento na próxima cobrança:
--
--   ANTECIPACAO  a loja paga adiantado. O dinheiro entra sem venda
--                correspondente e fica como saldo dela. A Mestre antecipou
--                R$ 400 mil em quatro meses.
--   BONIFICACAO  3,5% sobre o pagamento, só quando ela quita 100% do
--                fechamento. É o prêmio por pagar em dia.
--
-- Devolução também gera crédito, mas fica em fabrica_devolucoes e não entra
-- aqui: os dois lugares somando no mesmo saldo abateriam a mesma mercadoria
-- duas vezes.
--
-- Valor positivo é crédito gerado; negativo é crédito usado numa cobrança. O
-- saldo é a soma — não é guardado, como todo o resto da Fábrica.
--
-- Isso não é desconto sobre a venda: a venda aconteceu pelo valor cheio.
-- Tratar como redução de receita faria a fábrica parecer que vendeu menos do
-- que vendeu — é pagamento vindo de outro lugar.
CREATE TABLE IF NOT EXISTS fabrica_creditos (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES fabrica_clientes(id) ON DELETE RESTRICT,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  origem TEXT NOT NULL DEFAULT 'ANTECIPACAO'
    CHECK (origem IN ('ANTECIPACAO', 'BONIFICACAO', 'AJUSTE', 'USO')),
  valor NUMERIC(12, 2) NOT NULL,
  -- de qual pagamento veio a bonificação, pra dar pra auditar os 3,5%
  pagamento_id INTEGER REFERENCES fabrica_pagamentos(id) ON DELETE SET NULL,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_creditos_cliente
  ON fabrica_creditos (cliente_id, data DESC);
CREATE INDEX IF NOT EXISTS idx_fabrica_creditos_origem
  ON fabrica_creditos (origem, data DESC);

-- Percentual de bonificação por pagar em dia. Fica em tabela, não fixo no
-- código: 3,5% é a regra de hoje, e mudar isso não pode exigir deploy.
CREATE TABLE IF NOT EXISTS fabrica_bonificacao (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  percentual NUMERIC(6, 3) NOT NULL DEFAULT 3.5,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO fabrica_bonificacao (id, percentual) VALUES (1, 3.5)
  ON CONFLICT (id) DO NOTHING;

-- Bonificação provisória: a loja pagou parte e já leva os 3,5% sobre o que
-- pagou, mas o crédito só é dela de verdade quando quitar. Se virar o mês sem
-- quitar o anterior, a tela avisa e o crédito pode ser excluído.
--
-- Guardado como flag em vez de tabela à parte: é o mesmo crédito, só ainda não
-- confirmado. Duas tabelas obrigariam a somar as duas em todo lugar que hoje
-- soma uma.
-- provisorio: historico. Era o credito que a loja levava ao pagar mas so
-- virava dela quitando, regra que vigorou ate 04/09/2026. Desde 30/10/2026
-- nada grava TRUE e nenhuma consulta filtra por ela -- esta toda FALSE. Fica
-- no banco porque nao carrega informacao e um DROP nao se paga.
ALTER TABLE fabrica_creditos ADD COLUMN IF NOT EXISTS provisorio BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_fabrica_creditos_provisorio
  ON fabrica_creditos (cliente_id) WHERE provisorio;

-- Dívida carregada: o que cada loja já devia quando o sistema começou.
--
-- Entra como valor NEGATIVO em fabrica_creditos. Crédito negativo é dívida, e
-- o saldo da conta corrente já subtrai essa coluna — então não precisa de
-- tabela nem de caminho novo, só de um sinal.
--
-- Fica FORA do DRE de propósito: o DRE só soma origem BONIFICACAO. Essa venda
-- aconteceu em outro mês, e contá-la agora inventaria receita que não é deste
-- período.
ALTER TABLE fabrica_creditos DROP CONSTRAINT IF EXISTS fabrica_creditos_origem_check;
ALTER TABLE fabrica_creditos ADD CONSTRAINT fabrica_creditos_origem_check
  CHECK (origem IN ('ANTECIPACAO', 'BONIFICACAO', 'AJUSTE', 'USO', 'SALDO_ANTERIOR'));

-- De quem veio o PIX. O relatório de recebimento do Sicoob traz o nome do
-- pagador e mais nada que identifique — sem CNPJ, sem código. E o mesmo
-- cliente paga por mais de uma empresa: a Modal manda pela MODALTINTAS e pela
-- GOMES E TAVARES, a Truck por duas, a Fábrica Loja pelo Mercado Pago e pela
-- Shopee. Por isso a origem é uma tabela e não uma coluna no cliente.
CREATE TABLE IF NOT EXISTS fabrica_pix_origem (
  id SERIAL PRIMARY KEY,
  -- nome do pagador sem acento, sem pontuação e em caixa alta: é o que
  -- sobrevive a "Modaltintas Ltda" voltar como "MODALTINTAS LTDA" no mês
  -- seguinte. O nome original fica em nome, só pra mostrar na tela.
  chave TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  cliente_id INTEGER REFERENCES fabrica_clientes(id) ON DELETE SET NULL,
  -- CLIENTE abate a dívida da loja. APORTE e AVULSA entram no caixa mas não
  -- abatem ninguém — aporte de sócio não é venda. IGNORAR é transferência
  -- entre contas próprias, que não é nem caixa novo.
  destino TEXT NOT NULL DEFAULT 'CLIENTE'
    CHECK (destino IN ('CLIENTE', 'APORTE', 'AVULSA', 'IGNORAR')),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Um PIX já importado. A chave é o EndToEndId do Banco Central: é único por
-- transação e vem igual em toda exportação, então subir o mesmo relatório
-- duas vezes não duplica nada — e subir agosto de novo depois de corrigir uma
-- origem só mexe no que faltava.
CREATE TABLE IF NOT EXISTS fabrica_pix_recebido (
  e2e TEXT PRIMARY KEY,
  data DATE NOT NULL,
  pagador TEXT NOT NULL,
  instituicao TEXT,
  descricao TEXT,
  valor NUMERIC(14,2) NOT NULL,
  cliente_id INTEGER REFERENCES fabrica_clientes(id) ON DELETE SET NULL,
  destino TEXT NOT NULL,
  -- o pagamento que este PIX gerou. Fica nulo quando o destino não é CLIENTE,
  -- e volta a nulo se alguém apagar o pagamento na tela — aí o PIX aparece
  -- de novo como pendente na próxima importação, em vez de sumir calado.
  pagamento_id INTEGER REFERENCES fabrica_pagamentos(id) ON DELETE SET NULL,
  importado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS fabrica_pix_recebido_data ON fabrica_pix_recebido (data);

-- Entrada de mercadoria comprada.
--
-- O estoque de produto acabado só sabia somar produção: lote de fábrica
-- enchendo N baldes. Mas a Fábrica Distribuidora é 93% revenda — esses
-- produtos são comprados de fornecedor, não fabricados. Sem lugar pra
-- registrar a compra, a venda baixava o estoque e nada subia, e todo saldo
-- ficava negativo: 712 produtos, 27.191 unidades em agosto de 2026.
--
-- Cabeçalho e item separados porque a nota do fornecedor traz dezenas de
-- linhas, e o que se confere é a nota inteira, não a linha solta.
CREATE TABLE IF NOT EXISTS fabrica_entradas (
  id SERIAL PRIMARY KEY,
  fornecedor_id INTEGER REFERENCES fabrica_fornecedores(id) ON DELETE SET NULL,
  -- o fornecedor pode não estar cadastrado ainda; o nome escrito basta pra
  -- não travar o lançamento na hora que a mercadoria chega
  fornecedor_nome TEXT,
  documento TEXT,
  data DATE NOT NULL DEFAULT CURRENT_DATE,
  observacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fabrica_entrada_itens (
  id SERIAL PRIMARY KEY,
  entrada_id INTEGER NOT NULL REFERENCES fabrica_entradas(id) ON DELETE CASCADE,
  produto_id INTEGER NOT NULL REFERENCES fabrica_produtos(id) ON DELETE RESTRICT,
  quantidade NUMERIC(14,3) NOT NULL CHECK (quantidade > 0),
  -- custo desta compra. Fica gravado na linha em vez de só atualizar o
  -- cadastro: preço de fornecedor muda, e depois ninguém lembra por quanto
  -- entrou o lote de agosto
  custo_unitario NUMERIC(14,4) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS fabrica_entrada_itens_produto
  ON fabrica_entrada_itens (produto_id);
CREATE INDEX IF NOT EXISTS fabrica_entradas_data ON fabrica_entradas (data);

-- documento repetido do mesmo fornecedor é a mesma nota lançada duas vezes
CREATE UNIQUE INDEX IF NOT EXISTS fabrica_entradas_doc
  ON fabrica_entradas (COALESCE(fornecedor_nome, ''), documento)
  WHERE documento IS NOT NULL AND documento <> '';

-- Token OAuth do Bling. Uma linha só (id = 1): é uma conta de ERP, não uma
-- por loja como no Mercado Livre.
--
-- O access_token dura poucas horas e o refresh_token trinta dias. Guardar os
-- dois no banco em vez de memória é o que faz a integração sobreviver a
-- deploy — o processo reinicia toda vez que sobe código.
CREATE TABLE IF NOT EXISTS fabrica_bling_token (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expira_em TIMESTAMPTZ NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Cliente externo que é gente, não empresa.
--
-- Bruna Letícia, Hudson Moraes Ramos e Maiky Mendes apareciam na tela como
-- "cadastro incompleto: falta CNPJ" — e nunca vão ter um. A régua de NFe
-- cobrava documento de empresa de quem tem CPF, e quatro linhas ficavam
-- vermelhas pra sempre sem nada de errado.
--
-- Marcado assim, a coluna cnpj guarda o CPF e a inscrição estadual deixa de
-- fazer sentido. No Bling o contato entra como tipo F, não J.
ALTER TABLE fabrica_clientes ADD COLUMN IF NOT EXISTS pessoa_fisica BOOLEAN NOT NULL DEFAULT FALSE;

-- Consumo próprio: a fábrica usa o que também vende.
--
-- Saco de lixo, fita, stretch e caixa saem por duas portas — venda pra loja e
-- uso na expedição. A venda vira receita e custo pelo item do pedido; o uso
-- interno saía só pelo ajuste de estoque, que guarda quantidade e motivo e mais
-- nada. O saldo baixava e o custo sumia: consumir R$ 5.000 de saco deixava o
-- lucro do mês R$ 5.000 maior do que foi.
--
-- `consumo` marca o ajuste que é uso próprio. `custo_unitario` é gravado no
-- momento, não recalculado depois — mesma regra do item do pedido: o que
-- aconteceu é um fato, e o custo de hoje não pode mudar o resultado de março.
ALTER TABLE fabrica_produto_ajustes ADD COLUMN IF NOT EXISTS consumo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE fabrica_produto_ajustes ADD COLUMN IF NOT EXISTS custo_unitario NUMERIC(12, 4);

-- O fechamento semanal de cobrança, como evento.
--
-- Terça a segunda, recebendo na terça — mas não travado no calendário: feriado,
-- falta da funcionária ou atraso empurram o dia, e o ciclo tem que acompanhar
-- em vez de brigar. Por isso é um registro com período escolhido, não uma
-- semana calculada.
--
-- As linhas ficam CONGELADAS no fechamento. Se o PIX chegar depois, o ciclo
-- passado não pode mudar sozinho: o número que foi mandado pra loja tem que
-- continuar batendo com o que o sistema mostra. Mesma regra do custo do item do
-- pedido — o que aconteceu é um fato.
CREATE TABLE IF NOT EXISTS fabrica_fechamentos (
  id SERIAL PRIMARY KEY,
  de DATE NOT NULL,
  ate DATE NOT NULL,
  observacao TEXT,
  fechado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fabrica_fechamentos_ate ON fabrica_fechamentos (ate DESC);

-- Uma linha por quem paga, não por quem compra: a Truck 4 recebe a conta das
-- quatro, a Catedral Ferramentas das três dela.
CREATE TABLE IF NOT EXISTS fabrica_fechamento_linhas (
  id SERIAL PRIMARY KEY,
  fechamento_id INTEGER NOT NULL REFERENCES fabrica_fechamentos(id) ON DELETE CASCADE,
  cliente_id INTEGER NOT NULL REFERENCES fabrica_clientes(id) ON DELETE RESTRICT,
  -- o saldo que a loja devia no dia: o que sobrou do ciclo anterior mais o que
  -- ela comprou desde então
  previsto NUMERIC(12, 2) NOT NULL DEFAULT 0,
  recebido NUMERIC(12, 2) NOT NULL DEFAULT 0,
  -- antecipação e a bonificação de 3,5%: a loja paga menos e não fica devendo
  desconto NUMERIC(12, 2) NOT NULL DEFAULT 0,
  em_aberto NUMERIC(12, 2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fabrica_fechamento_linhas_fech
  ON fabrica_fechamento_linhas (fechamento_id);

-- Entra na cobrança semanal, ou compra de vez em quando e paga na hora.
--
-- São perguntas diferentes de "está ativo". A Bruna e o Maiky compram esporádico
-- e não fazem parte do ciclo de terça; o Hudson compra sempre e entra. Usar
-- `ativo` pra isso mentiria: eles não pararam de comprar, e um dia alguém leria
-- "inativo" como "sumiu" e apagaria o cadastro.
--
-- Quem fica de fora não some: o saldo dele sai num bloco separado do fechamento,
-- com nome e valor. Dívida que desaparece calada é o pior tipo.
ALTER TABLE fabrica_clientes ADD COLUMN IF NOT EXISTS na_cobranca BOOLEAN NOT NULL DEFAULT TRUE;

-- Antecipacao: a loja mandou dinheiro antes de comprar.
--
-- Nao e um lancamento novo — o PIX ja esta em fabrica_pagamentos, com e2e do
-- banco. Criar um credito separado contaria o mesmo dinheiro duas vezes. O que
-- falta e so dizer QUE TIPO de dinheiro e: na planilha do Hudson a antecipacao
-- aparece na coluna DESCONTOS, nao em RECEBIDO. Mesmo valor, coluna diferente.
--
-- Quem separa os dois e o proprio extrato: o Sicoob escreve "Adiantamento
-- fabrica" na descricao do PIX, e "Fabrica semanal" no pagamento do ciclo.
ALTER TABLE fabrica_pagamentos ADD COLUMN IF NOT EXISTS antecipacao BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE fabrica_pagamentos
   SET antecipacao = TRUE
 WHERE NOT antecipacao AND observacao ILIKE '%adiantament%';

-- Ate quando o pai paga por esta loja.
--
-- Ate agosto a cobranca subia inteira pro pai: a Inga Collors comprava e a
-- Catedral Impermeabilizantes pagava. As compras sempre estiveram no nome de
-- quem comprou — o que subia era so a cobranca.
--
-- NULL = o pai paga sempre, que e como funciona hoje. Com data, a conta se
-- parte no dia seguinte: o que a loja comprou ate ali continua com o pai, e o
-- que vier depois e cobrado dela mesma. Sem isso, virar a chave reescreveria
-- agosto — a divida antiga pularia de dono e as duas tabelas parariam de bater.
ALTER TABLE fabrica_clientes ADD COLUMN IF NOT EXISTS cobranca_pai_ate DATE;

-- Resultado da sincronizacao com o Bling.
--
-- Ele vivia so na memoria do processo, e todo deploy reiniciava o backend e
-- apagava o job. Na pratica: quem rodava um sync e demorava pra olhar perdia a
-- lista de SKU faltando e de cliente nao reconhecido — que e justamente o
-- aviso que faz a venda entrar ou ficar de fora.
--
-- Em 04/09/2026 foram seis deploys num dia, e o resultado do sync que trouxe
-- R$ 153.285,02 sumiu antes de eu conferir.
CREATE TABLE IF NOT EXISTS fabrica_sincronizacoes (
  id TEXT PRIMARY KEY,
  de DATE NOT NULL,
  ate DATE NOT NULL,
  estado TEXT NOT NULL,
  feitos INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  iniciado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  terminado_em TIMESTAMPTZ,
  resultado JSONB,
  erro TEXT
);

CREATE INDEX IF NOT EXISTS fabrica_sincronizacoes_inicio
  ON fabrica_sincronizacoes (iniciado_em DESC);

-- Módulo "Discrepâncias": qualquer usuário cola o link de um anúncio de uma
-- das nossas lojas com preço fora do combinado entre o grupo. loja_id é
-- descoberto sozinho a partir do link (achando qual loja é dona do anúncio
-- no Mercado Livre), não escolhido a mão — ver discrepanciasService.ts.
CREATE TABLE IF NOT EXISTS discrepancias (
  id SERIAL PRIMARY KEY,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL,
  link TEXT NOT NULL,
  mlb TEXT NOT NULL,
  sku TEXT,
  titulo TEXT,
  preco NUMERIC(12, 2),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_discrepancias_loja ON discrepancias (loja_id);
CREATE INDEX IF NOT EXISTS idx_discrepancias_usuario ON discrepancias (usuario_id);

-- Resposta livre de quem representa a loja apontada — sem dono, qualquer
-- usuário pode escrever/editar (mesmo espírito aberto do módulo inteiro).
ALTER TABLE discrepancias ADD COLUMN IF NOT EXISTS resposta TEXT;

-- Diferente de todo outro módulo, "Discrepâncias" nasce liberado pra geral —
-- concede a permissão pra todo usuário já existente de uma vez (idempotente
-- via ON CONFLICT). Usuário novo daqui pra frente passa pelo checkbox normal
-- da tela de Usuários, igual qualquer outro módulo.
INSERT INTO usuarios_permissoes (usuario_id, modulo)
SELECT id, 'discrepancias' FROM usuarios
ON CONFLICT DO NOTHING;

-- Histórico de MLBs já corrigidos: toda exclusão em "discrepancias" grava
-- uma cópia aqui antes de apagar (ver excluirDiscrepancia,
-- discrepanciasService.ts) — na prática, quem exclui já resolveu o preço na
-- loja, não fica reabrindo o caso depois. Existe só pra consulta ("esse MLB
-- já foi corrigido?"), sem nenhuma ação disponível em cima dela.
CREATE TABLE IF NOT EXISTS discrepancias_corrigidas (
  id SERIAL PRIMARY KEY,
  mlb TEXT NOT NULL,
  sku TEXT,
  titulo TEXT,
  link TEXT NOT NULL,
  loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL,
  preco NUMERIC(12, 2),
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  corrigido_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_discrepancias_corrigidas_mlb ON discrepancias_corrigidas (mlb);

-- Chat interno 1 a 1 entre usuários do painel. Sem conceito de grupo/canal
-- de propósito (escopo combinado com o dono: só DM pra começar).
CREATE TABLE IF NOT EXISTS mensagens (
  id SERIAL PRIMARY KEY,
  remetente_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  destinatario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  texto TEXT NOT NULL,
  lida BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mensagens_remetente ON mensagens (remetente_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_mensagens_destinatario ON mensagens (destinatario_id, criado_em);
-- Contagem de não lidas é sempre "minhas, não lidas" — índice parcial cobre
-- exatamente essa consulta sem escanear mensagem já lida ou enviada por mim.
CREATE INDEX IF NOT EXISTS idx_mensagens_nao_lidas ON mensagens (destinatario_id) WHERE lida = false;

-- Mesmo espírito de Discrepâncias: mensagem só é útil se TODO mundo consegue
-- ver (senão dá pra mandar pra alguém que nunca vai enxergar a conversa) —
-- libera pra geral de uma vez, sem depender do checkbox manual por usuário.
INSERT INTO usuarios_permissoes (usuario_id, modulo)
SELECT id, 'mensagens' FROM usuarios
ON CONFLICT DO NOTHING;

-- Pedido do Bling cujo estoque já foi lançado.
--
-- É daí que sai o CMV do DRE do Bling: a saída de estoque com origem num
-- pedido. Lançar duas vezes DOBRA o CMV do mês e nada avisa — o Bling aceita a
-- segunda saída como se fosse outra venda, e o relatório fica com o custo
-- inflado sem nenhum erro visível. Esta tabela é o que impede.
--
-- `estornado_em` preenchido significa que voltou atrás: o pedido pode ser
-- lançado de novo.
CREATE TABLE IF NOT EXISTS fabrica_bling_estoque_pedido (
  bling_pedido_id BIGINT PRIMARY KEY,
  numero TEXT,
  data DATE,
  itens INTEGER,
  lancado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  estornado_em TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_fabrica_bling_estoque_pedido_data
  ON fabrica_bling_estoque_pedido (data DESC);

-- Módulo Agenda: tarefas recorrentes de cadência fixa (não desliza com
-- atraso — ver agendaOcorrencias.ts). Sem dono exclusivo: qualquer usuário
-- com acesso ao módulo pode criar/editar/excluir qualquer tarefa.
CREATE TABLE IF NOT EXISTS agenda_tarefas (
  id SERIAL PRIMARY KEY,
  titulo TEXT NOT NULL,
  descricao TEXT,
  intervalo_dias INTEGER NOT NULL CHECK (intervalo_dias > 0),
  data_inicio DATE NOT NULL,
  -- NULL = "qualquer um" (não atribuída a uma pessoa específica).
  atribuido_a_usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_por_usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  ativo BOOLEAN NOT NULL DEFAULT true,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agenda_tarefas_ativo ON agenda_tarefas (ativo);

-- Log de "feito" por ocorrência específica (data_ocorrencia = uma das datas
-- geradas pela cadência fixa de uma tarefa, ver agendaOcorrencias.ts). Não
-- pré-gera linhas futuras — a existência de uma linha aqui é o próprio
-- "concluído": marcar = upsert, desmarcar = delete.
CREATE TABLE IF NOT EXISTS agenda_ocorrencias (
  id SERIAL PRIMARY KEY,
  tarefa_id INTEGER NOT NULL REFERENCES agenda_tarefas(id) ON DELETE CASCADE,
  data_ocorrencia DATE NOT NULL,
  concluido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  concluido_por_usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  UNIQUE (tarefa_id, data_ocorrencia)
);
CREATE INDEX IF NOT EXISTS idx_agenda_ocorrencias_tarefa_data ON agenda_ocorrencias (tarefa_id, data_ocorrencia);

-- Tag opcional de loja pra organizar as tarefas (ex.: "checar estoque" de uma
-- loja específica) — NULL = tarefa geral, sem loja específica.
ALTER TABLE agenda_tarefas ADD COLUMN IF NOT EXISTS loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL;

-- Quando true, a tarefa é o aviso de "vai vencer a promoção da loja" — em
-- vez de texto fixo, a Agenda calcula ao vivo (com cache) quantos dias
-- faltam pra campanha própria da loja vencer, e pinta o card por urgência
-- (verde/laranja/vermelho) em vez do feita/atrasada normal. Exige loja_id.
ALTER TABLE agenda_tarefas ADD COLUMN IF NOT EXISTS expira_com_promocao BOOLEAN NOT NULL DEFAULT false;

-- Feed da aba "Relatório" — Brunão (ou quem tiver acesso à Agenda) registra
-- um SKU criado + o link do anúncio, opcionalmente marcado com a loja.
-- Mesma convenção de agenda_tarefas: sem dono exclusivo, qualquer usuário
-- com acesso ao módulo pode excluir qualquer entrada.
CREATE TABLE IF NOT EXISTS agenda_relatorios (
  id SERIAL PRIMARY KEY,
  texto TEXT NOT NULL,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agenda_relatorios_criado_em ON agenda_relatorios (criado_em DESC);

-- Campos estruturados pedidos depois de ver o feed livre em uso: SKU e link
-- do anúncio viram campos próprios (mais fácil de escanear que texto solto),
-- e a loja vira uma tag opcional igual à de agenda_tarefas. "texto" continua
-- existindo pra observação livre opcional (deixa de ser a informação
-- principal, mas não some — entradas antigas do feed livre continuam
-- legíveis com sku/link em branco).
ALTER TABLE agenda_relatorios ALTER COLUMN texto DROP NOT NULL;
ALTER TABLE agenda_relatorios ADD COLUMN IF NOT EXISTS sku TEXT;
ALTER TABLE agenda_relatorios ADD COLUMN IF NOT EXISTS link TEXT;
ALTER TABLE agenda_relatorios ADD COLUMN IF NOT EXISTS loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL;

-- Espelho das contas a pagar do Bling.
--
-- O Bling passa a ser o ponto de partida: a funcionária lança a partir da nota
-- e o site espelha. `bling_id` é o que torna o espelho repetível — sem ele,
-- rodar duas vezes duplicaria tudo, porque nao existe outra chave estavel
-- (valor+vencimento repete: dois REVGOLD de 28.360,00 no mesmo 27/09).
--
-- UNIQUE e nao NOT NULL de proposito: conta que nasce no site (provisao, ou o
-- que veio do extrato antes do Bling ter o titulo) fica com NULL e o espelho
-- nao a toca. Em Postgres, varios NULL convivem sob UNIQUE.
ALTER TABLE fabrica_contas ADD COLUMN IF NOT EXISTS bling_id BIGINT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_fabrica_contas_bling_id
  ON fabrica_contas (bling_id) WHERE bling_id IS NOT NULL;

-- Quadro de tarefas compartilhado da Agenda (um só, pra dono e funcionário).
-- Colunas são personalizáveis; sem dono por card (qualquer usuário com acesso
-- ao módulo move, edita e exclui qualquer card).
CREATE TABLE IF NOT EXISTS agenda_quadro_colunas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  ordem INTEGER NOT NULL DEFAULT 0,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agenda_quadro_cards (
  id SERIAL PRIMARY KEY,
  coluna_id INTEGER NOT NULL REFERENCES agenda_quadro_colunas(id) ON DELETE CASCADE,
  titulo TEXT NOT NULL,
  descricao TEXT,
  atribuido_a_usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL,
  ordem INTEGER NOT NULL DEFAULT 0,
  criado_por_usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agenda_quadro_cards_coluna ON agenda_quadro_cards (coluna_id, ordem);
-- Check de "concluído" direto no card, independente da coluna em que ele
-- está — o quadro tem colunas personalizadas (nem sempre existe uma
-- "Feito"), então marcar concluído não pode depender de mover o card.
ALTER TABLE agenda_quadro_cards ADD COLUMN IF NOT EXISTS concluido BOOLEAN NOT NULL DEFAULT false;
-- Grau de urgência do card: 'baixa' | 'media' | 'alta'. Não é enum do
-- Postgres de propósito — mudar as opções não exigiria migração de tipo.
ALTER TABLE agenda_quadro_cards ADD COLUMN IF NOT EXISTS urgencia TEXT NOT NULL DEFAULT 'media';

-- Anexos dos cards do quadro. O arquivo mora no banco (mesma convenção de
-- fabrica_conta_anexos: o deploy reconstrói o container, disco sumiria).
-- `capa` marca a imagem usada como foto de capa do card (no máximo uma).
CREATE TABLE IF NOT EXISTS agenda_quadro_anexos (
  id SERIAL PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES agenda_quadro_cards(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL,
  tamanho INTEGER NOT NULL,
  conteudo BYTEA NOT NULL,
  capa BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agenda_quadro_anexos_card ON agenda_quadro_anexos (card_id);

-- Criação de campanha roda em segundo plano: a linha nasce com o progresso
-- zerado e vai sendo atualizada item a item (ver processarItensCampanha).
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS processamento TEXT NOT NULL DEFAULT 'concluido';
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS itens_total INTEGER NOT NULL DEFAULT 0;
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS itens_processados INTEGER NOT NULL DEFAULT 0;
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS itens_ok INTEGER NOT NULL DEFAULT 0;
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS falhas_itens JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS erro_processamento TEXT;
-- Última falha da RENOVAÇÃO AUTOMÁTICA desta campanha (antes só ia pro log do
-- servidor e ninguém via). Aparece no card da campanha na tela de Promoções.
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS erro_renovacao TEXT;
ALTER TABLE promocoes_campanhas ADD COLUMN IF NOT EXISTS renovacao_tentada_em TIMESTAMPTZ;
-- Fila do que ainda falta processar em cada campanha. A lista de anúncios
-- vivia só na memória do servidor: um deploy no meio da criação perdia tudo
-- que ainda não tinha entrado, e a renovação seguinte copiava só o que entrou.
-- Cada item sai daqui assim que é processado (tenha entrado ou não).
CREATE TABLE IF NOT EXISTS promocoes_itens_pendentes (
  campanha_id INTEGER NOT NULL REFERENCES promocoes_campanhas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  percentual NUMERIC(9, 4) NOT NULL,
  falhas_seguidas INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campanha_id, item_id)
);
-- Percentual com que o item entrou. Antes a renovação refazia a conta a partir
-- dos dois preços arredondados, e "10%" voltava como 9,9999 (recusado pelo
-- piso). Nulo nos registros antigos, que continuam usando a conta.
ALTER TABLE promocoes_itens ADD COLUMN IF NOT EXISTS percentual NUMERIC(9, 4);
-- Preço promocional EXATO que o item tinha na campanha anterior. A renovação
-- repete esse preço (regra do dono, 21/12/2026) em vez de refazer a conta pelo
-- percentual sobre o preço cheio de agora, que mudava o preço sempre que o cheio
-- mudava. Nulo nos itens que entraram antes disso: esses seguem pelo percentual.
ALTER TABLE promocoes_itens_pendentes ADD COLUMN IF NOT EXISTS preco_alvo NUMERIC(12, 2);

-- Mural de avisos da Agenda: recados curtos entre os usuários com acesso.
CREATE TABLE IF NOT EXISTS agenda_avisos (
  id SERIAL PRIMARY KEY,
  texto TEXT NOT NULL,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agenda_avisos_criado_em ON agenda_avisos (criado_em DESC);

-- Marca "até onde" cada usuário já viu o mural — não existe lido/não lido
-- por aviso individual, só esse marcador por usuário, usado pra badge de
-- não vistos. Sem linha = usuário nunca abriu o mural; a consulta trata
-- esse caso como "visto agora" (ver contarAvisosNaoVistos), pra não jogar
-- todo o histórico como não visto na primeira vez que alguém abre a tela.
CREATE TABLE IF NOT EXISTS agenda_mural_visto (
  usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  ultimo_visto TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Agenda, aba "Anúncios por conta": lista escrita à mão dos anúncios e em
-- quais contas cada um já foi feito. Uma linha em "_feitos" = ticado; sem
-- linha = ainda falta. Quais contas viram coluna na tela está em
-- CONTAS_DOS_ANUNCIOS (agendaAnunciosService.ts), não aqui.
CREATE TABLE IF NOT EXISTS agenda_anuncios_contas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  observacao TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agenda_anuncios_contas_feitos (
  anuncio_id INTEGER NOT NULL REFERENCES agenda_anuncios_contas(id) ON DELETE CASCADE,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  feito_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (anuncio_id, loja_id)
);

-- Metas de margem pós Ads por loja do Controle de Ads (pessoal). Sem linha =
-- usa o padrão de adsPainelService.ts (motor a partir de 10%, atenção a partir de 0%).
CREATE TABLE IF NOT EXISTS controle_ads_metas (
  loja_id INTEGER PRIMARY KEY REFERENCES lojas(id) ON DELETE CASCADE,
  motor_minimo NUMERIC(6,2) NOT NULL,
  atencao_minimo NUMERIC(6,2) NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Plano de ação por IA do Controle de Ads (custo real de Opus por chamada).
-- Cada linha é uma geração: serve pra limitar a 1 por semana por usuário
-- (semana de segunda a domingo, dia no fuso de Maringá) e guarda o plano pra
-- ele rever depois sem gastar de novo. plano fica NULL enquanto a IA ainda
-- está gerando (reserva a vaga) e a linha some se a geração falhar.
CREATE TABLE IF NOT EXISTS controle_ads_planos (
  id SERIAL PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  dia DATE NOT NULL,
  periodo_inicio DATE NOT NULL,
  periodo_fim DATE NOT NULL,
  loja_id INTEGER,
  plano JSONB,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_controle_ads_planos_usuario_dia ON controle_ads_planos (usuario_id, dia);

-- Histórico da sincronização automática de vendas (6h de Maringá).
--
-- Antes o resultado vivia só em memória: todo deploy zerava, e a tela voltava a
-- dizer "nunca rodou" mesmo tendo rodado. Pior, não dava pra saber que um dia
-- tinha passado em branco — e o dia passa em branco sempre que o backend
-- reinicia depois das 6h, porque o agendamento pula pra manhã seguinte.
--
-- `dia` é o dia de Maringá que a rodada cobriu (o `ate` da janela), não o
-- relógio do servidor: às 6h de Brasília um servidor em UTC já virou o dia.
CREATE TABLE IF NOT EXISTS fabrica_sinc_automatica (
  id BIGSERIAL PRIMARY KEY,
  dia DATE NOT NULL,
  origem TEXT NOT NULL DEFAULT 'relogio',
  iniciado_em TIMESTAMPTZ NOT NULL,
  terminado_em TIMESTAMPTZ,
  resultado JSONB,
  erro TEXT
);

CREATE INDEX IF NOT EXISTS fabrica_sinc_automatica_dia
  ON fabrica_sinc_automatica (dia DESC, id DESC);

-- Jogo da Semana: mini-game leve (Flappy Ninja) pra brincadeira interna do
-- time, com ranking semanal. Cada tentativa vira uma linha; o limite de "2
-- por dia" é aplicado no service (jogoService.ts), contando as linhas do dia
-- de hoje; o ranking pega a maior da semana (mesma semanaDe de agendaOcorrencias.ts). `dia` é
-- calculado em JS via dataISOBR(new Date()) antes do INSERT — não usa
-- CURRENT_DATE do Postgres, que seguiria o fuso do servidor, não o de
-- Maringá (mesmo gotcha de fuso já documentado no resto do projeto).
CREATE TABLE IF NOT EXISTS jogo_tentativas (
  id SERIAL PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  pontuacao INTEGER NOT NULL,
  dia DATE NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_jogo_tentativas_usuario_dia ON jogo_tentativas (usuario_id, dia);
CREATE INDEX IF NOT EXISTS idx_jogo_tentativas_dia ON jogo_tentativas (dia);

-- Pauta de reuniao: qualquer gestor sugere um assunto (opcionalmente ligado a
-- uma loja/area), outros podem apoiar (upvote) pra sinalizar que tambem
-- importa pra eles. O diretor (usuario admin) seleciona o que entra na pauta
-- de uma data de reuniao especifica e, depois da reuniao, marca como
-- discutido registrando a decisao — a pauta vira ata por tabela. `adiado` e
-- usado quando um item selecionado nao coube na reuniao e volta pra fila.
CREATE TABLE IF NOT EXISTS pauta_itens (
  id SERIAL PRIMARY KEY,
  titulo TEXT NOT NULL,
  descricao TEXT,
  loja_id INTEGER REFERENCES lojas(id) ON DELETE SET NULL,
  area TEXT,
  status TEXT NOT NULL DEFAULT 'sugerido' CHECK (status IN ('sugerido', 'selecionado', 'discutido', 'adiado')),
  reuniao_data DATE,
  decisao TEXT,
  criado_por INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pauta_itens_status ON pauta_itens (status);
CREATE INDEX IF NOT EXISTS idx_pauta_itens_reuniao_data ON pauta_itens (reuniao_data);

CREATE TABLE IF NOT EXISTS pauta_apoios (
  id SERIAL PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES pauta_itens(id) ON DELETE CASCADE,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (item_id, usuario_id)
);

-- Repricing automático (robô de preço da disputa de catálogo). O painel
-- espelha aqui o estado de cada anúncio ativo (preço, disputa, custos, margem
-- e o preço mínimo que ainda respeita a margem mínima do dono); nos anúncios
-- com o robô ligado, ele ajusta o preço entre esse mínimo e o máximo.
CREATE TABLE IF NOT EXISTS repricing_config (
  loja_id INTEGER PRIMARY KEY REFERENCES lojas(id) ON DELETE CASCADE,
  margem_minima_percentual NUMERIC(6, 2) NOT NULL DEFAULT 10,
  -- Chave geral: pausado, o robô não muda preço de nenhum anúncio da loja
  -- (os "ligados" continuam marcados, só ficam parados).
  robo_pausado BOOLEAN NOT NULL DEFAULT false,
  -- Ligado, o robô entra sozinho nas promoções do Mercado Livre (as de
  -- promocoes_oportunidades) cuja margem fica igual ou acima da mínima.
  promocoes_automaticas BOOLEAN NOT NULL DEFAULT false,
  ultima_sincronizacao TIMESTAMPTZ,
  ultimo_erro TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS repricing_itens (
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  -- false = saiu da lista de anúncios ativos. A linha fica (em vez de ser
  -- apagada) quando guarda decisão do dono, pra margem mínima/preço máximo
  -- não sumirem só porque o anúncio pausou por falta de estoque.
  ativo BOOLEAN NOT NULL DEFAULT true,
  titulo TEXT NOT NULL,
  thumbnail TEXT,
  permalink TEXT,
  sku TEXT,
  catalogo BOOLEAN NOT NULL DEFAULT false,
  catalog_product_id TEXT,
  preco_atual NUMERIC(12, 2) NOT NULL,
  em_promocao BOOLEAN NOT NULL DEFAULT false,
  catalogo_status TEXT,
  price_to_win NUMERIC(12, 2),
  vencedor_preco NUMERIC(12, 2),
  catalogo_motivos TEXT,
  custo_unitario NUMERIC(12, 2),
  taxa_ml NUMERIC(12, 2),
  frete_estimado NUMERIC(12, 2),
  -- Preço em que taxa e frete foram consultados: enquanto o preço não muda (e
  -- a consulta tem menos de 24h) a sincronização reaproveita em vez de gastar
  -- duas chamadas por anúncio a cada rodada.
  custos_preco_ref NUMERIC(12, 2),
  custos_atualizados_em TIMESTAMPTZ,
  margem_valor NUMERIC(12, 2),
  margem_percentual NUMERIC(7, 2),
  preco_piso NUMERIC(12, 2),
  -- Resumo das entradas do cálculo do piso: só recalcula quando alguma muda.
  piso_chave TEXT,
  -- true = o anúncio tem a automatização de preços NATIVA do Mercado Livre
  -- ligada (criada pelo dono direto no ML). Nesses o ML recusa mudança de
  -- preço por API, então o robô fica de fora.
  automacao_ml BOOLEAN NOT NULL DEFAULT false,
  -- Daqui pra baixo são colunas do dono e do robô: a sincronização nunca as
  -- sobrescreve (ver gravarLinha em repricingService.ts).
  -- NULL = usa a margem mínima padrão da loja (repricing_config).
  margem_minima_percentual NUMERIC(6, 2),
  preco_maximo NUMERIC(12, 2),
  robo_ligado BOOLEAN NOT NULL DEFAULT false,
  -- Última decisão do robô em texto ("baixou pra ganhar", "manteve porque…").
  ultima_acao TEXT,
  ultima_acao_em TIMESTAMPTZ,
  -- Última tentativa diária de subir o preço de um anúncio que está ganhando.
  sondagem_em TIMESTAMPTZ,
  -- Erro da última tentativa de mudar o preço (ex.: recusa do ML).
  aviso TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loja_id, item_id)
);

CREATE TABLE IF NOT EXISTS repricing_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  -- preco | robo_ligado | robo_desligado | promocao_entrou
  tipo TEXT NOT NULL,
  -- Só pra tipo = preco: 'robo' (mudança feita pelo robô) ou 'externo'
  -- (preço mudou por fora: manual, promoção, outra ferramenta).
  origem TEXT,
  preco_anterior NUMERIC(12, 2),
  preco_novo NUMERIC(12, 2),
  margem_percentual NUMERIC(7, 2),
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_repricing_historico_loja ON repricing_historico (loja_id, criado_em DESC);

-- Taxa média de comissão de afiliado (AMS) por loja/anúncio da Shopee, calculada
-- em segundo plano sobre pedidos já liberados e usada pra ESTIMAR o afiliado
-- dos pedidos recentes (ver shopeeAfiliadoEstimativaService). Fica no banco pra
-- sobreviver a reinício/deploy — só em memória, ficava vazia depois de cada um.
CREATE TABLE IF NOT EXISTS shopee_afiliado_taxas (
  loja_id INTEGER PRIMARY KEY REFERENCES lojas(id) ON DELETE CASCADE,
  geral NUMERIC(8,6) NOT NULL DEFAULT 0,
  itens JSONB NOT NULL DEFAULT '{}'::jsonb,
  pedidos_amostra INTEGER NOT NULL DEFAULT 0,
  calculado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Curva ABC: vendas do Mercado Livre agregadas por dia, anúncio e SKU. É uma
-- cópia local do que o Financeiro calcula ao vivo — a tela da Curva ABC cruza
-- meses de venda de todas as lojas a cada filtro, e buscar isso no Mercado
-- Livre na hora levaria minutos. Preenchida em segundo plano (ver
-- curvaAbcService.ts); os dias recentes são regravados a cada rodada porque
-- venda cancela e o frete de um envio novo demora a fechar.
CREATE TABLE IF NOT EXISTS curva_abc_vendas_dia (
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  dia DATE NOT NULL,
  item_id TEXT NOT NULL,
  -- SKU normalizado (sem acento, maiúsculas); '' quando a venda não tem SKU.
  sku TEXT NOT NULL DEFAULT '',
  unidades INTEGER NOT NULL,
  vendas INTEGER NOT NULL,
  faturamento NUMERIC(14, 2) NOT NULL,
  -- Margem só das vendas com custo cadastrado, e o faturamento dessas mesmas
  -- vendas — a margem em % tem que dividir pelo faturamento que tem custo, não
  -- pelo total, senão venda sem custo derruba a porcentagem.
  margem NUMERIC(14, 2) NOT NULL DEFAULT 0,
  faturamento_com_custo NUMERIC(14, 2) NOT NULL DEFAULT 0,
  PRIMARY KEY (loja_id, dia, item_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_curva_abc_vendas_dia ON curva_abc_vendas_dia (dia);

CREATE TABLE IF NOT EXISTS curva_abc_itens (
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT NOT NULL,
  thumbnail TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loja_id, item_id)
);
-- Código da família do anúncio no Mercado Livre (family_id): no modelo em que
-- cada cor é um MLB separado, é o que liga todas as cores do mesmo produto.
-- TEXT de propósito — o número tem 16 dígitos, no limite em que o JavaScript
-- começa a arredondar inteiro. familia_verificada separa "ainda não consultei"
-- de "consultei e o anúncio não tem família".
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS familia_id TEXT;
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS familia_verificada BOOLEAN NOT NULL DEFAULT false;
-- Retrato do anúncio, refeito a cada rodada (3h): preço de agora, preço cheio
-- quando está com preço promocional, e status. em_promocao NULL = ainda não
-- consultado (diferente de false, "consultei e não está em promoção").
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS em_promocao BOOLEAN;
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS preco NUMERIC(12, 2);
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS preco_cheio NUMERIC(12, 2);
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS status_anuncio TEXT;
ALTER TABLE curva_abc_itens ADD COLUMN IF NOT EXISTS estado_em TIMESTAMPTZ;

-- Dias já lidos de cada loja, inclusive os sem nenhuma venda — sem isso não dá
-- pra distinguir "dia sem venda" de "dia que ainda não foi buscado".
CREATE TABLE IF NOT EXISTS curva_abc_dias_lidos (
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  dia DATE NOT NULL,
  lido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loja_id, dia)
);

-- Coisas que precisam rodar UMA vez só, num arquivo que é reaplicado inteiro a
-- cada deploy: a chave aqui marca o que já foi feito.
CREATE TABLE IF NOT EXISTS curva_abc_marcos (
  chave TEXT PRIMARY KEY,
  feito_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 30/11/2026: a planilha de custos mudou (SKU MASTER -> "Tabela de Preços").
-- A margem da Curva ABC fica gravada por dia, então o histórico inteiro estava
-- calculado com o custo antigo. Esquecer os dias lidos faz o servidor reler
-- tudo, do mais recente pro mais antigo, já com o custo novo; enquanto relê, a
-- tela avisa que o histórico está carregando.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM curva_abc_marcos WHERE chave = 'custos-tabela-de-precos-2026-11-30') THEN
    DELETE FROM curva_abc_dias_lidos;
    INSERT INTO curva_abc_marcos (chave) VALUES ('custos-tabela-de-precos-2026-11-30');
  END IF;
END $$;

-- Trocas de SKU feitas pela tela "Editar anúncio" (API oficial do Mercado
-- Livre). Guarda o SKU antigo pra dar pra desfazer e saber quem trocou.
CREATE TABLE IF NOT EXISTS anuncio_sku_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  variacao_id BIGINT,
  sku_antigo TEXT,
  sku_novo TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Mudanças de estoque feitas pela aba Estoque do "Editar anúncio"
-- (editarEstoqueService.ts). Uma linha por anúncio, ou por cor quando as cores
-- ficam dentro do anúncio (variacao_id preenchido). estoque_pedido é o que a
-- pessoa pediu; estoque_depois é o que o Mercado Livre mostrou na releitura.
-- resultado: mudou | nao_mudou | recusado. lote_id junta o que foi gravado na
-- mesma operação.
CREATE TABLE IF NOT EXISTS anuncio_estoque_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  variacao_id BIGINT,
  nome TEXT,
  sku TEXT,
  estoque_antes INTEGER NOT NULL,
  estoque_pedido INTEGER NOT NULL,
  estoque_depois INTEGER,
  resultado TEXT NOT NULL,
  erro TEXT,
  lote_id TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Cores (variações) tiradas de dentro de um anúncio pela aba SKU do "Editar
-- anúncio" (editarVariacoesService.ts). "retrato" é a variação inteira como o
-- Mercado Livre devolveu, gravada ANTES do pedido: tirar não tem volta (a cor
-- posta de novo nasce com outro id). resultado: pedido | tirada | recusado |
-- nao_saiu. Também guarda as cores ADICIONADAS ("Adicionar cor"): aí retrato
-- é a cor como foi pedida e resultado: adicionar | adicionada | recusado |
-- nao_entrou (variacao_id fica 0 até o Mercado Livre devolver o id).
CREATE TABLE IF NOT EXISTS anuncio_variacoes_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  variacao_id BIGINT NOT NULL,
  nome TEXT,
  sku TEXT,
  estoque INTEGER,
  vendidas INTEGER,
  retrato JSONB NOT NULL,
  resultado TEXT NOT NULL,
  erro TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trocas de fotos feitas pelo módulo "Editor de fotos" (API oficial do Mercado
-- Livre). "antes" e "depois" guardam as fotos (id e endereço) e, em anúncio
-- com variações, quais fotos cada variação mostrava: é o que a tela usa pra
-- trazer de volta as fotos antigas.
CREATE TABLE IF NOT EXISTS anuncio_fotos_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  antes JSONB NOT NULL,
  depois JSONB NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Central de Promoções: cada anúncio que entrou, teve o preço promocional
-- trocado ou saiu de uma campanha própria pela tela, com quem fez e quando.
CREATE TABLE IF NOT EXISTS promocoes_central_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  promotion_id TEXT NOT NULL,
  campanha_nome TEXT,
  item_id TEXT NOT NULL,
  titulo TEXT,
  acao TEXT NOT NULL,
  preco_cheio NUMERIC(12, 2),
  preco_antes NUMERIC(12, 2),
  preco_depois NUMERIC(12, 2),
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trocas de título, descrição e ficha técnica feitas pelas abas da tela
-- "Editar anúncio" (editarTextosService.ts). Uma linha por anúncio alterado;
-- quando a mesma gravação vai em várias cores de uma família, todas levam o
-- mesmo lote_id. "antes" e "depois": {"texto": ...} em título e descrição,
-- {"campos": [{id, nome, valor}]} na ficha. É daqui que a tela traz o texto
-- antigo de volta.
CREATE TABLE IF NOT EXISTS anuncio_conteudo_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  campo TEXT NOT NULL,
  antes JSONB NOT NULL,
  depois JSONB NOT NULL,
  lote_id TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Anúncios excluídos pela tela "Excluir anúncios". Exclusão no Mercado Livre
-- não tem volta: "retrato" guarda o anúncio inteiro e a descrição de antes.
CREATE TABLE IF NOT EXISTS anuncio_exclusoes (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  sku TEXT,
  preco NUMERIC(12, 2),
  situacao_antes TEXT,
  vendidos INTEGER,
  retrato JSONB NOT NULL,
  resultado TEXT NOT NULL,
  erro TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trocas de preço cheio e retiradas de desconto individual feitas pela aba
-- "Preço" da tela "Editar anúncio" (editarPrecoService.ts). Uma linha por
-- anúncio; as que foram gravadas juntas (lote, ou as cores de uma família)
-- levam o mesmo lote_id. acao: 'preco' (preco_antes/depois = preço cheio) ou
-- 'tirou_desconto' (antes = o que o cliente pagava, depois = o preço cheio).
CREATE TABLE IF NOT EXISTS anuncio_preco_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  acao TEXT NOT NULL,
  preco_antes NUMERIC(12, 2),
  preco_depois NUMERIC(12, 2),
  lote_id TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Revisar anúncios: o que foi resolvido pela tela (reativou depois de conferir o
-- preço, ou repôs o estoque). resultado 'parcial' = o estoque foi reposto mas o
-- anúncio continuou pausado por outro motivo.
CREATE TABLE IF NOT EXISTS anuncio_revisao_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  titulo TEXT,
  acao TEXT NOT NULL,
  detalhe TEXT,
  resultado TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_anuncio_revisao_historico_loja ON anuncio_revisao_historico (loja_id, id DESC);

-- Raio-x das lojas: um retrato por loja e por dia (reputação, vendas, preço
-- contra a tabela, anúncios parados, Ads e a lista do que atacar primeiro).
-- Montado em segundo plano e só lido pela tela; guardar por dia é o que deixa
-- ver se a loja melhorou ou piorou.
CREATE TABLE IF NOT EXISTS raio_x_retratos (
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  dia DATE NOT NULL,
  dados JSONB NOT NULL,
  gerado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loja_id, dia)
);

-- Catálogos: cada anúncio novo criado pela tela numa página de catálogo em que
-- outra loja do grupo já vende. resultado 'criado' ou 'falhou' (com o motivo em
-- detalhe); em 'criado', detalhe guarda os avisos (ex.: não entrou na campanha).
CREATE TABLE IF NOT EXISTS catalogo_entradas (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  catalog_product_id TEXT NOT NULL,
  item_id TEXT,
  titulo TEXT,
  sku TEXT,
  referencia_loja_id INTEGER,
  referencia_item_id TEXT,
  listing_type TEXT,
  preco_cheio NUMERIC(12, 2),
  preco_promocional NUMERIC(12, 2),
  promotion_id TEXT,
  entrou_na_campanha BOOLEAN NOT NULL DEFAULT false,
  estoque INTEGER,
  resultado TEXT NOT NULL,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_catalogo_entradas_loja ON catalogo_entradas (loja_id, criado_em DESC);

-- Catálogos: correção do peso da embalagem dos anúncios criados pelo módulo,
-- pelo peso que está no SKU (13/12/2026). Uma linha por anúncio mexido.
CREATE TABLE IF NOT EXISTS catalogo_pesos_historico (
  id SERIAL PRIMARY KEY,
  loja_id INTEGER NOT NULL REFERENCES lojas(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  sku TEXT,
  antes TEXT,
  depois TEXT,
  resultado TEXT NOT NULL,
  detalhe TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  usuario_nome TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_catalogo_pesos_historico_loja ON catalogo_pesos_historico (loja_id, criado_em DESC);
