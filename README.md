# TradingRoom — Cockpit de Trading

Cockpit pessoal (Next.js) para responder a uma pergunta: **posso operar agora?**

## Estado atual: PAPER com feed real gratuito
- **Veredito** BUY/SELL/WAIT/BLOCKED com razões (`/api/copilot/analyze?symbol=XAUUSD|BTCUSD`):
  EMA9/21 + RSI14 (velas 15m) + variação 24h, limiar ±35.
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
