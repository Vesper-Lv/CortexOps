export type SignalRawFields = {
  displaySummary?: string;
  discoverySummary?: string;
  nextProofAction?: string;
  date?: string;
  publishedAt?: string;
  practiceFit?: string;
  practiceSuggestion?: string;
  sourceType?: string;
  decisionConfidence?: number;
  aiPriority?: string;
  aiFinalPool?: string;
  aiReadingPackStatus?: string;
  metadataStatus?: string;
  summaryStatus?: string;
  sourceStatus?: string;
  sourceReason?: string;
  sourceCheckedAt?: string;
  historicalLimitation?: string;
  exclusionReason?: string;
  readReason?: string;
  focusDirection?: string;
  knownFacts?: string;
  openQuestions?: string;
  noveltyReason?: string;
  priorityRationale?: string;
  poolRationale?: string;
  contentTags?: string[];
};

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strArray = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const values = v.filter((item): item is string => typeof item === "string");
  return values.length > 0 ? values : undefined;
};

export function parseSignalRaw(rawJson: string): SignalRawFields {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const obj = parsed as Record<string, unknown>;
  const confidence = obj.decision_confidence;
  const verification = obj.original_verification && typeof obj.original_verification === "object"
    ? obj.original_verification as Record<string, unknown>
    : {};
  return {
    date: str(obj.date),
    publishedAt: str(obj.published_at),
    practiceFit: str(obj.practice_fit),
    practiceSuggestion: str(obj.practice_suggestion),
    nextProofAction: str(obj.next_proof_action),
    sourceType: str(obj.source_type),
    decisionConfidence: typeof confidence === "number" && confidence >= 0 && confidence <= 1 ? confidence : undefined,
    aiPriority: str(obj.priority),
    aiFinalPool: str(obj.final_pool),
    aiReadingPackStatus: str(obj.reading_pack_status),
    metadataStatus: str(obj.metadata_status),
    summaryStatus: str(obj.aihot_summary_status),
    sourceStatus: str(verification.status) ?? str(obj.url_status),
    sourceReason: str(verification.reason),
    sourceCheckedAt: str(verification.checked_at) ?? str(obj.url_checked_at),
    historicalLimitation: str(verification.historical_limitation),
    exclusionReason: str(obj.exclusion_reason) ?? str(obj.reason),
    displaySummary: str(obj.display_summary),
    discoverySummary: str(obj.discovery_summary),
    readReason: str(obj.read_reason),
    focusDirection: str(obj.focus_direction),
    knownFacts: str(obj.known_facts),
    openQuestions: str(obj.open_questions),
    noveltyReason: str(obj.novelty_reason),
    priorityRationale: str(obj.priority_rationale),
    poolRationale: str(obj.pool_rationale),
    contentTags: strArray(obj.content_tags)
  };
}

export function pickSummary(
  raw: SignalRawFields,
  aihotSummary: string | null,
  _reason: string | null
): string {
  return raw.displaySummary ?? aihotSummary ?? "";
}
