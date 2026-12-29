# TradingRoom — Cockpit de Trading

Cockpit pessoal (Next.js) para responder a uma pergunta: **posso operar agora?**

## Estado atual: PAPER com feed real gratuito e sinais multi-timeframe
- **Veredito** BUY/SELL/WAIT/BLOCKED (`/api/copilot/analyze?symbol=XAUUSD|BTCUSD`):
  seletor de TF principal 1m/5m/15m/30m/1h/4h/1d (persistido; recalcula gráfico, indicadores, veredito e entrada/SL/TP; TF principal = 50% do score) + confluência dos 7 TFs visível, score ponderado transparente
  (EMA 9/21/50 30% · estrutura HH/HL-LH/LL 20% · RSI/MACD 20% · ADX/DI 10% ·
  Bollinger/VWAP 10% · liquidez/sweeps 10%), limiar ±32 com ≥3 TFs alinhados,
  confiança = concordância (não probabilidade de ganho), plano entrada/SL/TP1/TP2/R:R
  por ATR+níveis S/R e invalidação explícita. Sessões, regime de volatilidade (ATR)
  e correlações BTC×ouro e ×dólar (proxy inverso EURUSDT; sem DXY gratuito fiável).
- **Gráfico** candlestick SVG próprio interativo (crosshair OHLC, EMA/Bollinger/VWAP/S-R/volume),
  heatmap TF×indicador, gauges, sparklines. Secções: Cockpit/Gráficos/Sinais/Risco/Paper/Journal.
- **Backtest** (`/api/backtest?symbol=&tf=`): replay do score sobre ~1000 velas do proxy,
  SL 1.2×ATR/TP 1.8R, sem custos — calibrar, não prometer.
- **Feed**: BTC via Binance public BTCUSDT; ouro spot via Gold-API, tendência/RSI
  via PAXGUSDT (proxy, assinalado na UI). Sem chave paga.
- **Calendário**: feed semanal ForexFactory/FairEconomy (não-oficial); bloqueio
  −30/+15 min em notícias USD de alto impacto. Calendário indisponível ⇒ WAIT;
  feed indisponível ⇒ BLOCKED com mock assinalado. Mock nunca dá BUY/SELL.
- **Risco**: calculadora de lote (XAUUSD 1 lote=100oz, BTCUSD 1 lote=1BTC —
  confirmar no broker), risco/trade, limite diário, pausa após 2 losses,
  R:R mínimo 1.5, checklist pré-trade obrigatória.
- **Paper trading**: abrir/fechar ao preço do feed, PnL de sessão/dia e
  histórico em localStorage (neste browser). **Sem MT5 real, sem execução.**
- **Auto-paper** (toggle na secção Paper, aprovado pela utilizadora): segue
  trades simulados automaticamente em XAUUSD+BTCUSD nos TFs 1m/5m/15m em
  simultâneo (`/api/copilot/scan`, velas reutilizadas por símbolo),
  independente do TF principal do gráfico.
  Entradas apertadas: abre SÓ em transição fresca para BUY/SELL forte
  confirmada por fecho de vela do TF (scan calcula o sinal só com velas
  fechadas, excluindo a em formação; veredito da vela anterior registado
  por símbolo+TF em localStorage — sinal contínuo já em BUY/SELL nunca
  abre tarde, sem registo anterior só regista a base, tentativa única por
  vela fechada), com |score| ≥55, confiança ≥65, maioria estrita dos TFs
  alinhada, RSI do TF fora de extremo (BUY <70, SELL >30), preço a ≤0.15R
  da entrada planeada, plano, risco (lote/R:R ≥1.5), checklist completa e
  calendário ok. WAIT/BLOCKED/score fraco nunca abre; a UI mostra o motivo
  de espera/skip por símbolo+TF. Máx. 1 posição por símbolo+TF (até 6, risco
  aberto total ≤ limite diário com prioridade 15m→5m→1m, cooldown de
  1 vela após fecho no mesmo símbolo+TF). Acompanha o preço do feed (~15s, `/api/price`) e fecha por
  SL (preço observado), TP (ao nível), invalidação (score inverte além de
  ∓32) ou time-stop (48 velas do TF, máx. 7 dias), registando PnL, R e
  motivo no journal/CSV. Pausa após 2 losses seguidos e no limite diário
  (retoma no dia seguinte). Mock nunca abre nem fecha. Desligar trava
  aberturas; fechos de gestão continuam. Estado (toggle, saldo/risco,
  trades, eventos, último veredito por símbolo+TF) em localStorage — só corre com a página aberta, sem
  spread/slippage; checklist é por sessão. Motor puro em `lib/autopaper.ts`.
- **Resultados** (secção própria): curva acumulada PnL €/R, barras por
  trade, winrate/profit factor/drawdown/R médio no total e por TF
  (1m/5m/15m) e por símbolo, e tabela de todas as trades filtrável por
  TF/símbolo/estado (abertas com PnL ao preço atual). Stats só de trades
  fechados registados; motor puro em `lib/results.ts`.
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
