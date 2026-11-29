import type { NormalizedReport } from "../../models/NormalizedReport.js";
import type { ReportInsights } from "../../models/ReportInsights.js";
import type { ReportSemanticSummary } from "../services/reportSemanticsService.js";
import type { MessageRole } from "../storage/types.js";

export interface AiHistoryMessage {
  role: MessageRole;
  content: string;
}

export interface AiGenerationInput {
  /** The message the user just sent; kept for history and the mock provider. */
  question: string;
  /**
   * The report-grounded question resolved by the scope gate. Follow-ups such as
   * "explain that more simply" reuse the earlier in-scope question here.
   */
  effectiveQuestion?: string;
  report: NormalizedReport;
  semantics: ReportSemanticSummary;
  insights: ReportInsights;
  history: AiHistoryMessage[];
}

/**
 * The boundary between the backend and whichever model powers the chat.
 *
 * Implementations are selected with the AI_PROVIDER environment variable.
 * Keeping this interface small means a hosted model, a local model, or a
 * fine-tuned model can be swapped in without touching the conversation code.
 */
export interface AiProvider {
  readonly name: string;
  generateReply(input: AiGenerationInput): Promise<string>;
}
