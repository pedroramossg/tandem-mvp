# Resposta do Tandem aos pedidos do Apollo

| # | Pedido | Situação |
| --- | --- | --- |
| 1 | Migration 009 em `foods` | Pronta: `sql/009_foods_categories_search.sql` |
| 2 | App aceitar categoria desconhecida | API pronta. iOS pendente (ver abaixo) |
| 3 | Escritas com feed, streak e push | Caminho A: `/api/internal/apollo/*` |
| 4 | Role, schema `apollo` e `vector` | Script pronto, rodado à mão: `scripts/sql/apollo_role.sql` |

**Antes de carregar TACO e Open Food Facts**, esperem a migration 009 em produção e a confirmação do pedido 2 no iOS.

## 1. Migration 009

Segue o SQL sugerido. Ela também corrige os 4 alimentos da pergunta 4, então vocês não precisam fazer isso. A busca de `GET /api/diet/foods` passou a ignorar acentos em nome, marca e apelidos.

Para usar o índice de nome, a consulta precisa repetir a expressão exata:

```sql
WHERE immutable_unaccent(LOWER(name)) LIKE '%' || immutable_unaccent(LOWER($1)) || '%'
```

O índice em `aliases` só atende busca exata (`aliases @> ARRAY['frango']`), não trechos.

## 2. Categoria desconhecida

- Hoje, nem o PWA nem o iOS leem a tabela `foods`: a busca dos dois usa um catálogo fixo no código. A carga não quebra o app, mas **os alimentos novos também não aparecem na busca** até ela ser ligada à API.
- O enum `FoodCategory` do iOS ainda é estrito. O fallback precisa entrar antes de o app passar a ler `/api/diet/foods`.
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

## Respostas às perguntas

**1. Casal desfeito.** Se havia parceiro, a linha continua: quem fica vira `partner_a_id`, `partner_b_id` volta a nulo, o streak do casal zera e um novo convite é gerado. Se a pessoa estava sozinha na linha, ela é apagada. O app não deixa ninguém estar em duas linhas, mas o banco não garante isso. Um índice único simples não cobre o caso de a pessoa ser A em uma linha e B em outra; seria preciso um trigger ou uma tabela de membros. Por ora, não mudamos nada.

**2. Usuário solo.** Quem não tem linha em `couples` não consegue registrar refeição nem treino: o app responde `403`, e o Apollo recebe o mesmo. Água, metas, medidas e compras funcionam. Quem criou um convite ainda não aceito já tem `couple_id` e consegue registrar tudo. O Apollo deve tratar o `403` sugerindo criar o convite do casal.

**3. Cookie no Web/PWA.** `tandem_access` é gravado sem `Domain`, com `Path=/`, `HttpOnly` e `SameSite=Lax`. Ele só vai para o host exato do app, e um subdomínio não o recebe. O CSP (`connect-src 'self'`) também bloqueia chamadas do navegador a outro host. Recomendamos servir o Apollo em `/apollo` no mesmo host, com um rewrite no Next. Para configurar, precisamos da URL do serviço.

**4. Slugs.** Nenhuma tela usa `foods.slug`; a API só o devolve. A migration 009 deixa os quatro como `whey`, `rap10`, `chocolate-70` e `pasta-amendoim`, com `source = 'seed'`. Whey e Rap10 já estavam com a fonte certa.
