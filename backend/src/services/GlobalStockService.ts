import { db } from "../config/database.js";
import { redis } from "../config/redis.js";
import { StockMarket, round2 } from "../core/economy/Stocks.js";

// Comisión de corretaje: MISMO porcentaje y MISMO criterio en compra y venta.
// Compra: coste = valor × (1 + TRADE_FEE). Venta: ingresos = valor × (1 − TRADE_FEE).
const TRADE_FEE = 0.005; // 0.5% comisión

export interface TradeResult {
  success: boolean;
  price?: number;
  cost?: number;
  proceeds?: number;
  error?: string;
}

export class GlobalStockService {
  // Instancia ÚNICA del mercado compartida entre todos los jugadores
  private globalMarket: StockMarket;
  private initialized = false;

  constructor(market?: StockMarket) {
    this.globalMarket = market ?? new StockMarket();
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    // Intentar restaurar precios del día más reciente guardado.
    // Un fallo de BD NO debe impedir que el mercado opere con sus precios
    // en memoria: se degradan a los precios por defecto del motor.
    try {
      const result = await db.query(
        `SELECT ticker, price FROM global_stock_prices
         WHERE game_day = (SELECT MAX(game_day) FROM global_stock_prices)
         ORDER BY ticker`
      );
      if (result.rows.length > 0) {
        for (const row of result.rows) {
          this.globalMarket.setPrice?.(row.ticker, parseFloat(row.price));
        }
      }
    } catch (err) {
      console.error("GlobalStockService: no se pudo restaurar precios de BD, usando precios en memoria:", err);
    }
    console.log("📈 GlobalStockService initialized");
  }

  getMarket(): StockMarket {
    return this.globalMarket;
  }

  getListings() {
    return this.globalMarket.getListings?.() ?? [];
  }

  getPriceMap(): Record<string, number> {
    const listings = this.getListings();
    const map: Record<string, number> = {};
    for (const l of listings) map[l.ticker] = l.price;
    return map;
  }

  async executeTrade(
    userId: string,
    username: string,
    action: "buy" | "sell",
    ticker: string,
    shares: number,
    gameDay: number,
    io?: any
  ): Promise<TradeResult> {
    const listing = this.globalMarket.getListing?.(ticker);
    if (!listing) return { success: false, error: "Ticker not found" };
    if (shares <= 0) return { success: false, error: "Invalid share count" };

    // Precio de referencia ANTES del impacto
    const referencePrice = listing.price;
    const marketCap = listing.marketCap ?? referencePrice * 1_000_000;

    // Impacto en precio: 0.1% por cada 1% del market cap negociado
    const impactFraction = (shares * referencePrice) / marketCap * 0.001;

    // El motor aplica el impacto y fija el resultado como NUEVO precio
    // corriente. Impactos repetidos el mismo día se acumulan porque cada
    // operación parte del listing.price dejado por la anterior.
    const executedPrice = this.globalMarket.applyTradeImpact(
      ticker,
      action,
      impactFraction
    );

    // Todas las cifras de la operación se calculan sobre el MISMO precio
    // de ejecución (post-impacto) y con el MISMO criterio de comisión.
    const tradeValue = round2(shares * executedPrice);
    const isPublic = tradeValue > marketCap * 0.01; // trades > 1% market cap son públicos

    // ── Persistencia best-effort ─────────────────────────────────────
    // Un fallo de BD nunca revierte el impacto en memoria: el precio
    // corriente, la caché y el broadcast deben permanecer coherentes.
    try {
      await db.query(
        `INSERT INTO stock_transactions_log
           (user_id, username, ticker, action, shares, price_per_share, total_value, market_impact, is_public, game_day)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [userId, username, ticker, action, shares, executedPrice, tradeValue, impactFraction, isPublic, gameDay]
      );

      // El precio guardado es el precio POST-impacto (mismo que memoria/caché)
      await db.query(
        `INSERT INTO global_stock_prices (ticker, game_day, price, player_buy_volume, player_sell_volume)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (ticker, game_day) DO UPDATE SET
           price = EXCLUDED.price,
           player_buy_volume = global_stock_prices.player_buy_volume + $4,
           player_sell_volume = global_stock_prices.player_sell_volume + $5`,
        [
          ticker, gameDay, executedPrice,
          action === "buy" ? tradeValue : 0,
          action === "sell" ? tradeValue : 0,
        ]
      );
    } catch (err) {
      console.error("Stock DB error:", err);
    }

    // ── Caché Redis best-effort ──────────────────────────────────────
    // Si Redis falla, la operación sigue siendo exitosa y el precio en
    // memoria permanece como fuente de verdad; no se rompe la coherencia.
    try {
      await redis.hset("stock:prices", { [ticker]: executedPrice.toFixed(4) });
    } catch (err) {
      console.error("Stock Redis cache error:", err);
    }

    // ── Broadcast a todos los clientes conectados ────────────────────
    if (io) {
      io.emit("stock:price_update", { [ticker]: executedPrice });
      if (isPublic) {
        io.emit("stock:big_trade", {
          username,
          ticker,
          action,
          shares,
          total: tradeValue,
        });
      }
    }

    if (action === "buy") {
      const cost = round2(tradeValue * (1 + TRADE_FEE));
      return { success: true, price: executedPrice, cost };
    }
    const proceeds = round2(tradeValue * (1 - TRADE_FEE));
    return { success: true, price: executedPrice, proceeds };
  }

  // Avanza el mercado un día de juego (llamado desde globalGameLoop).
  // El motor toma el precio corriente (con impactos incluidos) como cierre
  // previo y evoluciona a partir de él — nunca lo sobrescribe con un valor
  // antiguo. Sin fase económica se usa el drift "stable", sin romper el ciclo.
  advanceDay(gameDay: number, economicPhase?: string | null): void {
    this.globalMarket.update?.(gameDay, economicPhase ?? null);
  }
}

export const globalStockService = new GlobalStockService();
