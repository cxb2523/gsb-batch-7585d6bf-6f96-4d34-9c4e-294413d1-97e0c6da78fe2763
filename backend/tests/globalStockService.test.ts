import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { StockMarket } from "../src/core/economy/Stocks.js";
import { GlobalStockService } from "../src/services/GlobalStockService.js";
import { db } from "../src/config/database.js";
import { redis } from "../src/config/redis.js";

// RNG determinista SIN ruido: devuelve la media de la distribución.
// Con phase "stable" (drift +0.001) el avance de día sólo puede mover el
// precio al alza (más la leve reversión a la media), lo que hace que los
// tests de "no retroceso" sean reproducibles.
const noiselessGaussian = (mean: number): number => mean;

const TICKER = "NXS";
const FEE = 0.005;

// Redis guarda el precio con 4 decimales (toFixed(4)), así que la caché se
// compara con esa tolerancia; memoria y BD conservan precisión completa.
const CACHE_EPS = 1e-4;

interface PriceRow {
  ticker: string;
  game_day: number;
  price: number;
  player_buy_volume: number;
  player_sell_volume: number;
}

interface LogRow {
  ticker: string;
  action: string;
  shares: number;
  price_per_share: number;
  total_value: number;
  game_day: number;
}

// Sustitutos mínimos de las dependencias externas. Nunca abren conexiones:
// los singletons reales de pg/ioredis ya existen (lazy), aquí se sobreescriben
// sus métodos para simular éxito o fallo controlado.
function installFakes(opts: { dbFail?: boolean; redisFail?: boolean } = {}) {
  const priceRows = new Map<string, PriceRow>();
  const logRows: LogRow[] = [];
  const cache = new Map<string, string>();
  const broadcasts: any[] = [];

  const originalDbQuery = db.query.bind(db);
  const originalHset = redis.hset.bind(redis);

  (db as any).query = async (text: string, params?: any[]) => {
    if (opts.dbFail) throw new Error("simulated database outage");
    if (text.includes("INSERT INTO stock_transactions_log")) {
      logRows.push({
        ticker: params![2],
        action: params![3],
        shares: params![4],
        price_per_share: params![5],
        total_value: params![6],
        game_day: params![9],
      });
      return { rows: [] };
    }
    if (text.includes("INSERT INTO global_stock_prices")) {
      const [ticker, gameDay, price, buyVol, sellVol] = params!;
      const key = `${ticker}:${gameDay}`;
      const existing = priceRows.get(key);
      priceRows.set(key, existing
        ? { ...existing, price, player_buy_volume: existing.player_buy_volume + buyVol,
            player_sell_volume: existing.player_sell_volume + sellVol }
        : { ticker, game_day: gameDay, price, player_buy_volume: buyVol, player_sell_volume: sellVol });
      return { rows: [] };
    }
    if (text.includes("SELECT ticker, price FROM global_stock_prices")) {
      return { rows: [...priceRows.values()].map((r) => ({ ticker: r.ticker, price: String(r.price) })) };
    }
    return { rows: [] };
  };

  (redis as any).hset = async (_key: string, fieldMap: Record<string, string>) => {
    if (opts.redisFail) throw new Error("simulated redis outage");
    for (const [field, value] of Object.entries(fieldMap)) cache.set(field, value);
    return Object.keys(fieldMap).length;
  };

  const fakeIo = {
    emit: (event: string, payload: any) => broadcasts.push({ event, payload }),
  };

  const restore = () => {
    (db as any).query = originalDbQuery;
    (redis as any).hset = originalHset;
  };

  return {
    priceRows,
    logRows,
    cache,
    broadcasts,
    fakeIo,
    restore,
  };
}

let fakes: ReturnType<typeof installFakes>;

beforeEach(() => {
  fakes = installFakes();
});

test("compra + avance de día: el precio no retrocede y BD/Redis coinciden con memoria", async () => {
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);
  const priceAfterInit = market.getListing(TICKER)!.price;

  const result = await service.executeTrade(
    "user-1", "alice", "buy", TICKER, 1000, 1, fakes.fakeIo
  );

  assert.equal(result.success, true);
  const listing = market.getListing(TICKER)!;
  const memPrice = listing.price;

  // El impacto eleva el precio sobre el valor inicial
  assert.ok(memPrice > priceAfterInit, "el impacto de compra debe subir el precio en memoria");
  // El precio devuelto al cliente es el precio de ejecución post-impacto
  assert.ok(Math.abs((result.price ?? 0) - memPrice) < 1e-9);
  // Coste = valor de ejecución × (1 + comisión), mismo precio que memoria
  const expectedCost = Math.round(1000 * memPrice * (1 + FEE) * 100) / 100;
  assert.ok(Math.abs((result.cost ?? 0) - expectedCost) < 1e-9);

  // Inmediatamente tras la operación: BD y Redis reflejan el precio post-impacto
  const dbRow = fakes.priceRows.get(`${TICKER}:1`)!;
  assert.ok(dbRow, "debe existir fila de precio en BD para el día");
  assert.ok(Math.abs(dbRow.price - memPrice) < 1e-9, "la BD guarda el precio post-impacto");
  const cached = parseFloat(fakes.cache.get(TICKER)!);
  assert.ok(Math.abs(cached - memPrice) < CACHE_EPS, "Redis cachea el mismo precio que memoria");
  assert.equal(fakes.logRows.length, 1);
  assert.ok(
    Math.abs(fakes.logRows[0]!.price_per_share - memPrice) < 1e-9,
    "el log de transacciones registra el precio de ejecución post-impacto"
  );
  // El broadcast lleva el mismo precio
  const priceUpdate = fakes.broadcasts.find((b) => b.event === "stock:price_update");
  assert.ok(priceUpdate);
  assert.ok(Math.abs(priceUpdate.payload[TICKER] - memPrice) < 1e-9);

  // Avance de día: el precio impactado pasa a ser el cierre previo y la
  // evolución parte de él. Con drift estable y sin ruido, el precio sube.
  const impactedPrice = memPrice;
  service.advanceDay(2);
  const nextDayPrice = market.getListing(TICKER)!.price;

  assert.equal(market.getListing(TICKER)!.previousClose, impactedPrice);
  assert.ok(
    nextDayPrice >= impactedPrice,
    `el precio tras avanzar día (${nextDayPrice}) no debe retroceder por debajo del precio impactado (${impactedPrice})`
  );
});

test("dos compras el mismo día: la segunda se ejecuta sobre el precio ya impactado por la primera", async () => {
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);

  const before = market.getListing(TICKER)!.price;

  const first = await service.executeTrade("u", "bob", "buy", TICKER, 500, 5, fakes.fakeIo);
  const afterFirst = market.getListing(TICKER)!.price;
  assert.ok(afterFirst > before);
  assert.ok(Math.abs((first.price ?? 0) - afterFirst) < 1e-9);

  const second = await service.executeTrade("u", "bob", "buy", TICKER, 500, 5, fakes.fakeIo);
  const afterSecond = market.getListing(TICKER)!.price;

  // La segunda operación parte del precio dejado por la primera
  assert.ok(
    Math.abs((second.price ?? 0) - afterSecond) < 1e-9,
    "el precio devuelto de la segunda operación es su precio de ejecución"
  );
  assert.ok(afterSecond > afterFirst, "el impacto se acumula dentro del mismo día");

  // Reconstrucción manual de los impactos esperados
  const cap = market.getListing(TICKER)!.marketCap;
  const firstImpact = ((500 * before) / cap) * 0.001;
  const expectedAfterFirst = before * (1 + firstImpact);
  const secondImpact = ((500 * expectedAfterFirst) / cap) * 0.001;
  const expectedAfterSecond = expectedAfterFirst * (1 + secondImpact);
  assert.ok(Math.abs(afterFirst - expectedAfterFirst) < 1e-9);
  assert.ok(Math.abs(afterSecond - expectedAfterSecond) < 1e-9);

  // Misma fila (ticker, día) actualizada con el precio final y volumen acumulado
  const row = fakes.priceRows.get(`${TICKER}:5`)!;
  assert.ok(Math.abs(row.price - afterSecond) < 1e-9);
  assert.ok(row.player_buy_volume > 0);
  assert.equal(fakes.logRows.length, 2);
  // La caché y el broadcast contienen el último precio
  assert.ok(Math.abs(parseFloat(fakes.cache.get(TICKER)!) - afterSecond) < CACHE_EPS);
});

test("caída de BD: la operación sigue siendo exitosa y caché == memoria", async () => {
  const failing = installFakes({ dbFail: true });
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);

  const result = await service.executeTrade(
    "u", "carol", "buy", TICKER, 250, 1, failing.fakeIo
  );

  assert.equal(result.success, true, "un fallo de persistencia no debe tumbar la operación");
  const memPrice = market.getListing(TICKER)!.price;
  assert.ok(memPrice > 0);
  assert.ok(Math.abs((result.price ?? 0) - memPrice) < 1e-9);
  // No se escribió nada en BD...
  assert.equal(failing.priceRows.size, 0);
  assert.equal(failing.logRows.length, 0);
  // ...pero la caché refleja exactamente el precio en memoria
  assert.ok(Math.abs(parseFloat(failing.cache.get(TICKER)!) - memPrice) < CACHE_EPS);
  // y el broadcast también
  const update = failing.broadcasts.find((b) => b.event === "stock:price_update");
  assert.ok(Math.abs(update.payload[TICKER] - memPrice) < 1e-9);

  // El servicio sigue operativo para operaciones posteriores
  const again = await service.executeTrade("u", "carol", "sell", TICKER, 100, 1, failing.fakeIo);
  assert.equal(again.success, true);
  assert.ok(Math.abs((again.price ?? 0) - market.getListing(TICKER)!.price) < 1e-9);
});

test("caída de Redis: la operación tiene éxito, memoria y BD siguen coherentes", async () => {
  const failing = installFakes({ redisFail: true });
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);

  const result = await service.executeTrade(
    "u", "erin", "buy", TICKER, 150, 1, failing.fakeIo
  );

  assert.equal(result.success, true, "un fallo de Redis no debe rechazar la operación");
  const memPrice = market.getListing(TICKER)!.price;
  assert.ok(Math.abs((result.price ?? 0) - memPrice) < 1e-9);
  // La BD sí recibió el precio post-impacto...
  const row = failing.priceRows.get(`${TICKER}:1`)!;
  assert.ok(Math.abs(row.price - memPrice) < 1e-9);
  // ...la caché no se tocó, pero el broadcast con el precio correcto salió igual
  assert.equal(failing.cache.has(TICKER), false);
  const update = failing.broadcasts.find((b) => b.event === "stock:price_update");
  assert.ok(Math.abs(update.payload[TICKER] - memPrice) < 1e-9);
  failing.restore();
});

test("init con BD caída: el mercado arranca con precios en memoria sin lanzar", async () => {
  const failing = installFakes({ dbFail: true });
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);

  await assert.doesNotReject(() => service.init());
  assert.ok(market.getListing(TICKER)!.price > 0);
  failing.restore();
});

test("venta: proceeds y comisión con el mismo criterio simétrico que la compra", async () => {
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);
  const before = market.getListing(TICKER)!.price;

  const result = await service.executeTrade("u", "dave", "sell", TICKER, 300, 2, fakes.fakeIo);
  assert.equal(result.success, true);

  const memPrice = market.getListing(TICKER)!.price;
  assert.ok(memPrice < before, "la venta deprime el precio");
  assert.ok(Math.abs((result.price ?? 0) - memPrice) < 1e-9);
  const expectedProceeds = Math.round(300 * memPrice * (1 - FEE) * 100) / 100;
  assert.ok(Math.abs((result.proceeds ?? 0) - expectedProceeds) < 1e-9);
  assert.equal(result.cost, undefined);

  const row = fakes.priceRows.get(`${TICKER}:2`)!;
  assert.ok(Math.abs(row.price - memPrice) < 1e-9);
  assert.ok(row.player_sell_volume > 0);
  assert.equal(row.player_buy_volume, 0);
});

test("avance de día sin fase económica: usa drift stable y no lanza", async () => {
  const market = new StockMarket(noiselessGaussian);
  const service = new GlobalStockService(market);
  const before = market.getListing(TICKER)!.price;

  assert.doesNotThrow(() => service.advanceDay(91)); // fase ausente (undefined)
  assert.equal(market.getListing(TICKER)!.previousClose, before);

  // Una fase desconocida también cae al comportamiento estable, sin romper
  assert.doesNotThrow(() => service.advanceDay(92, "phase_inexistente" as any));
  assert.ok(market.getListing(TICKER)!.price > 0);
});
