"""Regenerate tests/fixtures/page_markdown/cases.json: page bodies and the server's markdown for them.

The frontend test (frontend/src/features/pages/server-markdown.test.ts) checks that the editor's converter reads each
markdown back to the same document and writes the same text, so the two serializers cannot drift apart silently.
Run: uv run python -m scripts.page_markdown_fixture
"""
import json
from pathlib import Path

from app.modules.pages.markdown import to_markdown

OUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "page_markdown" / "cases.json"


def t(value, *marks):
    node = {"type": "text", "text": value}
    if marks:
        node["marks"] = [m if isinstance(m, dict) else {"type": m} for m in marks]
    return node


def p(*inline):
    return {"type": "paragraph", "content": list(inline)} if inline else {"type": "paragraph"}


def h(level, *inline):
    return {"type": "heading", "attrs": {"level": level}, "content": list(inline)}


def item(*blocks):
    return {"type": "listItem", "content": list(blocks)}


def task(checked, *blocks):
    return {"type": "taskItem", "attrs": {"checked": checked}, "content": list(blocks)}


def link(href):
    return {"type": "link", "attrs": {"href": href}}


def mention(table, record_id, label):
    return {"type": "recordMention", "attrs": {"table": table, "id": record_id, "label": label}}


def doc(*blocks):
    return {"type": "doc", "content": list(blocks)}


CASES = {
    "paragraphs": doc(p(t("첫 문단")), p(t("둘째 문단"))),
    "headings": doc(h(1, t("제목 1")), h(2, t("제목 2")), h(3, t("제목 3"))),
    "inline marks": doc(p(t("굵게", "bold"), t(" "), t("기울임", "italic"), t(" "), t("취소", "strike"), t(" "),
                          t("코드", "code"), t(" "), t("형광", "highlight"))),
    "nested marks": doc(p(t("굵고 기울임", "bold", "italic"), t(" 보통"))),
    "korean next to marks": doc(p(t("\"인용\"", "bold"), t("이라고 했다"))),
    "link": doc(p(t("링크", link("https://example.com/a_(b)")), t(" 뒤"))),
    "escaped characters": doc(p(t("별*표 _밑줄_ [대괄호] ~물결~ `백틱` a==b <태그> & 앰퍼"))),
    "line starts": doc(p(t("# 제목 아님")), p(t("- 목록 아님")), p(t("1. 번호 아님")), p(t("---")), p(t("| 표 아님"))),
    "hard breaks": doc(p(t("첫 줄"), {"type": "hardBreak"}, t("둘째 줄"))),
    "empty paragraphs": doc(p(t("위")), p(), p(t("아래"))),
    "bullet list nested": doc({"type": "bulletList", "content": [
        item(p(t("하나")), {"type": "bulletList", "content": [item(p(t("하나-하나")))]}), item(p(t("둘")))]}),
    "ordered list": doc({"type": "orderedList", "attrs": {"start": 3}, "content": [item(p(t("셋"))), item(p(t("넷")))]}),
    "task list": doc({"type": "taskList", "content": [task(False, p(t("할 일"))), task(True, p(t("끝낸 일")))]}),
    "quote": doc({"type": "blockquote", "content": [p(t("인용 첫 문단")), p(t("인용 둘째"))]}),
    "code block": doc({"type": "codeBlock", "attrs": {"language": "python"}, "content": [t("def f():\n    return `x`")]}),
    "code block with fence": doc({"type": "codeBlock", "attrs": {"language": None}, "content": [t("```\nx\n```")]}),
    "rule": doc(p(t("위")), {"type": "horizontalRule"}, p(t("아래"))),
    "callouts": doc(*[{"type": "callout", "attrs": {"kind": k}, "content": [p(t(f"{k} 내용"))]}
                      for k in ("note", "tip", "warning")]),
    "toggle": doc({"type": "details", "attrs": {"open": False}, "content": [
        {"type": "detailsSummary", "content": [t("접힌 제목")]},
        {"type": "detailsContent", "content": [p(t("숨은 내용")), {"type": "bulletList", "content": [item(p(t("목록")))]}]}]}),
    "table": doc({"type": "table", "content": [
        {"type": "tableRow", "content": [{"type": "tableHeader", "content": [p(t("이름"))]},
                                         {"type": "tableHeader", "content": [p(t("값"))]}]},
        {"type": "tableRow", "content": [{"type": "tableCell", "content": [p(t("가"))]},
                                         {"type": "tableCell", "content": [p(t("1 | 2"))]}]}]}),
    "image": doc(p(t("그림 위")), {"type": "image", "attrs": {"attachmentId": 12, "alt": "그림 설명", "title": "제목"}}),
    "mentions": doc(p(t("목표 "), mention("goals", 3, "이직 준비"), t(" 와 페이지 "), mention("pages", 41, "회고 [초안]"))),
    "mixed journal": doc(
        h(2, t("오늘")), p(t("아침에 "), t("운동", "bold"), t("을 했다.")),
        {"type": "taskList", "content": [task(True, p(t("이력서 보내기"))), task(False, p(t("면접 준비")))]},
        {"type": "callout", "attrs": {"kind": "tip"}, "content": [p(t("내일은 일찍 자기"))]}),
}


def main():
    cases = [{"name": name, "doc": body, "markdown": to_markdown(body)} for name, body in CASES.items()]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(cases, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {len(cases)} cases to {OUT}")


if __name__ == "__main__":
    main()
