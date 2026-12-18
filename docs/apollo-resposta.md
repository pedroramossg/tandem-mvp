# Resposta do Tandem aos pedidos do Apollo

| # | Pedido | Situação |
| --- | --- | --- |
| 1 | Migration 009 em `foods` | Aplicada em produção |
| 2 | App aceitar categoria desconhecida | Resolvido. Open Food Facts pode ser carregado |
| 3 | Escritas com feed, streak e push | Caminho A: `/api/internal/apollo/*` |
| 4 | Role, schema `apollo` e `vector` | Script pronto, rodado à mão pelo Tandem: `scripts/sql/apollo_role.sql` |
| 5 | Um casal por usuário em `couples` | Migration `sql/010_couples_one_per_user.sql` e ajuste no aceite de convite |
| 6 | Catálogo de alimentos | Migration `sql/011_foods_taco_ibge.sql`. **Não carreguem a TACO: ela já vem pronta** |
| 7 | Produtos de marca (Open Food Facts) | Migration `sql/012_foods_openfoodfacts.sql`. **Não carreguem o Open Food Facts do Brasil: ele já vem pronto** |

## 1. Migration 009

Segue o SQL sugerido. Ela também corrige os 4 alimentos que não são da TACO, então vocês não precisam fazer isso. A busca de `GET /api/diet/foods` passou a ignorar acentos em nome, marca e apelidos.

Para usar o índice de nome, a consulta precisa repetir a expressão exata:

```sql
WHERE immutable_unaccent(LOWER(name)) LIKE '%' || immutable_unaccent(LOWER($1)) || '%'
```

O índice em `aliases` só atende busca exata (`aliases @> ARRAY['frango']`), não trechos.

## 2. Categoria desconhecida

- Hoje, nem o PWA nem o iOS leem a tabela `foods`: a busca dos dois usa um catálogo fixo no código. A carga não quebra o app, mas **os alimentos novos também não aparecem na busca** até ela ser ligada à API.
- O app iOS ainda não foi lançado, então não há versões antigas para proteger. O código em desenvolvimento já trata categoria desconhecida como `Personalizado`.
- Ícones e cores das categorias novas e o selo de `ai_estimate` ficam para quando a busca usar a API. Hoje não há tela que mostre esses dados.
- O crédito ao Open Food Facts já aparece na busca de alimentos do PWA. Falta no iOS.

## 3. O que cada escrita dispara

| Tabela | Dispara algo no app? | Como o Apollo grava |
| --- | --- | --- |
| `meal_logs` | Streak individual e do casal. Feed e push ao parceiro só com `shareToFeed: true` | `POST /api/internal/apollo/meal-logs` |
| `water_logs` | Só limpa o cache da tela Hoje | `POST /api/internal/apollo/water-logs` |
| `workout_sessions` / `workout_sets` | O mesmo que refeição, mais progresso e push de graduação no jiu-jitsu | `POST /api/internal/apollo/workout-sessions` |
| `couple_workouts` | Sem feed, streak ou push, mas altera as `workout_sessions` vinculadas | `POST /api/internal/apollo/couple-workouts` |
| `body_measurements` | Não | Direto no banco |
| `user_goals` | Não | Direto no banco |
| `shopping_items` | Não | Direto no banco |
| `foods` (pessoal) | Não | Direto no banco, com `owner_user_id` preenchido |

Planos de dieta e treino também podem ser gravados direto. Dois cuidados:

- O banco não impede dois planos ativos. Na mesma transação, marquem o anterior com `is_active = false`.
- A tela Hoje tem cache de 60 segundos, então a mudança pode demorar até um minuto para aparecer.

### Como chamar

```http
POST /api/internal/apollo/meal-logs
Authorization: Bearer <APOLLO_SERVICE_KEY>
X-Apollo-User-Id: <uuid do usuário já validado>
Content-Type: application/json

{"foodId": "<uuid>", "grams": 150, "slotId": "<uuid>", "shareToFeed": false, "idempotencyKey": "<id único>"}
```

- O corpo é o mesmo da rota pública correspondente. Campos a mais retornam `400`, inclusive `userId`.
- Chamem só de servidor para servidor, sem `Origin`, `Referer` ou cookies.
- A data é sempre o dia de hoje no fuso do usuário, para refeição e água.
- Só refeição tem `idempotencyKey`. **Não repitam automaticamente** treino, treino de casal ou água após timeout, porque duplica o registro.
- O limite de requisições é por usuário e compartilhado com o app (120 a cada 15 minutos para refeição e para água).

| Status | Significado |
| --- | --- |
| `400` | Corpo ou `X-Apollo-User-Id` inválido |
| `401` | Chave de serviço errada |
| `403` | Usuário sem casal, ou item de outro usuário |
| `404` | Usuário ou item não encontrado |
| `429` | Limite atingido; respeitar `Retry-After` |
| `503` | `APOLLO_SERVICE_KEY` não configurada, ou Redis fora do ar |

## 4. Role do Apollo

O script cria o role sem senha, e ele só consegue entrar depois que o dono do banco definir uma. As permissões são as pedidas.

As permissões são por tabela, não por usuário: o role consegue alterar dados de qualquer pessoa e também os alimentos globais. Filtrar por `user_id` em toda consulta é responsabilidade do Apollo.

O `GRANT apollo_app TO CURRENT_USER`, necessário a partir do Postgres 16, já está no script. Quando receberem a conexão do `apollo_app`, parem de usar o role `pippo` no serviço.

## 5. Um casal por usuário

A migration 010 cria os dois índices únicos sugeridos. Quem tem um convite pendente e aceita o de outra pessoa agora troca um pelo outro na mesma transação. Para gerar outro código, o app já reaproveitava a linha existente.

Duas diferenças em relação ao que vocês sugeriram:

- **`meal_logs.couple_id` e `workout_sessions.couple_id` agora podem ser nulos.** Antes, apagar a linha de `couples` apagava junto refeições e treinos. Agora o registro fica e só o `couple_id` vira nulo. Leiam o histórico por `user_id`.
- **O convite pendente não é apagado se tiver posts no feed ou treinos de casal.** Nesse caso o app responde `409`, como antes, para não perder esse conteúdo.

## 6. Catálogo de alimentos (migration 011)

São 1.845 alimentos globais de fontes oficiais, além de 6 cadastrados pelo Tandem (`source = 'seed'`):

| `source` | Linhas | Origem |
| --- | --- | --- |
| `taco` | 593 | TACO, 4ª edição (NEPA/Unicamp, 2011) |
| `ibge` | 1.252 | Tabelas de Composição Nutricional, POF 2008-2009 (IBGE). Inclui receitas, lanches, sucos e carnes por modo de preparo |

Colunas novas em `foods`:

- `source_code`: código na fonte, único (`taco-410`, `ibge-7800401-5`). Usem para saber se um alimento já existe.
- `source_group`: grupo original da fonte, mais fino que `category` (ex.: "Leguminosas e derivados", "Pescados e frutos do mar").
- `nutrients_per_100g`: JSON com minerais, vitaminas, colesterol, ácidos graxos e aminoácidos. A unidade está no fim de cada chave (`iron_mg`, `vitamin_b12_mcg`). **Chave ausente quer dizer que a fonte não informa, não que o valor seja zero.**

Cuidados ao usar:

- Quando a TACO e o IBGE têm o mesmo alimento com energia parecida, ficou só o da TACO. Em caso de dúvida entre dois, prefiram `taco`: são análises de alimentos brasileiros. Boa parte dos valores do IBGE vem de uma base americana.
- No IBGE, `sodium_mg_per_100g` de carnes não conta o sal do preparo. Ele está em `added_sodium_mg`, dentro do JSON.
- Em bebidas alcoólicas, as calorias não fecham com os macros porque vêm do álcool.
- A TACO não publica energia e macros de quatro alimentos. Leite integral, leite desnatado e iogurte com sabor vieram do IBGE. "Coco verde, cru" (nº 591) ficou de fora por falta de valor confiável.
- Os 31 alimentos antigos mantiveram `id` e `default_grams`, mas 25 receberam valores oficiais. Se vocês guardaram embeddings ou cópias deles, refaçam. Nos novos, `default_grams` é 100, não uma porção típica.
- Ao exibir os dados, citem a fonte: TACO (NEPA/Unicamp) ou IBGE.

## 7. Produtos de marca (migration 012)

São 5.101 produtos vendidos no Brasil, do Open Food Facts (`source = 'openfoodfacts'`). Entraram dois grupos: os voltados a proteína (barras, whey, pastas, iogurtes e bebidas proteicas) e os 4.500 mais escaneados. Produtos com rótulo incompleto ou que não fecha as contas (calorias incompatíveis com os macros) ficaram de fora.

- `barcode` está preenchido, é único entre os globais e serve para achar o produto. `brand` traz a marca.
- `default_grams` é a porção do rótulo quando existe, senão 100.
- `nutrients_per_100g` só tem `sugars_g`, `saturated_g` e `salt_g`, quando o rótulo informa.
- Dados dos colaboradores do Open Food Facts, licença **ODbL**: é obrigatório citar a fonte.
- Produto que não está na lista: `GET /api/diet/foods?barcode=<8 a 14 dígitos>` consulta o Open Food Facts, salva como alimento global e devolve. A segunda consulta já vem do banco. Limite de 30 consultas externas a cada 15 minutos por usuário. Se o Open Food Facts estiver fora do ar ou não conhecer o código, a lista volta vazia.
- Busca por nome só vale para o que já está no banco. A API de busca do Open Food Facts é limitada e instável, então o Tandem não a usa.
- A categoria vem das etiquetas do produto e é aproximada. Barras e whey ficam em `Suplementos`. Quando não há etiqueta clara, fica `Industrializados`.

## Respostas às perguntas

**1. Casal desfeito.** Se havia parceiro, a linha continua: quem fica vira `partner_a_id`, `partner_b_id` volta a nulo, o streak do casal zera e um novo convite é gerado. Se a pessoa estava sozinha na linha, ela é apagada.

**Não usem só o `couple_id` para o chat do casal.** A mesma linha pode receber um novo parceiro depois, que veria as conversas do casal anterior. Guardem em cada conversa os dois participantes e só mostrem quando forem os dois atuais. O schema `apollo` também não deve depender de a linha de `couples` continuar existindo.

**2. Usuário solo.** A migration 010 não muda esta regra: quem não tem linha em `couples` não consegue registrar refeição nem treino: o app responde `403`, e o Apollo recebe o mesmo. Água, metas, medidas e compras funcionam. Quem criou um convite ainda não aceito já tem `couple_id` e consegue registrar tudo. O Apollo deve tratar o `403` sugerindo criar o convite do casal.

**3. Cookie no Web/PWA.** `tandem_access` é gravado sem `Domain`, com `Path=/`, `HttpOnly` e `SameSite=Lax`. Ele só vai para o host exato do app, e um subdomínio não o recebe. O CSP (`connect-src 'self'`) também bloqueia chamadas do navegador a outro host. Recomendamos servir o Apollo em `/apollo` no mesmo host, com um rewrite no Next. Para configurar, precisamos da URL do serviço.

**4. Slugs (primeira versão do pedido).** Nenhuma tela usa `foods.slug`; a API só o devolve. A migration 009 deixa os quatro como `whey`, `rap10`, `chocolate-70` e `pasta-amendoim`, com `source = 'seed'`. Whey e Rap10 já estavam com a fonte certa.

**Dia da semana (pergunta 4 da nova versão).** Sim, em `workout_days.day_of_week` o 0 é domingo e o 6 é sábado. Pode ser nulo, quando o treino não tem dia fixo. `meal_slots` não tem dia da semana: as refeições valem para todos os dias.

**Datas do jiu-jitsu (pergunta 5 da nova versão).** Não ficam vazias. `last_promotion_date` e `promoted_on` são `NOT NULL`. Só `last_promotion_date` tem valor padrão, a data atual. Um usuário sem jiu-jitsu configurado não tem linha em `bjj_graduation_profiles`.
