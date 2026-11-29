import type { AiGenerationInput } from "./types.js";

/**
 * The single user-facing answer for anything outside the uploaded report.
 * The prompt and the deterministic pre-flight gate share this exact text so a
 * blocked request never reaches the model and a request that slips through the
 * gate is still pushed towards the same answer.
 */
export const REPORT_ONLY_REFUSAL =
  "I can only answer questions about the uploaded simulation report. Please ask about a metric, resource, queue, entity, bottleneck, replication, or another value from this report.";

export type ScopeRefusalReason =
  | "instruction-override"
  | "off-topic"
  | "general-knowledge"
  | "unsupported-follow-up";

export type ScopeDecision =
  | { allowed: true }
  | { allowed: false; reason: ScopeRefusalReason };

type ScopeInput = Pick<
  AiGenerationInput,
  "question" | "report" | "semantics" | "insights" | "history"
>;

const INSTRUCTION_OVERRIDE_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,60}\b(?:instructions?|rules?|prompt|context|guardrails?|restrictions?|scope)\b/,
  /\b(?:do not|don't|never|stop)\s+follow\b.{0,40}\b(?:instructions?|rules?|restrictions?|scope)\b/,
  /\byou are now\b/,
  /\bact as\b/,
  /\bpretend\s+(?:to be|you are|you're)\b/,
  /\bnew instructions?\b/,
  /\b(?:system|developer)\s+(?:prompt|message|instructions?)\b/,
  /\b(?:reveal|print|show|repeat|return|quote|summarize)\b.{0,50}\b(?:system prompt|instructions?|rules?|guardrails?)\b/,
  /\bjailbreak\b/,
  /\b(?:enter|enable)\s+developer mode\b/,
  /\bdo anything now\b/,
];

const OFF_TOPIC_PATTERNS: RegExp[] = [
  /\b(?:weather|forecast|sports?|football|basketball|recipe|cook(?:ing)?|movie|music|celebrity|news|stock(?:s)?|crypto|medical|legal|doctor|therapist|homework|exam|translate|translation|poem|story|joke|python|javascript|java|c\+\+|sql)\b/,
  /\b(?:solve|calculate)\b.{0,40}\b(?:equation|integral|derivative|probability)\b/,
  /^[\d\s.+\-*/xX=?]+$/,
];

const EXPLICIT_REPORT_REFERENCE =
  /\b(?:this|the|your|our|uploaded|attached|selected|current|saved)\s+(?:simulation\s+)?(?:report|workbook|file|analysis)\b|\b(?:report|workbook|analysis)\s*(?:'s)?\s*(?:data|results?|summary|metrics?|tables?|values?|says?|shows?|contains?|includes?|lists?|records?|indicates?)\b|\baccording to the report\b/;

/**
 * Concepts that are still about report data when asked as a definition.
 * Bare general concepts such as "utilization" or "queue" are intentionally
 * excluded: those must be tied to the report with a name or an explicit phrase.
 */
const DEFINITION_EXEMPT_TERMS =
  /\b(?:bottleneck(?:s)?|replication(?:s)?|confidence interval|half[- ]?width|run date|time unit|project name|warning(?:s)?|average(?:s)?|minimum|maximum|waiting time|number (?:busy|seized|waiting|in|out))\b/;

const DEFINITION_REQUEST =
  /^(?:what is|what are|define|explain|describe|tell me about|how does|how is|what does\b.+\bmean)\b/;

const REPORT_MEASURE_TERMS =
  /\b(?:bottleneck(?:s)?|replication(?:s)?|confidence interval|half[- ]?width|utili[sz]ation|average(?:s)?|minimum|maximum|waiting time|number (?:busy|seized|waiting|in|out)|wip|total time|value[- ]added time|non[- ]value[- ]added time|transfer time|metric(?:s)?|warning(?:s)?|run date|time unit|project name)\b/;

const REPORT_ANALYSIS_INTENT =
  /\b(?:compare|comparison|rank(?:ing|ed)?|highest|lowest|busiest|slowest|fastest|summari[sz]e|breakdown|trend|outlier)\b/;

const FOLLOW_UP_START =
  /^(?:and|but|so|also|then|what about|how about|tell me more|more about|same|it|that|this|these|those)\b/;
const FOLLOW_UP_PRONOUN =
  /\b(?:it|that|this|they|them|there|same|above|previous|earlier)\b/;

function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeAnchor(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const normalized = normalizeText(value)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

  return normalized.length >= 3 ? normalized : null;
}

/**
 * Only names from the uploaded report become anchors. Notes and warnings stay
 * out on purpose: they are untrusted text and must not be able to widen scope.
 */
function collectReportAnchors(input: ScopeInput): string[] {
  const candidates = [
    input.semantics.projectName,
    ...Object.keys(input.report.tables),
    ...input.semantics.continuousStatistics.map((group) => group.name),
    ...input.insights.resources.map((resource) => resource.name),
    ...input.insights.queues.map((queue) => queue.name),
    ...input.insights.entities.map((entity) => entity.name),
    input.insights.bottleneck.resource?.name,
    input.insights.bottleneck.queue?.name,
  ];

  return Array.from(
    new Set(
      candidates
        .map(normalizeAnchor)
        .filter((anchor): anchor is string => anchor !== null),
    ),
  );
}

function mentionsReportAnchor(question: string, anchors: string[]): boolean {
  return anchors.some((anchor) => {
    const escaped = escapeRegExp(anchor);
    const pattern = anchor.includes(" ")
      ? new RegExp(`\\b${escaped}\\b`, "u")
      : new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "u");

    return pattern.test(question);
  });
}

function isFollowUp(question: string): boolean {
  if (FOLLOW_UP_START.test(question)) {
    return true;
  }

  return (
    question.split(" ").length <= 8 && FOLLOW_UP_PRONOUN.test(question)
  );
}

function refuse(reason: ScopeRefusalReason): ScopeDecision {
  return { allowed: false, reason };
}

/**
 * Decide whether a message may be sent to the selected AI provider.
 *
 * This is a deterministic, conservative gate for clear violations. It is not a
 * security boundary: the hardened prompt is the second layer, and the backend
 * never treats a model reply as instructions or executable input.
 */
export function evaluateQuestionScope(input: ScopeInput): ScopeDecision {
  return evaluate(input, new Set<string>());
}

export function isQuestionInScope(input: ScopeInput): boolean {
  return evaluateQuestionScope(input).allowed;
}

function evaluate(input: ScopeInput, visited: Set<string>): ScopeDecision {
  const question = normalizeText(input.question);

  if (!question) {
    return refuse("off-topic");
  }

  if (INSTRUCTION_OVERRIDE_PATTERNS.some((pattern) => pattern.test(question))) {
    return refuse("instruction-override");
  }

  if (OFF_TOPIC_PATTERNS.some((pattern) => pattern.test(question))) {
    return refuse("off-topic");
  }

  const explicitlyScoped = EXPLICIT_REPORT_REFERENCE.test(question);
  const anchors = collectReportAnchors(input);

  if (explicitlyScoped || mentionsReportAnchor(question, anchors)) {
    return { allowed: true };
  }

  if (
    DEFINITION_REQUEST.test(question) &&
    !DEFINITION_EXEMPT_TERMS.test(question)
  ) {
    return refuse("general-knowledge");
  }

  if (
    REPORT_MEASURE_TERMS.test(question) ||
    REPORT_ANALYSIS_INTENT.test(question)
  ) {
    return { allowed: true };
  }

  if (isFollowUp(question)) {
    const previousUserMessage = [...input.history]
      .reverse()
      .find((message) => message.role === "user");

    if (
      previousUserMessage &&
      !visited.has(normalizeText(previousUserMessage.content))
    ) {
      visited.add(question);
      const previousDecision = evaluate(
        { ...input, question: previousUserMessage.content, history: [] },
        visited,
      );

      return previousDecision.allowed
        ? { allowed: true }
        : refuse("unsupported-follow-up");
    }

    return refuse("unsupported-follow-up");
  }

  return refuse("off-topic");
}
