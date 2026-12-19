"""Assembly of the outbound LLM request from history and the Context Package."""

from app.config import settings
from app.enums.context_category import Category
from app.modules.advisor.history import DOCUMENT_REFERENCE_PATTERN, NOTE_REFERENCE_PATTERN
from app.modules.advisor.prompts import SYSTEM_PROMPT, STRUCTURED_SYSTEM_PROMPT
from app.modules.context.types import ContextPackage, HistoryDecision, note_citations, payload_citations
from app.modules.llm.errors import AdvisorError
from app.modules.llm.types import LLMRequest

HISTORICAL_EVIDENCE_RULES = (
    "\n- historical=true 문서 발췌와 과거 대화는 당시 맥락입니다. 현재 사실이나 숫자로 재사용하지 말고, "
    "최신 구조화 데이터와 현재 검색 결과를 우선하며 과거 근거임을 밝히세요. 과거 대화의 [과거 문서 근거 생략]은 "
    "예산 때문에 원문 근거를 생략했다는 뜻이고, [과거 노트 근거 생략]은 이번 요청에 그 노트 발췌가 없다는 뜻입니다. "
    "현재 제공된 ref만 인용하고 생략된 근거로 현재 사실을 단정하지 마세요."
)


def build_request(model: str, history: HistoryDecision, package: ContextPackage, query: str,
                  excluded: frozenset[Category], *, structured_output: bool = False, style: str = "") -> LLMRequest:
    """The only place an outbound request is assembled; it re-checks the privacy policy on every part."""
    leaked = excluded & {Category(c) for c in [*package.categories,
                                               *package.payload.get("document_categories", []),
                                               *package.payload.get("note_categories", [])]}
    if leaked or (excluded and package.payload.get("note_topics_unknown")):  # a builder bug must fail closed, never send
        raise AdvisorError("context package contains an excluded category", provider_code="privacy_violation")
    notes = []
    if history.withheld_ids:
        notes.append({"role": "developer", "content": (
            f"이전 대화 메시지 {len(history.withheld_ids)}개는 공유 제한 또는 삭제된 근거의 정보를 포함할 수 있어 전달하지 않았습니다. "
            f"관련 범주: {', '.join(history.withheld_categories) or '개별 기록·문서'}. "
            "그 내용을 기억하거나 추측하지 말고, 필요하면 사용자에게 다시 물어보세요.")})
    available_refs = {c["ref"] for c in payload_citations(package.payload)}
    available_notes = {c["ref"] for c in note_citations(package.payload.get("data", {}))}

    def replay_text(content: str) -> str:
        # Keep dialogue continuity while omitting citations whose excerpts this request does not carry again.
        content = DOCUMENT_REFERENCE_PATTERN.sub(
            lambda match: match.group(0) if match.group(1) in available_refs else "[과거 문서 근거 생략]", content)
        return NOTE_REFERENCE_PATTERN.sub(
            lambda match: match.group(0) if match.group(1) in available_notes else "[과거 노트 근거 생략]", content)

    replayed = ({"role": m.role, "content": replay_text(m.content)} for m in history.kept)
    request = LLMRequest(
        model=model,
        json_mode=structured_output,
        source_snapshot_id=package.snapshot_id,
        source_message_ids=tuple(message.id for message in history.kept),
        excluded_categories=tuple(str(c) for c in excluded),
        instructions=(STRUCTURED_SYSTEM_PROMPT if structured_output else SYSTEM_PROMPT) + HISTORICAL_EVIDENCE_RULES + style,
        input=[
            *notes,
            *replayed,
            {"role": "developer",
             "content": "Context Package (JSON, 사용자 데이터의 유일한 출처):\n" + package.text},
            {"role": "user", "content": query},
        ],
    )

    # Count the whole serialized outbound request, including instructions and history.
    import json
    size = len(json.dumps({"instructions": request.instructions, "input": request.input}, ensure_ascii=False))
    if size > settings.request_char_limit:
        raise AdvisorError("질문과 대화 이력을 포함한 전체 요청이 전송 예산을 초과합니다. 새 대화나 짧은 질문으로 다시 시도하세요.", provider_code="request_budget_exceeded")
    return request
