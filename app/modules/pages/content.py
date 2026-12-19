"""The page body contract: a ProseMirror document JSON (D2) checked and normalised on the server.

The editor validates too, but the server is the boundary: a request can carry any JSON. Unknown node or mark
types are rejected; unknown attributes are dropped; unsafe links lose their link mark (the text stays); an image
only refers to an attachment of the same page by ID, and its address is derived, never stored.

The same walk yields the derived search blocks and the mention links that are rebuilt on every save.
"""
import re
from dataclasses import dataclass
from typing import Any

MAX_DEPTH = 40
MAX_NODES = 50_000
MAX_TEXT = 200_000
# Pages refer to records as {table, id}; the table is a name, never SQL.
TABLE_NAME = re.compile(r"^[a-z_]{1,40}$")
SAFE_HREF = re.compile(r"^(https?:|mailto:|tel:|/(?!/)|#|\?)", re.IGNORECASE)
BLOCK_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
LANGUAGE = re.compile(r"^[A-Za-z0-9_+#.-]{0,32}$")
CALLOUT_KINDS = ("note", "tip", "warning")
INLINE_NODES = {"text", "hardBreak", "recordMention"}
TEXTBLOCKS = {"paragraph", "heading", "codeBlock", "detailsSummary"}
MARKS = {"bold", "italic", "strike", "code", "highlight", "link"}


class ContentInvalid(ValueError):
    pass


def _bool(value) -> bool:
    return bool(value) if isinstance(value, bool) else False


def _int(value, low: int, high: int, default: int | None) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        return default
    return value


def _str(value, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    return value[:limit]


def _block_attrs(raw: dict, node_type: str) -> dict:
    attrs: dict[str, Any] = {}
    block_id = raw.get("id")
    if isinstance(block_id, str) and BLOCK_ID.match(block_id):
        attrs["id"] = block_id
    if node_type == "heading":
        attrs["level"] = _int(raw.get("level"), 1, 3, None) or 1
    elif node_type == "orderedList":
        attrs["start"] = _int(raw.get("start"), 0, 1_000_000, 1)
    elif node_type == "taskItem":
        attrs["checked"] = _bool(raw.get("checked"))
    elif node_type == "codeBlock":
        language = raw.get("language")
        attrs["language"] = language if isinstance(language, str) and LANGUAGE.match(language) and language else None
    elif node_type == "callout":
        attrs["kind"] = raw.get("kind") if raw.get("kind") in CALLOUT_KINDS else "note"
    elif node_type == "details":
        attrs["open"] = _bool(raw.get("open"))
    return attrs


def _cell_attrs(raw: dict) -> dict:
    attrs = {"colspan": _int(raw.get("colspan"), 1, 100, 1), "rowspan": _int(raw.get("rowspan"), 1, 100, 1)}
    widths = raw.get("colwidth")
    if isinstance(widths, list) and all(isinstance(w, int) and not isinstance(w, bool) and 0 < w < 10_000
                                        for w in widths) and len(widths) <= 100:
        attrs["colwidth"] = widths
    else:
        attrs["colwidth"] = None
    if raw.get("align") in ("left", "center", "right"):
        attrs["align"] = raw["align"]
    return attrs


# Allowed children per node: "block", "inline", or a set of node names.
BLOCK_TYPES = {"paragraph", "heading", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock",
               "horizontalRule", "callout", "details", "table", "image"}
CHILDREN: dict[str, Any] = {
    "doc": "block",
    "paragraph": "inline",
    "heading": "inline",
    "codeBlock": {"text"},
    "blockquote": "block",
    "callout": "block",
    "bulletList": {"listItem"},
    "orderedList": {"listItem"},
    "taskList": {"taskItem"},
    "listItem": "block",
    "taskItem": "block",
    "details": {"detailsSummary", "detailsContent"},
    "detailsSummary": {"text", "hardBreak"},
    "detailsContent": "block",
    "table": {"tableRow"},
    "tableRow": {"tableHeader", "tableCell"},
    "tableHeader": {"paragraph"},
    "tableCell": {"paragraph"},
    "horizontalRule": set(),
    "image": set(),
}


@dataclass
class Checked:
    doc: dict
    attachment_ids: set[int]
    links: set[tuple[str, int]]


# Limits are not repaired: a body over them stays rejected in either mode.
FATAL = {"content_too_many_nodes", "content_too_large"}
MISSING_IMAGE = "[이미지 없음]"


def _paragraph(text: str = "") -> dict:
    lines = text.split("\n")
    content: list[dict] = []
    for index, line in enumerate(lines):
        if index:
            content.append({"type": "hardBreak"})
        if line:
            content.append({"type": "text", "text": line})
    return {"type": "paragraph", "content": content} if content else {"type": "paragraph"}


def _plain(raw, depth: int = 0) -> str:
    """Every string a stored node shows, one line per text block (used to keep the words of a node that is dropped)."""
    if depth > MAX_DEPTH * 4 or not isinstance(raw, dict):
        return ""
    if raw.get("type") == "text":
        return raw["text"] if isinstance(raw.get("text"), str) else ""
    if raw.get("type") == "recordMention":
        label = _attrs(raw).get("label")
        return label if isinstance(label, str) else ""
    if raw.get("type") == "hardBreak":
        return "\n"
    parts = [_plain(child, depth + 1) for child in _children(raw)]
    joiner = "" if raw.get("type") in TEXTBLOCKS else "\n"
    return joiner.join(p for p in parts if p).strip("\n") if joiner else "".join(parts)


class _Walker:
    def __init__(self, *, lenient: bool = False, owned: set[int] | None = None):
        self.count = 0
        self.text = 0
        self.attachments: set[int] = set()
        self.links: set[tuple[str, int]] = set()
        # Lenient: repair what an old body holds instead of rejecting it (restoring a revision saved before
        # validation, or one whose image was deleted since). `owned` is the page's attachments in that mode.
        self.lenient = lenient
        self.owned = owned if owned is not None else set()

    def children(self, raw_children, parent: str, depth: int) -> list[dict]:
        if raw_children is not None and not isinstance(raw_children, list):
            if not self.lenient:
                raise ContentInvalid("content_invalid_children")
            raw_children = []
        kept = []
        for child in raw_children or []:
            try:
                out = self.node(child, parent, depth)
            except ContentInvalid as exc:
                if not self.lenient or str(exc) in FATAL:
                    raise
                out = self.fallback(child, parent)
            if out is not None:
                kept.append(out)
        return kept

    def fallback(self, raw, parent: str) -> dict | None:
        """The words of a node that cannot stay, as plain text where the parent takes it; otherwise nothing."""
        text = _plain(raw).strip()
        allowed = CHILDREN[parent]
        if not text:
            return None
        if allowed == "block" or (isinstance(allowed, set) and "paragraph" in allowed):
            return _paragraph(text)
        if allowed == "inline" or (isinstance(allowed, set) and "text" in allowed):
            return {"type": "text", "text": text.replace("\n", " ")}
        if parent in ("bulletList", "orderedList"):
            return {"type": "listItem", "content": [_paragraph(text)]}
        if parent == "taskList":
            return {"type": "taskItem", "attrs": {"checked": False}, "content": [_paragraph(text)]}
        return None

    @staticmethod
    def repair(node_type: str, kept: list) -> list:
        """Lenient mode: give a container the children its schema needs, where an empty paragraph will do."""
        if node_type in ("listItem", "taskItem") and (not kept or kept[0]["type"] != "paragraph"):
            return [_paragraph(), *kept]
        if node_type in ("blockquote", "callout", "detailsContent") and not kept:
            return [_paragraph()]
        if node_type in ("tableHeader", "tableCell") and len(kept) != 1:
            merged: list[dict] = []
            for paragraph in kept:
                if merged:
                    merged.append({"type": "hardBreak"})
                merged += paragraph.get("content", [])
            return [{"type": "paragraph", "content": merged} if merged else _paragraph()]
        if node_type == "details" and [c["type"] for c in kept] != ["detailsSummary", "detailsContent"]:
            summary = next((c for c in kept if c["type"] == "detailsSummary"), {"type": "detailsSummary"})
            body = next((c for c in kept if c["type"] == "detailsContent"), {"type": "detailsContent",
                                                                             "content": [_paragraph()]})
            return [summary, body]
        return kept

    def node(self, raw, parent: str, depth: int) -> dict | None:
        if depth > MAX_DEPTH:
            raise ContentInvalid("content_too_deep")
        self.count += 1
        if self.count > MAX_NODES:
            raise ContentInvalid("content_too_many_nodes")
        if not isinstance(raw, dict) or not isinstance(raw.get("type"), str):
            raise ContentInvalid("content_invalid_node")
        node_type = raw["type"]
        allowed = CHILDREN[parent]
        if allowed == "block":
            ok = node_type in BLOCK_TYPES
        elif allowed == "inline":
            ok = node_type in INLINE_NODES
        else:
            ok = node_type in allowed
        if not ok:
            raise ContentInvalid(f"content_node_not_allowed:{node_type}")
        attrs = raw.get("attrs") if isinstance(raw.get("attrs"), dict) else {}
        if node_type == "text":
            return self.text_node(raw, parent)
        if node_type == "hardBreak":
            return {"type": "hardBreak"}
        if node_type == "recordMention":
            table, record_id = attrs.get("table"), attrs.get("id")
            if not (isinstance(table, str) and TABLE_NAME.match(table)) or \
                    _int(record_id, 0, 2**31 - 1, None) is None:
                raise ContentInvalid("content_invalid_mention")
            self.links.add((table, record_id))
            return {"type": "recordMention",
                    "attrs": {"table": table, "id": record_id, "label": _str(attrs.get("label"), 200) or ""}}
        if node_type == "image":
            attachment_id = _int(attrs.get("attachmentId"), 1, 2**31 - 1, None)
            if self.lenient and attachment_id not in self.owned:
                # The image is gone: a saveable placeholder keeps its place and description.
                alt = _str(attrs.get("alt"), 500)
                return _paragraph(f"{MISSING_IMAGE} {alt}" if alt else MISSING_IMAGE)
            if attachment_id is None:
                raise ContentInvalid("content_image_requires_attachment")
            self.attachments.add(attachment_id)
            out_attrs = {"attachmentId": attachment_id, "alt": _str(attrs.get("alt"), 500),
                         "title": _str(attrs.get("title"), 500)}
            block_id = attrs.get("id")
            if isinstance(block_id, str) and BLOCK_ID.match(block_id):
                out_attrs = {"id": block_id, **out_attrs}
            return {"type": "image", "attrs": out_attrs}
        if node_type in ("tableHeader", "tableCell"):
            out: dict[str, Any] = {"type": node_type, "attrs": _cell_attrs(attrs)}
        elif node_type in ("tableRow", "detailsSummary", "detailsContent"):
            out = {"type": node_type}
        else:
            out = {"type": node_type, "attrs": _block_attrs(attrs, node_type)}
            if not out["attrs"]:
                del out["attrs"]
        kept = self.children(raw.get("content"), node_type, depth + 1)
        if self.lenient:
            kept = self.repair(node_type, kept)
        self.require(node_type, kept)
        if kept:
            out["content"] = kept
        return out

    def text_node(self, raw: dict, parent: str) -> dict | None:
        text = raw.get("text")
        if not isinstance(text, str):
            raise ContentInvalid("content_invalid_text")
        if not text:
            return None  # ProseMirror forbids empty text nodes; drop instead of failing the save
        self.text += len(text)
        if self.text > MAX_TEXT * 10:
            raise ContentInvalid("content_too_large")
        out: dict[str, Any] = {"type": "text", "text": text}
        if parent in ("codeBlock", "detailsSummary"):
            return out
        marks = []
        seen = set()
        for mark in raw.get("marks") or []:
            if not isinstance(mark, dict) or mark.get("type") not in MARKS:
                if self.lenient:
                    continue
                raise ContentInvalid("content_mark_not_allowed")
            mark_type = mark["type"]
            if mark_type in seen:
                continue
            attrs = mark.get("attrs") if isinstance(mark.get("attrs"), dict) else {}
            if mark_type == "link":
                href = attrs.get("href")
                if not isinstance(href, str) or len(href) > 2048 or not SAFE_HREF.match(href.strip()):
                    continue  # an unsafe link keeps its text and loses the link
                link_attrs = {"href": href.strip()}
                title = _str(attrs.get("title"), 500)
                if title:
                    link_attrs["title"] = title
                marks.append({"type": "link", "attrs": link_attrs})
            else:
                marks.append({"type": mark_type})
            seen.add(mark_type)
        if marks:
            out["marks"] = marks
        return out

    @staticmethod
    def require(node_type: str, kept: list) -> None:
        """Containers whose schema needs children; an empty one would not load in the editor."""
        needs = {"bulletList", "orderedList", "taskList", "listItem", "taskItem", "blockquote", "callout",
                 "detailsContent", "table", "tableRow", "tableHeader", "tableCell"}
        if node_type in needs and not kept:
            raise ContentInvalid(f"content_empty_container:{node_type}")
        if node_type == "details":
            if [c["type"] for c in kept] != ["detailsSummary", "detailsContent"]:
                raise ContentInvalid("content_invalid_toggle")
        if node_type in ("tableHeader", "tableCell") and len(kept) != 1:
            raise ContentInvalid("content_invalid_table_cell")
        if node_type in ("listItem", "taskItem") and kept[0]["type"] != "paragraph":
            raise ContentInvalid("content_list_item_needs_paragraph")


def check(content) -> Checked:
    """Validate and normalise a body. Raises ContentInvalid with a stable reason code."""
    if not isinstance(content, dict) or content.get("type") != "doc":
        raise ContentInvalid("content_must_be_doc")
    walker = _Walker()
    kept = walker.children(content.get("content"), "doc", 1)
    return Checked({"type": "doc", "content": kept}, walker.attachments, walker.links)


def salvage(content, owned: set[int]) -> Checked:
    """A valid body made from a stored one that may predate validation (restoring an old revision).

    Unknown nodes keep their words as plain text, containers get the children they need, unknown marks are dropped,
    and an image whose attachment is not in `owned` becomes a placeholder line. The result passes `check`.
    """
    if not isinstance(content, dict):
        raise ContentInvalid("content_must_be_doc")
    walker = _Walker(lenient=True, owned=owned)
    kept = walker.children(content.get("content"), "doc", 1)
    return Checked({"type": "doc", "content": kept}, walker.attachments, walker.links)


# ---- derived data ----------------------------------------------------------------------------------

def _attrs(node: dict) -> dict:
    attrs = node.get("attrs")
    return attrs if isinstance(attrs, dict) else {}


def _children(node: dict) -> list:
    children = node.get("content")
    return children if isinstance(children, list) else []


def inline_text(node: dict) -> str:
    """Text of a text block. Tolerates any JSON: stored bodies from before validation are read with it."""
    parts = []
    for child in _children(node):
        if not isinstance(child, dict):
            continue
        kind = child.get("type")
        if kind == "text" and isinstance(child.get("text"), str):
            parts.append(child["text"])
        elif kind == "hardBreak":
            parts.append("\n")
        elif kind == "recordMention":
            label = _attrs(child).get("label")
            parts.append(label if isinstance(label, str) else "")
    return "".join(parts)


def blocks(content: dict) -> list[dict]:
    """One row per text block, carrying the nearest block ID, in document order. Tolerates any JSON."""
    out: list[dict] = []

    def walk(node, block_id):
        if not isinstance(node, dict):
            return
        attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
        own = attrs.get("id") if node.get("type") != "recordMention" else None
        current = own if isinstance(own, str) and own else block_id
        if node.get("type") in TEXTBLOCKS:
            text = inline_text(node).strip()
            if text:
                out.append({"block_id": current, "type": node["type"], "text": text[:MAX_TEXT]})
            return
        if node.get("type") == "image":
            alt = attrs.get("alt")
            if isinstance(alt, str) and alt.strip():
                out.append({"block_id": current, "type": "image", "text": alt.strip()[:500]})
            return
        for child in node.get("content") or [] if isinstance(node.get("content"), list) else []:
            walk(child, current)

    walk(content, None)
    return out


def links(content: dict) -> set[tuple[str, int]]:
    found: set[tuple[str, int]] = set()

    def walk(node):
        if not isinstance(node, dict):
            return
        if node.get("type") == "recordMention":
            attrs = _attrs(node)
            table, record_id = attrs.get("table"), attrs.get("id")
            if isinstance(table, str) and TABLE_NAME.match(table) and _int(record_id, 0, 2**31 - 1, None) is not None:
                found.add((table, record_id))
            return
        for child in node.get("content") or [] if isinstance(node.get("content"), list) else []:
            walk(child)

    walk(content)
    return found


def plain_text(content: dict) -> str:
    return "\n".join(b["text"] for b in blocks(content))


def remap(content: dict, attachment_map: dict[int, int], new_id) -> dict:
    """A copy with new block IDs and image attachments pointing at copied attachments (page duplication)."""
    def walk(node):
        if not isinstance(node, dict):
            return node
        out = dict(node)
        attrs = dict(node["attrs"]) if isinstance(node.get("attrs"), dict) else None
        if attrs is not None:
            if node.get("type") != "recordMention" and "id" in attrs:
                attrs["id"] = new_id()
            if node.get("type") == "image" and attrs.get("attachmentId") in attachment_map:
                attrs["attachmentId"] = attachment_map[attrs["attachmentId"]]
            out["attrs"] = attrs
        if isinstance(node.get("content"), list):
            out["content"] = [walk(child) for child in node["content"]]
        return out

    return walk(content)
