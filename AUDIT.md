# Auditoria TradingRoom — mudar / tirar / acrescentar

## Tirar (feito nesta limpeza)
- index.html antigo (35 KB, duplicava o Next), api/fastapi-backend residual,
  copy-trading, mapa global, sala de chat, Plano Elite falso, botões mortos
  (pesquisa, sino, mail, perfil "Conta Real MT5", ferramentas do gráfico),
  placeholders e deps shadcn/base-ui/cva sem uso. -1.348 linhas.

## Mudar (priorizado)
1. Uma só pergunta no topo: "Posso operar agora?" com veredito e razões.
   Hoje 11 painéis competem; o veredito deve mandar, o resto é prova. (alto/médio)
2. Foco em XAUUSD+BTCUSD (o que ela opera); tirar EURUSD/NAS100/US30/GBPUSD
   dos scores até haver feed. Menos ruído, decisão mais rápida. (alto/baixo)
3. Diário local -> base de dados; localStorage perde-se e não alimenta
   performance/setups entre dispositivos. (alto/médio)
4. Performance a partir do diário real, não de números inventados da API. (alto/médio)

## Acrescentar (por ordem)
1. Feed real + calendário económico com bloqueio pré-notícia. (crítico/médio)
2. Risco: calculadora de lote, risco/trade, piso diário fixo (banca de início do dia × 0,94, reset Europe/Lisbon; sem pausa por losses, sem outro limite nem teto de lucro; caps de exposição mantêm-se). (crítico/baixo)
3. Paper trading: abrir/fechar, PnL sessão, pós-trade automático no diário. (alto/médio)
4. Alertas (preço/zona/notícia) no telemóvel. (médio/médio)
5. MT5 real só no fim, Empresa Portugal, confirmação dupla + emergency close. (alto/alto)

## Não fazer
- Copy trading/social/mapa global: ocupam ecrã, não melhoram a decisão dela.
- Mais módulos antes do veredito funcionar com dados reais.
