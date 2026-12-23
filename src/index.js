// The public entry point. Everything exported here is meant to be imported
// by an integration; other files under src are internal and may move.

export { ConsequenceRail, ALLOWED_TRANSITIONS, ASSURANCE_MODES } from "./rail.js";
export { completeAction, finishAction, runAction } from "./run-action.js";
export { defineConnector, NoEffectError } from "./connector-kit.js";
export { checkConnector } from "./connector-check.js";
export { defineActionClass } from "./action-classes.js";
export { RailError, UnknownExecutionError, UnknownRemedyError } from "./errors.js";

export { McpGateway, MCP_META_AUTHORIZATION, MCP_META_IDEMPOTENCY_KEY } from "./mcp-gateway.js";
export { createMcpHttpServer } from "./mcp-http.js";

export { createAuthorizationDecision, verifyAuthorizationDecision } from "./authorization.js";
export { createSigner, verifyArtifact } from "./signing.js";
export { verifyBundle, verifySettlementArtifact, verifyChainCheckpoint } from "./verify.js";
export { digest } from "./canonical.js";

export { FileEventStore } from "./file-event-store.js";
export { FilePermitLedger } from "./permit-ledger.js";
export { ManualClock, SystemClock } from "./clock.js";
export { VERSION } from "./version.js";

// Public demonstration keys. Anyone can derive them, so they prove nothing.
export {
  createDemoAuthorizerSigner,
  createDemoConnectorSigner,
  createDemoSigner,
  demoAuthorizerTrustedKeys,
  demoTrustedKeys,
} from "./signing.js";
