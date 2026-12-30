# TradingRoom — Cockpit de Trading

Cockpit pessoal (Next.js) para responder a uma pergunta: **posso operar agora?**

## Estado atual: PAPER com feed real gratuito e sinais multi-timeframe
- **Veredito** BUY/SELL/WAIT/BLOCKED (`/api/copilot/analyze?symbol=XAUUSD|BTCUSD|US100|US30`):
  seletor de TF principal 1m/5m/15m/30m/1h/4h/1d (persistido; recalcula gráfico, indicadores, veredito e entrada/SL/TP; TF principal = 50% do score) + confluência dos 7 TFs visível, score ponderado transparente
  (EMA 9/21/50 30% · estrutura HH/HL-LH/LL 20% · RSI/MACD 20% · ADX/DI 10% ·
  Bollinger/VWAP 10% · liquidez/sweeps 10%), limiar ±32 com ≥3 TFs alinhados,
  confiança = concordância (não probabilidade de ganho), plano entrada/SL/TP1/TP2/R:R
  por ATR+níveis S/R e invalidação explícita. Sessões, regime de volatilidade (ATR)
  e correlações BTC×ouro / US100×US30 e ×dólar (proxy inverso EURUSDT; sem DXY gratuito fiável).
- **Gráfico** candlestick SVG próprio interativo (crosshair OHLC, EMA/Bollinger/VWAP/S-R/volume),
  heatmap TF×indicador, gauges, sparklines. Secções: Cockpit/Gráficos/Sinais/Risco/Paper/Journal.
- **Backtest walk-forward** (`/api/backtest?symbol=&tf=&threshold=55`): replay do
  score do TF sobre ~1000 velas do proxy só com velas passadas (sem lookahead,
  limiar fixo), entrada em transição fresca a |score| ≥ limiar, SL 1.2×ATR/TP
  1.8R/timeout 48 velas, **com spread/slippage simulados**, 4 folds sequenciais
  e veredito de amostra (<30 trades = insuficiente). Score de um só TF: não
  replica confluência/calendário/gestão do auto — calibrar, não prometer.
- **Feed + qualidade**: BTC via Binance public BTCUSDT; ouro spot via Gold-API,
  tendência/RSI via PAXGUSDT (proxy, assinalado na UI). **US100/US30** via
  Yahoo Finance sem chave (endpoint não-oficial v8/chart): índice cash real
  ^NDX/^DJI em tempo real na sessão NY (futuros NQ/YM do Yahoo vêm atrasados
  ~10 min e não são usados), TFs 1m–1d (4h agregado das 1h em buckets de
  sessão 09:30–13:30/13:30–16:00 ET), cache curta no servidor anti
  rate-limit. Proxy assinalado: o CFD do broker pode seguir futuros fora da
  sessão cash e divergir em pontos; volume intraday do índice vem a 0
  (VWAP indisponível). Sem chave paga.
  Qualidade medida (grau A/B/C/blocked em `lib/feed-quality.ts`): velas por TF
  (contagem/gaps/duplicados/OHLC/idade), divergência spot↔proxy, spread do
  proxy (bookTicker). Grau visível no cabeçalho/contexto; auto só abre com A/B;
  divergência extrema no `/api/price` marca preço duvidoso e não fecha posições.
- **Calendário**: feed semanal ForexFactory/FairEconomy (não-oficial); bloqueio
  −30/+15 min em notícias USD de alto impacto (aplica-se aos 4 símbolos).
  Calendário indisponível ⇒ WAIT; feed indisponível ⇒ BLOCKED com mock
  assinalado. Mock nunca dá BUY/SELL nem abre/fecha paper.
- **Sessão NY (US100/US30)**: só operam (veredito/plano/auto/manual paper) na
  sessão cash seg–sex 09:30–16:00 America/New_York com DST real; fora dela
  o índice está parado no último fecho ⇒ BLOCKED e preço mock no poll.
  Feriados/early-close não modelados: feed parado em sessão ⇒ qualidade
  bloqueia/mock. Gaps overnight/fim de semana não penalizam a qualidade.
- **Risco**: calculadora de lote (XAUUSD 1 lote=100oz, BTCUSD 1 lote=1BTC,
  US100/US30 1 lote=1 unidade do índice, 1 ponto=1 $/lote — confirmar na
  especificação do símbolo no broker, índices variam por broker),
  risco/trade (2% da equity), **piso diário fixo = banca de início do
  dia × 0,94** (reset Europe/Lisbon; subir intradia não sobe o piso —
  início 1.000 € → piso 940 € todo o dia mesmo subindo a 1.100 €; hoje/
  migração banca 1.023,50 € → piso 962,09 €),
  R:R mínimo 1.5, checklist pré-trade obrigatória. Sem pausa por
  losses seguidos, sem outro limite de perda e sem limite de
  lucro/TP diário: equity ≤ piso bloqueia novas
  entradas auto/manual nesse dia; posições abertas continuam vigiadas
  (SL/TP/breakeven/trailing). Equity = banca base + PnL fechado desde a
  base (legado anterior à base não duplica; pré-base fechado depois
  escala para a banca base); banca de início do dia é a equity da
  primeira observação do dia, persistida em localStorage com o dia.
- **Paper trading**: abrir/fechar com fills adversos de spread/slippage
  **simulados** (`lib/execution.ts`: XAU spread 0.35 + slippage 0.10/fill de
  mercado; BTC 25 + 10; US100 2 + 1 pt, US30 4 + 2 pts — pressupostos, não
  cotação do broker; TP limite paga
  só meio spread), PnL de sessão/dia e histórico em localStorage (neste
  browser). **Sem MT5 real, sem execução.**
- **Auto-paper** (toggle na secção Paper, aprovado pela utilizadora): segue
  trades simulados automaticamente em XAUUSD+BTCUSD+US100+US30 nos TFs
  1m/5m/15m em
  simultâneo (`/api/copilot/scan`, velas reutilizadas por símbolo),
  independente do TF principal do gráfico.
  Entradas apertadas: abre SÓ em transição fresca para BUY/SELL forte
  confirmada por fecho de vela do TF (scan calcula o sinal só com velas
  fechadas, excluindo a em formação; veredito da vela anterior registado
  por símbolo+TF em localStorage — sinal contínuo já em BUY/SELL nunca
  abre tarde, sem registo anterior só regista a base, tentativa única por
  vela fechada), com |score| ≥55, confiança ≥65, maioria estrita dos TFs
  alinhada, RSI do TF fora de extremo (BUY <70, SELL >30), preço a ≤0.15R
  da entrada planeada, plano, risco (lote/R:R ≥1.5 já líquido de custos
  simulados; custo ida+volta >0.2R bloqueia), checklist completa, calendário
  ok, **sessão** (ouro fora de sessão não abre; Ásia só 15m com |score| ≥65;
  BTC 24/7 sem bloqueio; US100/US30 só sessão cash NY), **volatilidade**
  (extrema nunca; baixa/alta
  bloqueiam 1m) e **qualidade do feed A/B**. WAIT/BLOCKED/score fraco nunca
  abre; a UI mostra o motivo de espera/skip por símbolo+TF.
  **Exposição**: máx. 1 posição por símbolo+TF (até 12 auto: 4 símbolos ×
  3 TFs; prioridade 15m→5m→1m e XAU/BTC antes dos índices), nunca direções
  opostas no
  mesmo símbolo, cap agregado ≤ 4× risco/trade e cap por
  símbolo ≤ 2× risco/trade contando trades manuais (prioridade 15m→5m→1m,
  cooldown de 1 vela após fecho no mesmo símbolo+TF); se o cap restante for
  menor que o risco pretendido, o lote é reduzido para caber em vez de
  duplicar exposição 1m+5m+15m. Exposição vs caps visível na UI.
  **Gestão**: acompanha o preço do feed (~15s, `/api/price`); a +1R o SL sobe
  para breakeven líquido e passa a trailing a 1R atrás do melhor preço
  observado (só aperta); no TP1 fecha 50% (parcial realizado registado), o
  resto fica em breakeven a caminho do TP2. Fecha ainda por SL/TP, invalidação
  (score inverte além de ∓32) ou time-stop (48 velas do TF, máx. 7 dias),
  registando PnL (com parcial e custos), R e motivo no journal/CSV.
  **Alertas** de abertura/fecho/parcial/breakeven na página (banner dispensável)
  e notificação do browser opcional (permissão pedida por botão; só com a
  página aberta, sem push). Sem pausa por losses seguidos nem outro
  limite diário/lucro: só o piso diário fixo (início do dia × 0,94,
  reset Europe/Lisbon) bloqueia novas entradas nos 4 símbolos (caps de
  exposição mantêm-se); gestão de
  abertas continua. Mock nunca abre nem fecha/gere. Desligar trava
  aberturas; gestão continua. Estado (toggle, banca base/risco/piso diário, trades, eventos,
  alertas, último veredito por símbolo+TF) em localStorage — só corre com a
  página aberta; checklist é por sessão. Motor puro em `lib/autopaper.ts`.
- **Relatórios Diário/Semanal/Registo completo** (secção Resultados,
  `lib/reports.ts`): resultado de hoje e de cada dia, balanço de cada semana
  ISO (seg–dom) e registo de todas as trades — dias/semanas em
  Europe/Lisbon pelo fecho. **Defaults atuais (2026-12-30): banca paper
  1.023,50 €, risco 2%/trade da equity (~20,47 €) e piso diário fixo
  hoje de 962,09 € (1.023,50 × 0,94)**, migrados uma vez do perfil
  anterior; depois disso, alterações manuais persistem (mudar a banca
  base na UI reinicia âncora e piso de hoje). UI mostra equity, banca
  de início do dia, piso, distância ao piso e queda desde o início.
  **PnL normalizado para banca de referência de 1000 €** (trades novos registam a banca à entrada;
  trades antigos da escala 10000 dividem por 10 e ficam assinalados
  «legado», com bruto e normalizado lado a lado no registo/exports; R não
  muda com a escala). Cada período: PnL € e % da banca, banca normalizada
  no fim, trades abertos/fechados, W/L, winrate, profit factor, R
  total/médio, max drawdown, breakdown por TF (1m/5m/15m) e símbolo
  (XAU/BTC/US100/US30) e as trades do período com a decisão/gates de cada
  uma. **Registo de decisões/gates** persistido neste browser (máx. 500):
  aberturas/fechos/parciais/breakeven/trailing do auto e mudanças de motivo
  de gate por símbolo+TF (o mesmo «à espera» não se repete a cada poll);
  trades novos guardam o resumo dos gates que passaram à entrada (transição
  fresca, score, confiança, TFs alinhados, RSI, sessão, volatilidade,
  qualidade do feed, custos em R, banca/risco, invalidação) e os antigos
  mostram honestamente o que ficou registado. **Export**: registo completo
  CSV e relatório Markdown (diário+semanal+registo+decisões). Visão geral
  mantém curva acumulada PnL normalizado/R, barras por trade e
  **calibração do score** (buckets |score| 55–64/65–74/≥75; <30/bucket não
  conclui nem ajusta limiares). Stats só de trades fechados registados;
  motores puros em `lib/results.ts` + `lib/reports.ts`. Regras/gates do
  auto-paper inalterados — só a banca de referência e a documentação mudam.
- Painéis secundários antigos continuam demo/mock assinalados; não alimentam
  o veredito nem performance inventada.

## Módulos
Cockpit · Market Score · Liquidez · Manipulação · Setups · Mentor · Diário · Performance

## Correr
```bash
npm install
npm run dev     # desenvolvimento
npm test        # lógica veredito/risco/paper
npm run build   # produção
npm run lint
```

## Próximos passos
1. Diário/paper em base de dados (multi-dispositivo) e performance do diário real.
2. Alertas no telemóvel (preço/zona/notícia).
3. Só depois, MT5 real controlado (Empresa Portugal), confirmação dupla + emergency close.

# Palpites (auditoria 2026-12-29)
Ver AUDIT.md
