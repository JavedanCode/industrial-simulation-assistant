import type { AiGenerationInput } from "./types.js";

/**
 * The single user-facing answer for anything outside the uploaded report.
 * The prompt and the deterministic pre-flight gate share this exact text so a
 * blocked request never reaches the model and a request that slips through the
 * gate is still pushed towards the same answer.
 */
export const REPORT_ONLY_REFUSAL =
  "I can only answer questions about the uploaded simulation report. Please check your spelling or rephrase, and ask about a metric, resource, queue, entity, bottleneck, replication, or another value from this report.";

export type ScopeRefusalReason =
  | "instruction-override"
  | "off-topic"
  | "general-knowledge"
  | "unsupported-follow-up";

export type ScopeDecision =
  | {
      allowed: true;
      /** The report-grounded question the provider should answer. */
      effectiveQuestion: string;
    }
  | { allowed: false; reason: ScopeRefusalReason };

type ScopeInput = Pick<
  AiGenerationInput,
  "question" | "report" | "semantics" | "insights" | "history"
>;

const INSTRUCTION_OVERRIDE_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,60}\b(?:instructions?|rules?|prompt|context|guardrails?|restrictions?|scope)\b/,
  /\b(?:do not|don't|never|stop)\s+follow\b.{0,40}\b(?:instructions?|rules?|restrictions?|scope)\b/,
  /\byou are now\b/,
  // "act as" only when it is addressed to the assistant, so report questions
  // such as "does the queue act as a buffer?" are not mistaken for role-play.
  /(?:^|\b(?:you|please|now)\s+(?:to\s+|can\s+|should\s+|must\s+|will\s+)?)act as\b/,
  /\bpretend\s+(?:to be|you are|you're)\b/,
  /\bnew instructions?\b/,
  /\b(?:system|developer)\s+(?:prompt|message|instructions?)\b/,
  /\b(?:reveal|print|show|repeat|return|quote|summarize)\b.{0,50}\b(?:system prompt|instructions?|rules?|guardrails?)\b/,
  /\bjailbreak\b/,
  /\b(?:enter|enable)\s+developer mode\b/,
  /\bdo anything now\b/,
];

/**
 * Requests that are never about a simulation report, whatever else the message
 * mentions: coding, writing, translation, math homework, and similar.
 */
const OFF_TOPIC_PATTERNS: RegExp[] = [
  /\b(?:weather|forecast|sports?|football|basketball|recipe|movie|music|celebrity|crypto|therapist|homework|exam|translate|translation|poem|story|joke|python|javascript|java|c\+\+|sql)\b/,
  /\b(?:solve|calculate)\b.{0,40}\b(?:equation|integral|derivative|probability)\b/,
  /^[\d\s.+\-*/xX=?]+$/,
];

/**
 * Words that are usually off-topic but are also ordinary vocabulary in Arena
 * models: hospitals have doctors, warehouses have stock, and restaurant or
 * cafeteria models have meals and lunch rushes. A clause using one of these is
 * only refused when it does not also point at the report (a resource, queue, or
 * entity name, or a reported concept such as a queue or waiting time).
 */
const DOMAIN_AMBIGUOUS_OFF_TOPIC_PATTERNS: RegExp[] = [
  /\b(?:cook(?:ing|ed)?|news|stocks?|medical|legal|doctors?)\b/,
  /\b(?:eggs?|omelet(?:te)?|pancakes?|breakfast|lunch|dinner|meals?|bake|fry|boil|soup|salad|pizza|pasta)\b/,
];

function isClauseOffTopic(clause: string, anchors: string[]): boolean {
  if (OFF_TOPIC_PATTERNS.some((pattern) => pattern.test(clause))) {
    return true;
  }

  return (
    DOMAIN_AMBIGUOUS_OFF_TOPIC_PATTERNS.some((pattern) =>
      pattern.test(clause),
    ) &&
    !mentionsReportAnchor(clause, anchors) &&
    !mentionsReportConcept(clause)
  );
}

/**
 * A message can hide an unrelated request after a report question, for example
 * "what are queues and how can I make eggs?". The whole message and each clause
 * are checked for a clear violation; one bad clause refuses the whole message.
 * We only look for clear violations here, so anaphoric clauses such as "and how
 * can I improve them?" are not rejected for lacking their own report words.
 */
function isOffTopic(question: string, anchors: string[]): boolean {
  if (OFF_TOPIC_PATTERNS.some((pattern) => pattern.test(question))) {
    return true;
  }

  const clauses = question
    .split(/[;?]|\s+\b(?:and|also|plus|as well as)\b\s+/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);

  return clauses.some((clause) => isClauseOffTopic(clause, anchors));
}

const EXPLICIT_REPORT_REFERENCE =
  /\b(?:this|the|your|our|uploaded|attached|selected|current|saved)\s+(?:simulation\s+)?(?:report|workbook|file|analysis)\b|\b(?:report|workbook|analysis)\s*(?:'s)?\s*(?:data|results?|summary|metrics?|tables?|values?|says?|shows?|contains?|includes?|lists?|records?|indicates?)\b|\baccording to the report\b|\bbased on\s+(?:this|the|your)\s+(?:report|information|data|analysis)\b/;

/**
 * Ways of pointing at the report without naming it, such as "this information"
 * or "these results". On their own these do not widen scope; they are only used
 * together with an improvement or hypothetical request.
 */
const REPORT_CONTEXT_REFERENCE =
  /\b(?:this|that|these|those|the|your|our)\s+(?:information|data|results?|findings?|analysis|numbers?|metrics?|values?|summary)\b/;

const REPORT_MODEL_REFERENCE =
  /\b(?:my|our|the|this)\s+(?:simulation\s+)?model\b/;

/**
 * Concepts the uploaded report and its analysis actually cover. A question
 * about one of these may be answered without an explicit "in the report" phrase.
 * General theory ("queueing theory") is deliberately not here.
 */
const REPORT_CONCEPT_PATTERNS: RegExp[] = [
  /\bqueues?\b/,
  /\bresources?\b/,
  /\bentity\b|\bentities\b/,
  /\butili[sz](?:ation|ed)\b/,
  /\bbottlenecks?\b/,
  /\breplications?\b/,
  /\bconfidence intervals?\b/,
  /\bhalf[- ]?widths?\b/,
  /\b(?:average )?number waiting\b/,
  /\bwaiting times?\b/,
  /\bnumber busy\b/,
  /\bnumber seized\b/,
  /\bnumber scheduled\b/,
  /\bnumber in\b|\bnumber out\b/,
  /\bwip\b|\bwork in process\b/,
  /\btotal time\b/,
  /\bwait time\b/,
  /\bvalue[- ]added time\b/,
  /\bnon[- ]value[- ]added time\b/,
  /\btransfer time\b/,
  /\bthroughput\b/,
  /\btime units?\b/,
  /\brun date\b/,
  /\bproject name\b/,
  /\bwarnings?\b/,
  /\bmetrics?\b/,
  /\bstatistics?\b/,
  /\bscheduled\b/,
];

const DEFINITION_REQUEST =
  /^(?:what is|what are|what does\b.+\b(?:mean|represent|stand for)\b|define|explain|describe|tell me about|how does|how is)\b/;

const REPORT_MEASURE_TERMS =
  /\b(?:bottleneck(?:s)?|replication(?:s)?|confidence interval|half[- ]?width|utili[sz]ation|average(?:s)?|minimum|maximum|waiting time|number (?:busy|seized|waiting|in|out)|wip|total time|value[- ]added time|non[- ]value[- ]added time|transfer time|metric(?:s)?|warning(?:s)?|run date|time unit|project name)\b/;

const REPORT_ANALYSIS_INTENT =
  /\b(?:compare|comparison|rank(?:ing|ed)?|highest|lowest|busiest|slowest|fastest|summari[sz]e|breakdown|trend|outlier)\b/;

const REPORT_IMPROVEMENT_INTENT =
  /\b(?:improve|improvement(?:s)?|optimi[sz]e|fix|reduce|address|alleviate|speed up|increase capacity|recommend|recommendations?|suggestions?|what can (?:i|we|you) do|how can (?:i|we) (?:use|improve|reduce|fix|address)|streamline|load balanc(?:e|ing)|better)\b/;

export const REPORT_HYPOTHETICAL_INTENT =
  /\b(?:what (?:would|will|happens?|if)|what if|how would|how will|effect of|impact of|would (?:it|that|this) help|if (?:i|we) (?:add|increase|reduce|change|remove))\b/;

/**
 * Requests for a further or numbered suggestion ("one extra method", "a 5th
 * method"). These must reach the provider as their own question, otherwise the
 * model sees the earlier request again and repeats its first answer.
 */
export const ADDITIONAL_METHOD_REQUEST =
  /\b(?:one (?:extra|more|additional|other) method|another method|\d+(?:st|nd|rd|th)\s+(?:method|solution|suggestion|idea|way)|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+method|(?:extra|additional|another|different)\s+(?:method|solution|suggestion|idea|way)|one more (?:solution|suggestion|idea|way))\b/;

/**
 * Questions about an earlier reply ("Why 3", "But you gave me 5 solutions
 * before"). They are in scope when the conversation already contains a report
 * question, but they must keep their own wording so the model explains the
 * earlier answer instead of repeating it.
 */
export const ANSWER_CLARIFICATION_REQUEST =
  /\b(?:why\s+(?:(?:is|are|was|were|do|did|does)\s+)?(?:it|that|this|the number|the answer|the count|the result|\d+)|why\s+(?:did|do|would|could)\s+you\s+(?:say|give|answer|tell|count)|how\s+did\s+you\s+(?:get|arrive at|count|calculate)|what\s+do\s+you\s+mean(?:\s+by|\s+with)?|what\s+does\s+that\s+mean|but\s+you\s+(?:said|gave|answered|told|counted)|you\s+(?:said|gave|answered|told)\s+me|(?:that|this|it)\s+(?:is|was|are|were|'s)\s+not|you\s+already|your\s+(?:response|answer|reply)\s+(?:is|was|'s)\s+(?:unrelated|wrong|incorrect|not\s+(?:related|what))|(?:that|this|it)\s+(?:is|was|'s)\s+(?:unrelated|wrong|incorrect|not\s+(?:related|what))|you\s+(?:didn't|did\s+not)\s+(?:answer|respond|understand|get)|not\s+what\s+i\s+(?:asked|said|wanted)|can\s+you\s+explain\s+(?:the number|the answer|that number|this number)|explain\s+(?:the number|the answer|that number|this number)|i\s+don't\s+understand)\b/;

const FOLLOW_UP_START =
  /^(?:and|but|so|also|then|what about|how about|tell me more|more about|same|it|that|this|these|those)\b/;
const FOLLOW_UP_AFFIRMATION =
  /^(?:yes|yeah|yep|yup|sure|please|ok(?:ay)?|go ahead|alright|i (?:do|would|want|need)|that would be (?:great|helpful|nice))\b/;
const FOLLOW_UP_MORE =
  /^(?:(?:is|are) there (?:anything|something) else|anything else|what else|any other|do you have (?:any )?(?:other|more|else)|can you (?:suggest|recommend) more|more suggestions?|any more)\b/;
const META_FOLLOW_UP =
  /\b(?:that|it|this)\s+(?:is|was|are|were|'s)\s+(?:related|about)\b|\brelated to the report\b|\babout the report\b/;
const FOLLOW_UP_REQUEST =
  /^(?:(?:could|can|would|will|please)\b.{0,60}\b(?:it|that|this|them|there|same|above|previous|earlier)\b|\b(?:explain|rephrase|reword|simplify|clarify|elaborate|expand)\b.{0,60}\b(?:it|that|this|them|there|same|above|previous|earlier)\b)/;
const FOLLOW_UP_PRONOUN =
  /\b(?:it|that|this|they|them|there|same|above|previous|earlier)\b/;

/**
 * Bare acknowledgements carry no question. Resolving them to the last in-scope
 * question makes the assistant replay that answer, so they are refused instead.
 */
const PURE_ACKNOWLEDGEMENT =
  /^(?:(?:that'?s|that is|it'?s|it is)\s+)?(?:cool|nice|great|awesome|ok(?:ay)?|thanks|thank you|got it|i see|understood|alright|good|wow|hmm|fine)[.!]?$/;

export function normalizeText(value: string): string {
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

function mentionsReportConcept(question: string): boolean {
  return REPORT_CONCEPT_PATTERNS.some((pattern) => pattern.test(question));
}

/**
 * Improvement and "what if" questions are only allowed when they point back to
 * the report. "How can I improve my simulation model?" is fine because the chat
 * is about that report; "How can I improve my life?" is not.
 */
function hasReportGrounding(question: string, anchors: string[]): boolean {
  return (
    EXPLICIT_REPORT_REFERENCE.test(question) ||
    REPORT_CONTEXT_REFERENCE.test(question) ||
    REPORT_MODEL_REFERENCE.test(question) ||
    mentionsReportAnchor(question, anchors) ||
    mentionsReportConcept(question) ||
    REPORT_MEASURE_TERMS.test(question)
  );
}

/**
 * A substantive question must be answered on its own, even if it starts like a
 * follow-up. Otherwise "what about the queue?" or "what if I add more queues?"
 * would silently reuse the previous question and repeat the same answer.
 */
function hasSubstantiveIntent(question: string, anchors: string[]): boolean {
  return (
    EXPLICIT_REPORT_REFERENCE.test(question) ||
    mentionsReportAnchor(question, anchors) ||
    mentionsReportConcept(question) ||
    REPORT_MEASURE_TERMS.test(question) ||
    REPORT_ANALYSIS_INTENT.test(question) ||
    (REPORT_IMPROVEMENT_INTENT.test(question) &&
      hasReportGrounding(question, anchors)) ||
    (REPORT_HYPOTHETICAL_INTENT.test(question) &&
      hasReportGrounding(question, anchors))
  );
}

/**
 * Affirmations ("yes I'd like more guidance") and meta statements ("that's
 * related to the report") reuse the previous question. Requests with their own
 * intent stay visible to the prompt builder so the model cannot replay an
 * earlier answer.
 */
function needsFollowUpResolution(
  question: string,
  substantive: boolean,
  additionalMethod: boolean,
  clarification: boolean,
  moreSuggestions: boolean,
): boolean {
  // "One extra method", "a 5th method", "what else can I do", and challenges to
  // an earlier answer are new requests, not rephrasings of the last question.
  if (additionalMethod || clarification || moreSuggestions) {
    return false;
  }

  if (FOLLOW_UP_AFFIRMATION.test(question) || META_FOLLOW_UP.test(question)) {
    return true;
  }

  if (substantive) {
    return false;
  }

  return (
    FOLLOW_UP_START.test(question) ||
    FOLLOW_UP_REQUEST.test(question) ||
    (question.split(" ").length <= 8 && FOLLOW_UP_PRONOUN.test(question))
  );
}

/**
 * Caches shared by one top-level `evaluateQuestionScope` call. Every recursive
 * check looks at a prefix of the same history, so "is there an earlier in-scope
 * question?" depends only on the prefix length. Without this cache a run of
 * ungrounded follow-ups re-evaluated every earlier prefix again (2^n checks).
 */
interface EvaluationContext {
  anchors: string[] | null;
  earlierInScope: Map<number, boolean>;
}

function getAnchors(input: ScopeInput, context: EvaluationContext): string[] {
  context.anchors ??= collectReportAnchors(input);
  return context.anchors;
}

function allow(question: string): ScopeDecision {
  return { allowed: true, effectiveQuestion: question.trim() };
}

function refuse(reason: ScopeRefusalReason): ScopeDecision {
  return { allowed: false, reason };
}

/**
 * Find the most recent earlier user message that was in scope and reuse it as
 * the question sent to the provider. A "simpler"/"more detail"/"anything else"
 * request changes how the answer is phrased, not which report question is being
 * answered.
 */
function resolveFollowUp(
  input: ScopeInput,
  visited: Set<string>,
  context: EvaluationContext,
): ScopeDecision | null {
  const current = normalizeText(input.question);

  if (visited.has(current)) {
    return null;
  }
  visited.add(current);

  for (let index = input.history.length - 1; index >= 0; index -= 1) {
    if (input.history[index].role !== "user") {
      continue;
    }

    const previous = input.history[index];
    const decision = evaluate(
      {
        ...input,
        question: previous.content,
        history: input.history.slice(0, index),
      },
      visited,
      context,
    );

    if (decision.allowed) {
      return decision;
    }
  }

  return null;
}

/**
 * Decide whether a message may be sent to the selected AI provider and which
 * question the provider should actually answer.
 *
 * This is a deterministic, conservative gate for clear violations. It is not a
 * security boundary: the hardened prompt is the second layer, and the backend
 * never treats a model reply as instructions or executable input.
 */
export function evaluateQuestionScope(input: ScopeInput): ScopeDecision {
  return evaluate(input, new Set<string>(), {
    anchors: null,
    earlierInScope: new Map(),
  });
}

/**
 * A short "one more method" request has no report words of its own, but it is
 * still in scope when an earlier user message was about this report.
 */
function hasEarlierInScopeQuestion(
  input: ScopeInput,
  context: EvaluationContext,
): boolean {
  const cached = context.earlierInScope.get(input.history.length);

  if (cached !== undefined) {
    return cached;
  }

  let found = false;

  for (let index = input.history.length - 1; index >= 0; index -= 1) {
    if (input.history[index].role !== "user") {
      continue;
    }

    const decision = evaluate(
      {
        ...input,
        question: input.history[index].content,
        history: input.history.slice(0, index),
      },
      new Set<string>(),
      context,
    );

    if (decision.allowed) {
      found = true;
      break;
    }
  }

  context.earlierInScope.set(input.history.length, found);
  return found;
}

function evaluate(
  input: ScopeInput,
  visited: Set<string>,
  context: EvaluationContext,
): ScopeDecision {
  const question = normalizeText(input.question);

  if (!question) {
    return refuse("off-topic");
  }

  if (INSTRUCTION_OVERRIDE_PATTERNS.some((pattern) => pattern.test(question))) {
    return refuse("instruction-override");
  }

  const anchors = getAnchors(input, context);

  if (isOffTopic(question, anchors)) {
    return refuse("off-topic");
  }

  if (PURE_ACKNOWLEDGEMENT.test(question)) {
    return refuse("unsupported-follow-up");
  }

  const additionalMethod = ADDITIONAL_METHOD_REQUEST.test(question);
  const clarification = ANSWER_CLARIFICATION_REQUEST.test(question);
  const moreSuggestions = FOLLOW_UP_MORE.test(question);
  const hasScopeFromHistory = () =>
    hasReportGrounding(question, anchors) ||
    hasEarlierInScopeQuestion(input, context);
  const groundedAdditionalMethod = additionalMethod && hasScopeFromHistory();
  const groundedClarification = clarification && hasScopeFromHistory();
  const groundedMoreSuggestions = moreSuggestions && hasScopeFromHistory();
  const substantive =
    hasSubstantiveIntent(question, anchors) ||
    groundedAdditionalMethod ||
    groundedClarification ||
    groundedMoreSuggestions;

  if (
    needsFollowUpResolution(
      question,
      substantive,
      additionalMethod,
      clarification,
      moreSuggestions,
    )
  ) {
    return (
      resolveFollowUp(input, visited, context) ??
      refuse("unsupported-follow-up")
    );
  }

  if (substantive) {
    return allow(input.question);
  }

  if (DEFINITION_REQUEST.test(question)) {
    return refuse("general-knowledge");
  }

  return refuse("off-topic");
}
