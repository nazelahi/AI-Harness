/**
 * Standardized Signal & Execution Contract for Calibrain
 * Ensures 100% strict type safety across Gemini, Decision Engine, Binance Execution, and UI.
 */

export type Direction = "LONG" | "SHORT" | "FLAT";

export type ExecutionState =
  | "SIGNAL_RECEIVED"
  | "VALIDATING"
  | "REJECTED"
  | "APPROVED"
  | "ORDER_SUBMITTED"
  | "PARTIALLY_FILLED"
  | "FILLED"
  | "PROTECTION_PENDING"
  | "PROTECTED"
  | "CLOSING"
  | "CLOSED"
  | "FAILED"
  | "RECONCILIATION_REQUIRED";

export interface TradingSignal {
  signalId: string;
  symbol: string;
  timeframe: string;
  direction: Direction;
  generatedAt: number;
  marketSnapshotTimestamp: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  confidence: number;
  longProbability: number;
  shortProbability: number;
  expectedValue: number;
  riskRewardRatio: number;
  modelId: string;
  modelRequestId: string;
  strategyId: string;
  executionEligibility: boolean;
  rejectionReasons: string[];
}

export interface ExecutionRecord {
  executionId: string;
  signalId: string;
  symbol: string;
  direction: Direction;
  state: ExecutionState;
  requestedQuantity: number;
  filledQuantity: number;
  averageFillPrice: number;
  orderId?: string;
  clientOrderId?: string;
  stopLossOrderId?: string;
  takeProfitOrderId?: string;
  leverage: number;
  createdAt: number;
  updatedAt: number;
  error?: string;
  reconciliationRequired: boolean;
  attempts: number;
}

/**
 * Validates a signal contract at runtime before decision evaluation or execution.
 */
export function validateSignalContract(signal: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!signal || typeof signal !== "object") {
    return { valid: false, errors: ["Signal is null or not an object"] };
  }

  const s = signal as Record<string, unknown>;

  if (typeof s.signalId !== "string" || !s.signalId.trim()) errors.push("Missing or invalid signalId");
  if (typeof s.symbol !== "string" || !s.symbol.trim()) errors.push("Missing or invalid symbol");
  if (typeof s.timeframe !== "string" || !s.timeframe.trim()) errors.push("Missing or invalid timeframe");
  if (!["LONG", "SHORT", "FLAT"].includes(s.direction as string)) {
    errors.push("Direction must be LONG, SHORT, or FLAT");
  }
  if (typeof s.entryPrice !== "number" || isNaN(s.entryPrice) || s.entryPrice <= 0) {
    errors.push("Invalid entryPrice");
  }
  if (typeof s.stopLoss !== "number" || isNaN(s.stopLoss) || s.stopLoss < 0) {
    errors.push("Invalid stopLoss");
  }
  if (typeof s.takeProfit !== "number" || isNaN(s.takeProfit) || s.takeProfit < 0) {
    errors.push("Invalid takeProfit");
  }
  if (typeof s.confidence !== "number" || isNaN(s.confidence) || s.confidence < 0 || s.confidence > 1) {
    errors.push("Invalid confidence (must be 0-1)");
  }
  if (typeof s.expectedValue !== "number" || isNaN(s.expectedValue)) {
    errors.push("Invalid expectedValue");
  }
  if (typeof s.executionEligibility !== "boolean") {
    errors.push("executionEligibility must be boolean");
  }
  if (!Array.isArray(s.rejectionReasons)) {
    errors.push("rejectionReasons must be an array");
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Converts internal normalized direction to Binance exchange side.
 */
export function directionToBinanceSide(direction: "LONG" | "SHORT", action: "OPEN" | "CLOSE"): "BUY" | "SELL" {
  if (action === "OPEN") {
    return direction === "LONG" ? "BUY" : "SELL";
  } else {
    // CLOSE
    return direction === "LONG" ? "SELL" : "BUY";
  }
}

/**
 * Validates allowed state transitions for the execution lifecycle.
 */
const VALID_TRANSITIONS: Record<ExecutionState, ExecutionState[]> = {
  SIGNAL_RECEIVED: ["VALIDATING", "REJECTED"],
  VALIDATING: ["APPROVED", "REJECTED", "FAILED"],
  REJECTED: [],
  APPROVED: ["ORDER_SUBMITTED", "FAILED"],
  ORDER_SUBMITTED: ["PARTIALLY_FILLED", "FILLED", "FAILED", "RECONCILIATION_REQUIRED"],
  PARTIALLY_FILLED: ["FILLED", "CLOSING", "FAILED", "RECONCILIATION_REQUIRED"],
  FILLED: ["PROTECTION_PENDING", "CLOSING", "RECONCILIATION_REQUIRED"],
  PROTECTION_PENDING: ["PROTECTED", "FAILED", "RECONCILIATION_REQUIRED"],
  PROTECTED: ["CLOSING", "RECONCILIATION_REQUIRED"],
  CLOSING: ["CLOSED", "RECONCILIATION_REQUIRED", "FAILED"],
  CLOSED: [],
  FAILED: ["RECONCILIATION_REQUIRED"],
  RECONCILIATION_REQUIRED: ["APPROVED", "CLOSED", "FAILED"],
};

export function canTransition(currentState: ExecutionState, nextState: ExecutionState): boolean {
  const allowed = VALID_TRANSITIONS[currentState] || [];
  return allowed.includes(nextState);
}
