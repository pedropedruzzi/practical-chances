# Coach IA (prova de conceito)

Um coach de xadrez dentro do Lab: na posição do tabuleiro, o botão **Analisar com o coach** pergunta a um modelo Claude, que usa o [chess-analysis-mcp](../../chess-analysis-mcp) (Stockfish, fatos exatos do tabuleiro, explorador de aberturas) para julgar o último lance e explicar as ideias de quem joga. O usuário também pode fazer a própria pergunta. A UI mostra só a resposta final, nunca as chamadas de ferramenta.

É uma POC local: só existe com `pnpm dev`, não tem hospedagem e pode ser descartada apagando os arquivos listados no fim.

## Fluxo

```
CoachPanel ──POST /api/coach──▶ plugin do Vite ──spawn──▶ claude -p ──stdio──▶ chess-analysis-mcp ──▶ Stockfish
   ▲                                  │
   └──── NDJSON: thinking / tool / text… / done ◀──┘   (--output-format stream-json)
```

- **Front**: `CoachPanel` (aba *Coach IA*, ao lado de *Armadilhas*) e o store `state/coach.ts`.
- **Back**: `apps/web/coach/plugin.ts`, um plugin do Vite (`configureServer`) que expõe `POST /api/coach` no próprio dev server. Não há processo à parte.

## O que é enviado

Para julgar o último lance, o modelo precisa da posição **antes** dele, não só da atual. O pedido leva:

- `baseFen`: posição de onde a linha parte (a inicial ou uma montada no editor);
- `line`: lances numerados da base até a posição atual, seguindo o caminho na árvore (pode ser uma variante);
- `lastMove`: o lance (rótulo numerado, SAN, UCI) e a FEN antes dele (ausente na base);
- `fen`: posição atual;
- `question`: a pergunta do usuário; vazia = pergunta padrão (julgar o último lance e explicar as ideias para quem joga; na base, só explicar a posição);
- `language`: idioma da UI;
- `sessionId` / `history`: ver abaixo.

## Nome da abertura

O MCP nomeia a abertura (`position.opening` em `analyze` e `board`, com a base de nomes do Lichess): a posição nomeada mais profunda que a linha alcança a partir da base, comparando posições, o que acerta transposições. Para isso o modelo precisa passar a base e os lances, não só a FEN: o bloco `<position>` traz os lances também como lista pronta para o parâmetro `moves`, e o primeiro passo obrigatório (o `board` antes e depois do lance) já é feito assim. O system prompt pede que o modelo use o que sabe dos planos típicos dessa variante como ponto de partida e confira contra a estrutura atual do tabuleiro.

## Sessões e continuidade

**Uma sessão do Claude por posição**, com as perguntas e respostas das posições anteriores levadas adiante:

- A primeira pergunta numa posição cria uma sessão nova (`--session-id`, UUID gerado no servidor). As perguntas seguintes na mesma posição continuam essa sessão (`--resume`), então o follow-up é natural ("e se 4.Nxe5?").
- A sessão nova recebe um bloco `<earlier_conversation>` com as perguntas e respostas (sem as chamadas de ferramenta) das posições **anteriores na mesma linha**, isto é, dos ancestrais do nó atual na árvore. Variantes irmãs ficam de fora, para não misturar análises de linhas diferentes.
- A transitividade sai de graça: o store guarda as trocas de cada posição, e a sessão da posição C recebe as de A e de B. Não é preciso extrair nada da sessão anterior.
- Orçamento: ~24 mil caracteres de respostas; as trocas mais antigas saem primeiro.
- O system prompt manda usar esse histórico para continuidade (retomar planos já explicados, sem repetir) e verificar de novo com as ferramentas qualquer afirmação concreta, porque aquelas respostas falam de outras posições.

Por que não uma sessão única para a partida toda: os resultados de Stockfish de posições antigas incham o contexto, aumentam o custo e fazem o modelo se ancorar em análise velha. Por que não uma sessão nova sem histórico: perde-se a continuidade ("a ruptura d5 que vimos").

As conversas são salvas com o resto do estado da UI (ver "Persistência" abaixo). **Nova conversa** esquece a conversa da posição atual.

## Streaming

O `claude` roda com `--output-format stream-json --verbose --include-partial-messages`, e o endpoint repassa ao navegador, em NDJSON (um evento JSON por linha), só o que a UI usa:

- `thinking`: o modelo começou a pensar;
- `tool`: chamou uma ferramenta (só o nome, ex. `analyze`); a UI mostra "Consultando o Stockfish…" e a contagem de consultas;
- `text`: trecho de texto à medida que é escrito; a UI mostra o rascunho em markdown. Texto escrito antes de uma chamada de ferramenta é preâmbulo, não resposta, e é descartado quando a ferramenta é chamada;
- `done` (resposta final, sessão, custo, duração) ou `error`.

O conteúdo das chamadas de ferramenta nunca sai do servidor.

**Parar**: o botão aborta o `fetch`; o servidor percebe a conexão fechada e mata o processo `claude` (SIGTERM). O mesmo vale para reload ou fechamento da página. A troca fica como "Parado antes da resposta" e, se era a primeira da posição, a próxima pergunta abre uma sessão nova.

## Persistência do estado da UI

`src/state/persist.ts` é o mecanismo comum: cada store do zustand entra com o middleware `persist` e `persistOptions(nome, { partialize, merge?, version? })`, e é salvo no `localStorage` em `practical-chances:ui:<nome>`.

- **O que é salvo**: a árvore de lances com variantes, a posição atual, a orientação e os cabeçalhos do PGN (`analysis`); as abas abertas (`layout`); as conversas do coach (`coach`). O idioma e as configurações/parâmetros já eram salvos antes, com chaves próprias, e continuam assim.
- **Escritas agrupadas**: navegar pela lista de lances muda o estado a cada tecla; a serialização acontece no máximo a cada 400 ms, e o que estiver pendente é gravado quando a página é escondida ou fechada.
- **Leitura síncrona**: os stores já começam com o estado salvo, antes do primeiro render e do boot dos motores.
- **Restauração**: um caminho que não existe mais na árvore é cortado; uma resposta do coach que estava em andamento no reload volta como "Parado".
- **Mudança de formato**: suba `version` nas opções do store; o estado salvo com outra versão é descartado (ou convertido por `migrate`).
- Erros de cota ou de leitura só geram um aviso no console: o app continua sem aquele estado.
- Várias abas do Lab abertas ao mesmo tempo: a última que gravar vence.

## Riscos e como foram tratados

| Risco | Tratamento |
|---|---|
| Alucinação tática | O system prompt (`coach/system-prompt.md`) exige que toda afirmação concreta (avaliação, linha, ameaça, abertura) venha de uma ferramenta nesta conversa, e que o lance jogado seja comparado com as alternativas na posição anterior (`searchmoves`). |
| `claude -p` com acesso amplo | `--tools ""` (nenhuma ferramenta built-in), `--strict-mcp-config --mcp-config .coach/mcp.json` (só o MCP de xadrez), `--allowedTools mcp__chess`, `--permission-mode dontAsk`, `--disable-slash-commands`, `--setting-sources project`. |
| Contexto alheio ao coach | `--system-prompt` substitui o prompt de Claude Code. `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` e `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` impedem que CLAUDE.md e memória (deste repo ou do usuário) entrem na sessão. |
| MCP indisponível | O system prompt manda parar e dizer, em uma ou duas frases, que as ferramentas não estão disponíveis, sem procurar alternativas nem analisar "de cabeça". |
| Latência (15–60 s) | Streaming: atividade atual ("Consultando o Stockfish…"), número de consultas, segundos decorridos e o texto aparecendo; botão **Parar**; timeout no servidor. |
| Dois `--resume` simultâneos | O servidor recusa (409) um pedido para uma sessão que ainda está respondendo. |
| Custo | `--max-budget-usd` por chamada; custo e duração aparecem embaixo de cada resposta. |

## Configuração

Variáveis de ambiente lidas pelo dev server (todas opcionais):

| Variável | Padrão | Uso |
|---|---|---|
| `CHESS_MCP_DIR` | `../chess-analysis-mcp` | Checkout do MCP; o servidor gera `.coach/mcp.json` com `uv run --directory <dir> chess-analysis-mcp`. |
| `COACH_MCP_CONFIG` | — | Usa este arquivo de MCP em vez do gerado (o servidor precisa se chamar `chess`). |
| `COACH_MODEL` | modelo padrão do `claude` | `--model`. |
| `COACH_MAX_BUDGET_USD` | `2` | `--max-budget-usd` por chamada. |
| `COACH_TIMEOUT_S` | `300` | Timeout de uma chamada. |
| `COACH_CLAUDE_BIN` | `claude` | Binário. |
| `COACH_CLAUDE_CONFIG_DIR` | `~/.claude-pessoal` | `CLAUDE_CONFIG_DIR` do processo, ou seja, a conta usada. O padrão equivale ao alias `claude-pessoal`, que não pode ser chamado diretamente porque é um alias do shell. |
| `COACH_MOCK` | — | `1` devolve o prompt montado em vez de chamar o `claude` (para mexer na UI sem custo). |

`.coach/` (no `.gitignore`) é o diretório de trabalho dos processos `claude`: guarda o `mcp.json` gerado e `.coach/logs/server.log` (uma linha no início e no fim de cada chamada, e erros de pipe, para que uma chamada que nunca termina também deixe rastro) e um log JSON por chamada em `.coach/logs/` (argumentos, prompt, stderr, motivo de parada e a transcrição do stream sem os deltas parciais, ou seja, com as chamadas e os resultados das ferramentas). As sessões em si o Claude guarda no diretório de projetos dele, sob o caminho de `.coach/`; os logs completos com as chamadas de ferramenta ficam lá.

## Próximos passos possíveis

- Lances clicáveis na resposta, mostrando a linha no tabuleiro (o preview por hover já existe).

## Arquivos

- `apps/web/coach/plugin.ts`: endpoint, montagem do prompt, chamada ao `claude` e repasse do stream.
- `apps/web/coach/system-prompt.md`: persona e regras do coach.
- `apps/web/src/lib/coach-protocol.ts`: tipos do pedido e da resposta.
- `apps/web/src/state/coach.ts`: conversas por posição, histórico levado adiante, leitura do stream.
- `apps/web/src/state/persist.ts`: persistência do estado da UI (usada também por `analysis.ts` e `ui.ts`).
- `apps/web/src/components/CoachPanel.tsx`: a aba.
- Pontos de integração: `vite.config.ts` (registra o plugin), `App.tsx` (abas Armadilhas / Coach IA), i18n (`coach.*`, `app.trapsTab`, `app.coachTab`), dependência `react-markdown`.
