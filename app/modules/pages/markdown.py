"""Page body JSON -> markdown, the server's single source of page text (D2: the backend writes markdown).

The notation matches the editor's converter (frontend/src/features/pages/editor/markdown.ts) so an exported page
imports back into the editor: callouts as GitHub alerts, toggles as <details>, highlights as ==text==, empty
paragraphs as &nbsp;, mentions as [label](pos://table/id), images as the derived attachment address.

mode="export" keeps mention references; mode="model" (phase 2, text sent to a model) keeps only their labels.
Block IDs are never written.
"""
import re
from typing import Literal

Mode = Literal["export", "model"]
INDENT = "  "
MARK_ORDER = ("link", "bold", "italic", "strike", "highlight", "code")


def attachment_url(attachment_id: int) -> str:
    return f"/api/pages/attachments/{attachment_id}/content"


def _html(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _escape_text(text: str) -> str:
    escaped = re.sub(r"([\\`*_\[\]~])", r"\\\1", _html(text))
    escaped = escaped.replace("==", "\\=\\=")
    return re.sub(r"^=|(?<!\\)=$", "\\=", escaped)


def _balanced(url: str) -> bool:
    depth = 0
    for char in url:
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0


def markdown_url(url: str) -> str:
    spaced = re.sub(r"[\s<>]", lambda m: "%" + m.group(0).encode().hex().upper(), url)
    return spaced if _balanced(spaced) else spaced.replace("(", "%28").replace(")", "%29")


def _quote_title(title: str) -> str:
    return re.sub(r'([\\"])', r"\\\1", title)


def _is_reference(table, record_id) -> bool:
    return isinstance(table, str) and re.fullmatch(r"[a-z_]+", table) is not None and \
        isinstance(record_id, int) and not isinstance(record_id, bool) and record_id >= 0


class _Writer:
    def __init__(self, mode: Mode):
        self.mode = mode

    # ---- inline ------------------------------------------------------------------------------------

    def _mention(self, node: dict) -> str:
        attrs = node.get("attrs") or {}
        table, record_id = attrs.get("table"), attrs.get("id")
        label = (str(attrs.get("label") or "").strip() or str(table or ""))
        escaped = re.sub(r"([\\\[\]])", r"\\\1", label)
        if self.mode == "model" or not _is_reference(table, record_id):
            return _escape_text(label)
        return f"[{escaped}](pos://{table}/{record_id})"

    @staticmethod
    def _marks(node: dict) -> dict[str, dict]:
        out = {}
        for mark in node.get("marks") or []:
            if isinstance(mark, dict) and mark.get("type") in MARK_ORDER:
                out[mark["type"]] = mark.get("attrs") or {}
        return out

    @staticmethod
    def _open(kind: str, attrs: dict, text: str) -> str:
        if kind == "code":
            runs = {len(r) for r in re.findall(r"`+", text)}
            length = 1
            while length in runs:
                length += 1
            pad = " " if text.startswith("`") or text.endswith("`") else ""
            return "`" * length + pad
        return {"link": "[", "bold": "**", "italic": "*", "strike": "~~", "highlight": "=="}[kind]

    @staticmethod
    def _close(kind: str, attrs: dict, text: str) -> str:
        if kind == "code":
            runs = {len(r) for r in re.findall(r"`+", text)}
            length = 1
            while length in runs:
                length += 1
            pad = " " if text.startswith("`") or text.endswith("`") else ""
            return pad + "`" * length
        if kind == "link":
            href = markdown_url(str(attrs.get("href") or ""))
            title = str(attrs.get("title") or "")
            return f'](<HREF> "{_quote_title(title)}")'.replace("<HREF>", href) if title else f"]({href})"
        return {"bold": "**", "italic": "*", "strike": "~~", "highlight": "=="}[kind]

    def inline(self, nodes: list[dict], parent: str) -> str:
        if parent == "codeBlock":
            return "".join(n.get("text") or "" for n in nodes if n.get("type") == "text")
        # Whitespace at the edge of a marked text moves outside the marks (as the editor's converter does).
        pieces: list[dict] = []
        for node in nodes:
            if node.get("type") == "text" and node.get("marks") and node.get("text"):
                text = node["text"]
                stripped = text.strip()
                if stripped and stripped != text:
                    start = len(text) - len(text.lstrip())
                    if start:
                        pieces.append({"type": "text", "text": text[:start]})
                    pieces.append({**node, "text": stripped})
                    end = start + len(stripped)
                    if end < len(text):
                        pieces.append({"type": "text", "text": text[end:]})
                    continue
            pieces.append(node)
        out: list[str] = []
        stack: list[tuple[str, dict]] = []
        # Text covered by each open code mark decides its fence.
        for index, node in enumerate(pieces):
            kind = node.get("type")
            marks = self._marks(node) if kind == "text" else {}
            if kind == "text" and "code" in marks:
                marks = {k: v for k, v in marks.items() if k in ("link", "code")} | {
                    k: v for k, v in marks.items() if k not in ("link", "code")}
            # Close marks that do not continue (and everything opened after them).
            keep = 0
            for keep, (open_kind, open_attrs) in enumerate(stack):
                if marks.get(open_kind) != open_attrs:
                    break
            else:
                keep = len(stack)
            while len(stack) > keep:
                open_kind, open_attrs = stack.pop()
                out.append(self._close(open_kind, open_attrs, self._span_text(pieces, index, open_kind, backwards=True)))
            if kind == "text":
                text = node.get("text") or ""
                for mark_kind in sorted(marks, key=MARK_ORDER.index):
                    if any(mark_kind == k for k, _ in stack):
                        continue
                    span = self._span_text(pieces, index, mark_kind)
                    out.append(self._open(mark_kind, marks[mark_kind], span))
                    stack.append((mark_kind, marks[mark_kind]))
                in_code = any(k == "code" for k, _ in stack)
                out.append(text if in_code else _escape_text(text))
            elif kind == "hardBreak":
                out.append("  \n")
            elif kind == "recordMention":
                out.append(self._mention(node))
        while stack:
            open_kind, open_attrs = stack.pop()
            out.append(self._close(open_kind, open_attrs, self._span_text(pieces, len(pieces), open_kind, backwards=True)))
        return "".join(out)

    @staticmethod
    def _span_text(pieces: list[dict], index: int, kind: str, backwards: bool = False) -> str:
        """Raw text of the run of nodes carrying this mark, starting (or ending) at index."""
        texts = []
        if backwards:
            i = index - 1
            while i >= 0 and pieces[i].get("type") == "text" and any(
                    m.get("type") == kind for m in pieces[i].get("marks") or []):
                texts.insert(0, pieces[i].get("text") or "")
                i -= 1
        else:
            i = index
            while i < len(pieces) and pieces[i].get("type") == "text" and any(
                    m.get("type") == kind for m in pieces[i].get("marks") or []):
                texts.append(pieces[i].get("text") or "")
                i += 1
        return "".join(texts)

    # ---- blocks ------------------------------------------------------------------------------------

    def blocks(self, nodes: list[dict], parent: str, separator: str = "\n\n") -> str:
        return separator.join(self.block(node, parent, i) for i, node in enumerate(nodes))

    def block(self, node: dict, parent: str, index: int = 0) -> str:
        kind = node.get("type")
        content = node.get("content") or []
        attrs = node.get("attrs") or {}
        in_list = parent in ("listItem", "taskItem")
        lead = "\n" if in_list else ""
        if kind == "paragraph":
            if not content or all(c.get("type") == "hardBreak" for c in content):
                return "" if parent.startswith("table") else "&nbsp;"
            rendered = self.inline(content, "paragraph")
            rendered = _explicit_breaks(rendered)
            lines = [_escape_block_start(line) for line in rendered.split("\n")]
            text = "\n".join(lines)
            if re.match(r"^(?: {4}| {0,3}\t)", text):
                text = f"&#{ord(text[0])};{text[1:]}"
            return text
        if kind == "heading":
            level = attrs.get("level") if attrs.get("level") in (1, 2, 3) else 1
            if not content:
                return lead + "#" * level
            rendered = self.inline(content, "heading").replace("  \n", "<br>")
            rendered = re.sub(r"(\s)(#+\s*)$", r"\1\\\2", rendered)
            return f"{lead}{'#' * level} {rendered}"
        if kind == "codeBlock":
            text = "".join(c.get("text") or "" for c in content)
            longest = max([2] + [len(r) for r in re.findall(r"`+", text)])
            fence = "`" * (longest + 1)
            language = attrs.get("language") or ""
            return f"{fence}{language}\n{text}\n{fence}" if content else f"{fence}{language}\n\n{fence}"
        if kind == "horizontalRule":
            return "---" if parent == "doc" else "***"
        if kind == "blockquote":
            parts = []
            for i, child in enumerate(content):
                lines = self.block(child, "blockquote", i).split("\n")
                parts.append("\n".join(">" if line.strip() == "" else f"> {line}" for line in lines))
            return "\n>\n".join(parts)
        if kind == "callout":
            kind_name = attrs.get("kind") if attrs.get("kind") in ("note", "tip", "warning") else "note"
            body = "\n\n".join(self.block(child, "callout", i) for i, child in enumerate(content))
            quoted = [">" if line.strip() == "" else f"> {line}" for line in body.split("\n")]
            return "\n".join([f"> [!{kind_name.upper()}]", *quoted])
        if kind == "details":
            summary = next((c for c in content if c.get("type") == "detailsSummary"), {})
            body_node = next((c for c in content if c.get("type") == "detailsContent"), {})
            title = "".join(c.get("text") or "" for c in summary.get("content") or [] if c.get("type") == "text")
            body = "\n\n".join(self.block(child, "detailsContent", i)
                               for i, child in enumerate(body_node.get("content") or []))
            opened = " open" if attrs.get("open") else ""
            return "\n".join([f"<details{opened}>", f"<summary>{_html(title)}</summary>", "", body, "", "</details>"])
        if kind in ("bulletList", "orderedList", "taskList"):
            start = attrs.get("start") if isinstance(attrs.get("start"), int) else 1
            items = []
            for i, item in enumerate(content):
                if kind == "taskList":
                    prefix = f"- [{'x' if (item.get('attrs') or {}).get('checked') else ' '}] "
                elif kind == "orderedList":
                    prefix = f"{(start or 1) - 1 + i + 1}. "
                else:
                    prefix = "- "
                items.append(self._item(item, prefix, kind, nested=parent in ("listItem", "taskItem")))
            return "\n".join(items)
        if kind == "table":
            return lead + self._table(node)
        if kind == "image":
            alt = re.sub(r"([\\\[\]])", r"\\\1", re.sub(r"\s*\n\s*", " ", str(attrs.get("alt") or "")))
            attachment_id = attrs.get("attachmentId")
            if not isinstance(attachment_id, int):
                return lead + alt
            src = attachment_url(attachment_id)
            title = _quote_title(str(attrs.get("title") or ""))
            return lead + (f'![{alt}]({src} "{title}")' if title else f"![{alt}]({src})")
        return ""

    def _item(self, item: dict, prefix: str, list_kind: str, nested: bool) -> str:
        children = item.get("content") or []
        if not children:
            return prefix
        first, rest = children[0], children[1:]
        main = self.block(first, item.get("type") or "listItem", 0)
        if list_kind == "taskList":
            main = "\n".join(line if i == 0 else INDENT + line for i, line in enumerate(main.split("\n")))
        empty_lead = first.get("type") == "paragraph" and not first.get("content")
        output = prefix + main
        if empty_lead and nested and list_kind != "taskList":
            output = prefix + "&nbsp;" + output[len(prefix) + len("&nbsp;"):] if main == "&nbsp;" else output
        width = len(prefix) if list_kind == "orderedList" else 0
        indent = INDENT if len(INDENT) >= width else " " * width
        for i, child in enumerate(rest):
            rendered = self.block(child, item.get("type") or "listItem", i + 1)
            indented = "\n".join(indent + line for line in rendered.split("\n"))
            output += f"\n\n{indented}" if child.get("type") == "paragraph" else f"\n{indented}"
        return output

    def _table(self, node: dict) -> str:
        rows = []
        for row in node.get("content") or []:
            cells = []
            for cell in row.get("content") or []:
                raw = "\n".join(self.block(p, cell.get("type") or "tableCell") for p in cell.get("content") or [])
                text = re.sub(r"[ \t]*\r?\n[ \t]*", "<br>", raw)
                text = re.sub(r"\s+", " ", text.replace("\x1f", " ")).strip()
                text = re.sub(r"\\.|\|", lambda m: "\\|" if m.group(0) == "|" else m.group(0), text)
                align = (cell.get("attrs") or {}).get("align")
                cells.append({"text": text, "header": cell.get("type") == "tableHeader",
                              "align": align if align in ("left", "center", "right") else None})
            rows.append(cells)
        columns = max((len(r) for r in rows), default=0)
        if not columns:
            return ""
        widths = [3] * columns
        for r in rows:
            for i in range(columns):
                widths[i] = max(widths[i], len(r[i]["text"]) if i < len(r) else 0, 3)
        has_header = any(c["header"] for c in rows[0])
        aligns: list[str | None] = [None] * columns
        for r in rows:
            for i in range(columns):
                if aligns[i] is None and i < len(r) and r[i]["align"]:
                    aligns[i] = r[i]["align"]

        def line(texts):
            return "| " + " | ".join(t.ljust(widths[i]) for i, t in enumerate(texts)) + " |"

        header = [rows[0][i]["text"] if has_header and i < len(rows[0]) else "" for i in range(columns)]
        out = [line(header)]
        rule = []
        for i, width in enumerate(widths):
            dashes = "-" * max(3, width)
            rule.append({"left": f":{dashes}", "right": f"{dashes}:", "center": f":{dashes}:"}.get(aligns[i] or "", dashes))
        out.append("| " + " | ".join(rule) + " |")
        for r in rows[1:] if has_header else rows:
            out.append(line([r[i]["text"] if i < len(r) else "" for i in range(columns)]))
        return "\n".join(out)


def _explicit_breaks(rendered: str) -> str:
    rendered = re.sub(r"(?: {2}\n){2,}", lambda m: "<br>" * (len(m.group(0)) // 3), rendered)
    rendered = re.sub(r"^ {2}\n", "<br>", rendered)
    return re.sub(r" {2}\n$", "<br>", rendered)


def _escape_block_start(line: str) -> str:
    line = re.sub(r"^( {0,3})(#{1,6})(?=\s|$)", r"\1\\\2", line)
    line = re.sub(r"^( {0,3})([-+])(?=\s|$)", r"\1\\\2", line)
    line = re.sub(r"^( {0,3})(\d{1,9})([.)])(?=\s|$)", r"\1\2\\\3", line)
    line = re.sub(r"^( {0,3})([-=])(?=\2*\s*$)", r"\1\\\2", line)
    line = re.sub(r"^( {0,3})\|", r"\1\\|", line)
    return re.sub(r"^(?: {4}|\t)", lambda m: "&#9;" if m.group(0) == "\t" else "&#32;   ", line)


def to_markdown(content: dict, mode: Mode = "export") -> str:
    """Body JSON to markdown. Tolerates bodies saved before validation existed (unknown nodes are skipped)."""
    if not isinstance(content, dict):
        return ""
    nodes = [n for n in content.get("content") or [] if isinstance(n, dict)]
    result = _Writer(mode).blocks(nodes, "doc")
    if not result.replace("&nbsp;", "").replace("\u00a0", "").strip():
        return ""
    return result


def page_markdown(title: str, content: dict, mode: Mode = "export") -> str:
    body = to_markdown(content, mode)
    heading = f"# {_escape_text(title)}" if title else ""
    return "\n\n".join(part for part in (heading, body) if part) + "\n"
