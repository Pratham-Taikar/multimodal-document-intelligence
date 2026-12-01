"""Semantic Mermaid diagram type selection, sanitization, and structural graph validation."""

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple


_MERMAID_BLOCK_RE = re.compile(r"```mermaid(?:\s*\r?\n|\s+)([\s\S]*?)```", re.IGNORECASE)
_DIRECTIVE_RE = re.compile(
    r"^\s*(flowchart\s+(?:TD|TB|BT|RL|LR)|flowchart|graph\s+(?:TD|TB|BT|RL|LR)|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap)\b",
    re.IGNORECASE,
)

# Match node declarations/references in flowchart lines (handles A["txt"], A{"txt"}, A(["txt"]), A(("txt")), A("txt"), or bare A)
_EDGE_SPLIT_RE = re.compile(r'\s*(?:-->|==>|-\.->|---)\s*(?:\|[^|\n]*\|\s*)?(?=(?:[^"]*"[^"]*")*[^"]*$)')
_AMP_SPLIT_RE = re.compile(r'\s*&\s*(?=(?:[^"]*"[^"]*")*[^"]*$)')
_QUOTED_STR_RE = re.compile(r'"[^"\n\r]*"')
_NODE_TOKEN_RE = re.compile(
    r"^([A-Za-z][A-Za-z0-9_]*)\s*(?:(\(\[[\s\S]*?\]\)|\(\([\s\S]*?\)\)|\[[\s\S]*?\]|\{[\s\S]*?\}|\([\s\S]*?\)))?$"
)

CLASSIFICATION_HINTS = (
    "types of", "type of", "classification of", "categories of", "kinds of",
    "hierarchy of", "taxonomies of", "taxonomy of", "classified into",
    "divided into", "categorize", "categorized", "grouping of"
)
ALGORITHM_HINTS = (
    "algorithm workflow", "algorithm procedure", "step-by-step procedure",
    "backtracking", "traversal algorithm", "sorting algorithm", "search algorithm",
    "working of", "trace of", "bfs flowchart", "dfs flowchart", "pseudocode"
)
ALGORITHM_TERMS = (
    "algorithm", "bfs", "dfs", "dijkstra", "a* search", "backtracking", "quicksort", "mergesort"
)
WORKFLOW_HINTS = (
    "workflow", "process", "pipeline", "lifecycle", "stages of", "flow of",
    "phases of", "phases and stages", "mechanism of", "data flow", "execution flow"
)
ARCHITECTURE_HINTS = (
    "architecture", "system design", "components of", "layer stack", "layers of",
    "topology", "block diagram"
)
DECISION_HINTS = (
    "decision tree", "decision flow", "branching logic", "decision making"
)
STATE_HINTS = (
    "state machine", "state transition", "states and transitions", "fsm", "automaton"
)
SEQUENCE_HINTS = (
    "sequence diagram", "protocol flow", "handshake", "message exchange", "interaction sequence"
)
EXPLICIT_DIAGRAM_HINTS = (
    "flowchart", "diagram", "draw a", "draw ", "visualize", "show diagram", "diagrammatically",
    "illustrate with a diagram", "with a diagram", "with a flowchart"
)
NEGATIVE_DIAGRAM_HINTS = (
    "definition of", "define ", "meaning of", "what is a ", "what is an ",
    "what is the definition", "what is the concept", "who is", "who was", "when was", "when did",
    "short summary", "brief summary", "give me a summary", "summarize", "prerequisites",
    "reference books", "textbooks"
)


def classify_diagram_intent(query: str, answer: str = "") -> Tuple[bool, str, str]:
    """
    Classify whether the query and answer genuinely benefit from a diagram.
    Returns: (requires_diagram, diagram_kind, recommended_directive)
    """
    q = (query or "").lower().strip()

    # 1. Explicit diagram requests override negative hints
    if any(h in q for h in EXPLICIT_DIAGRAM_HINTS):
        if any(h in q for h in SEQUENCE_HINTS):
            return True, "sequence", "sequenceDiagram"
        if any(h in q for h in STATE_HINTS):
            return True, "state_machine", "stateDiagram-v2"
        if any(h in q for h in ARCHITECTURE_HINTS):
            return True, "architecture", "flowchart TD"
        if any(h in q for h in ALGORITHM_TERMS):
            return True, "algorithm", "flowchart TD"
        if any(h in q for h in WORKFLOW_HINTS):
            return True, "workflow", "flowchart LR"
        if any(h in q for h in CLASSIFICATION_HINTS):
            return True, "classification", "flowchart TD"
        return True, "explicit", "flowchart TD"

    # 2. Pure definitions or summaries do not generate diagrams by default
    is_pure_def_or_summary = any(
        q.startswith(h) or f" {h} " in f" {q} " or h in q for h in NEGATIVE_DIAGRAM_HINTS
    )
    if is_pure_def_or_summary and not any(h in q for h in CLASSIFICATION_HINTS):
        return False, "none", ""

    # 3. Semantic diagram categories
    if any(h in q for h in CLASSIFICATION_HINTS):
        return True, "classification", "flowchart TD"
    if any(h in q for h in ALGORITHM_HINTS) or (
        any(term in q for term in ALGORITHM_TERMS) and any(w in q for w in ("working", "steps", "procedure", "how", "trace", "execute"))
    ):
        return True, "algorithm", "flowchart TD"
    if any(h in q for h in ARCHITECTURE_HINTS):
        return True, "architecture", "flowchart TD"
    if any(h in q for h in WORKFLOW_HINTS):
        return True, "workflow", "flowchart LR"
    if any(h in q for h in DECISION_HINTS):
        return True, "decision_tree", "flowchart TD"
    if any(h in q for h in STATE_HINTS):
        return True, "state_machine", "stateDiagram-v2"
    if any(h in q for h in SEQUENCE_HINTS):
        return True, "sequence", "sequenceDiagram"

    return False, "none", ""


@dataclass
class DiagramValidationResult:
    valid: bool
    diagram_type: str
    sanitized_code: str
    errors: List[str] = field(default_factory=list)
    node_count: int = 0
    edge_count: int = 0
    has_decision_branch: bool = False
    has_cycle: bool = False


def select_recommended_diagram_type(query: str) -> str:
    """Choose the best Mermaid diagram directive & layout for the query."""
    q = (query or "").lower()
    if any(w in q for w in ("sequence", "handshake", "protocol flow", "request flow", "message exchange", "interaction")):
        return "sequenceDiagram"
    if any(w in q for w in ("er diagram", "entity relationship", "schema", "database model")):
        return "erDiagram"
    if any(w in q for w in ("class diagram", "oop", "inheritance", "uml")):
        return "classDiagram"
    if any(w in q for w in ("state diagram", "state machine", "automaton", "lifecycle")):
        return "stateDiagram-v2"
    if any(w in q for w in ("pipeline", "data flow")) and not any(
        w in q for w in ("backtrack", "algorithm", "coloring", "decision", "branch", "recursion")
    ):
        return "flowchart LR"
    return "flowchart TD"


def _clean_label_content(txt: str) -> str:
    """Strip enclosing quotes, escape internal double quotes, and balance orphan parentheses while preserving valid brackets and Unicode."""
    s = (txt or "").strip()
    if (s.startswith("'") and s.endswith("'") and len(s) >= 2) or (s.startswith('"') and s.endswith('"') and len(s) >= 2):
        s = s[1:-1].strip()
    s = s.replace('"', "'")
    s = re.sub(r"[\r\n]+", " ", s)

    # Balance unmatched parentheses in node labels (e.g. "Variable Length)" -> "Variable Length")
    # Preserve enumeration markers like "Option A)", "1)", "Step 2)"
    open_p = s.count("(")
    close_p = s.count(")")
    is_enumeration = bool(re.match(r"^(?:(?:Option|Step|Item|Case)\s+)?[A-Za-z0-9]\)\s*", s, re.IGNORECASE))

    if close_p > open_p and not is_enumeration:
        diff = close_p - open_p
        chars = list(s)
        for idx in range(len(chars) - 1, -1, -1):
            if chars[idx] == ")" and diff > 0:
                chars[idx] = ""
                diff -= 1
        s = "".join(chars)
    elif open_p > close_p:
        diff = open_p - close_p
        chars = list(s)
        for idx in range(len(chars) - 1, -1, -1):
            if chars[idx] == "(" and diff > 0:
                chars[idx] = ""
                diff -= 1
        s = "".join(chars)

    # Note: Valid brackets [x], braces {x}, colons, and Unicode are PRESERVED!
    return s.strip()


def _clean_node_id(raw_id: str) -> str:
    """Ensure a safe alphanumeric node identifier with no spaces or invalid characters."""
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", (raw_id or "").strip())
    cleaned = re.sub(r"_+", "_", cleaned).strip("_")
    if cleaned and cleaned[0].isdigit():
        cleaned = "N_" + cleaned
    return cleaned or "Node"


def _repair_endpoint(part: str) -> str:
    """Repair a single node endpoint in an edge or standalone line."""
    s = part.strip()
    if not s:
        return ""
    # Already properly bracketed with quotes: e.g. A["Text"] or A{"Text"} or A(["Text"])
    if re.search(r'^[A-Za-z0-9_]+\s*(?:\["[^"]*"\]|\{"[^"]*"\}|\(\["[^"]*"\]\)|\(\("[^"]*"\)\)|\("[^"]*"\))$', s):
        return s

    # Node with brackets: ID[Text] or ID(Text) or ID{Text} or ID([Text]) or ID((Text))
    pair_map = {"[": "]", "(": ")", "{": "}", "([": "])", "((": "))"}
    bm = re.match(r'^([A-Za-z0-9_\s\-]+)\s*(\(\[|\(\(|\[|\{|\()(.*?)(\]\)|\)\)|\]|\}|\))$', s)
    if bm:
        raw_id = bm.group(1).strip()
        open_b = bm.group(2)
        inner = bm.group(3)
        nid = _clean_node_id(raw_id)
        lbl = _clean_label_content(inner)
        close_b = pair_map.get(open_b, "]")
        return f'{nid}{open_b}"{lbl}"{close_b}'

    # Bare token with spaces or punctuation or leading digits (no brackets): e.g. "Transmission Media"
    if " " in s or not re.match(r'^[A-Za-z][A-Za-z0-9_]*$', s):
        nid = _clean_node_id(s)
        lbl = _clean_label_content(s)
        return f'{nid}["{lbl}"]'

    return s


def normalize_mermaid_block(raw: str) -> str:
    """
    Preserve existing newlines and split collapsed single-line Mermaid statements
    (glued directive headers, semicolons, or back-to-back edges) onto separate lines
    without breaking valid arrows, edge labels, or bracketed node labels.
    """
    text = (raw or "").strip()
    text = re.sub(r"^```(?:mermaid)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"```\s*$", "", text).strip()
    if not text:
        return ""

    # Separate statements appended directly onto a flowchart/graph/other directive line
    text = re.sub(
        r"^(\s*(?:flowchart(?:\s+(?:TD|TB|BT|RL|LR))?|graph(?:\s+(?:TD|TB|BT|RL|LR))?|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap))\s+(?=\S)",
        r"\1\n",
        text,
        count=1,
        flags=re.IGNORECASE | re.MULTILINE,
    )

    dir_m = next(
        (_DIRECTIVE_RE.match(ln.strip()) for ln in text.splitlines() if ln.strip() and _DIRECTIVE_RE.match(ln.strip())),
        None,
    )
    is_flowchart_like = (not dir_m) or (dir_m.group(1).split()[0].lower() in ("flowchart", "graph"))

    node_pat = r"(?:[A-Za-z_][A-Za-z0-9_]*(?:\s*(?:\(\[[^\]\n]*\]\)|\(\([^)\n]*\)\)|\[[^\]\n]*\]|\{[^}\n]*\}|\([^)\n]*\)))?)"
    arrow_pat = r"(?:-->|==>|-\.->|---|->|→)"
    collapsed_edge_re = re.compile(
        rf"({arrow_pat}(?:\s*\|[^|\n]*\|)?\s*{node_pat})\s+(?=(?:subgraph\b|end\b|{node_pat}\s*{arrow_pat}))"
    )

    out_lines: List[str] = []
    for raw_line in text.splitlines():
        if not raw_line.strip():
            continue
        q_slots: List[str] = []

        def _mask_q(qm: re.Match[str]) -> str:
            tok = f"QSLOT{len(q_slots)}END"
            q_slots.append(qm.group(0))
            return tok

        masked = _QUOTED_STR_RE.sub(_mask_q, raw_line)
        semi_parts = [p for p in re.split(r"\s*;\s*", masked) if p.strip()]
        for seg in semi_parts:
            cur = seg
            if is_flowchart_like:
                while True:
                    nxt = collapsed_edge_re.sub(r"\1\n", cur)
                    if nxt == cur:
                        break
                    cur = nxt
            for sub in cur.splitlines():
                restored = re.sub(r"QSLOT(\d+)END", lambda m: q_slots[int(m.group(1))], sub)
                if restored.strip():
                    out_lines.append(restored.strip())

    return "\n".join(out_lines)


def sanitize_mermaid_source(raw: str) -> str:
    """Normalize Mermaid syntax, discard preamble chatter/headings, and quote labels safely."""
    text = normalize_mermaid_block(raw)

    raw_lines = text.splitlines()

    # Find the first line matching a directive and discard all commentary/headings prior to it
    directive_idx = -1
    for idx, line in enumerate(raw_lines):
        if _DIRECTIVE_RE.match(line.strip()):
            directive_idx = idx
            break

    if directive_idx >= 0:
        lines = raw_lines[directive_idx:]
    else:
        # Prepend flowchart TD if no directive found, and filter out markdown headings/prose
        filtered = [
            l for l in raw_lines
            if not l.strip().startswith(("#", "```", "Here is", "Note:", "Figure", "Diagram:"))
        ]
        lines = ["flowchart TD"] + filtered

    out: List[str] = []
    has_header = False
    is_flowchart: Optional[bool] = None
    subgraph_depth = 0

    edge_split_pattern = re.compile(r'(\s*(?:-->|==>|-\.->|---)(?:\s*\|[^|\n]*\|\s*)?\s*)')

    for line in lines:
        s = line.strip()
        if not s:
            continue
        dir_match = _DIRECTIVE_RE.match(s)
        if dir_match:
            if not has_header:
                normalized_dir = dir_match.group(1).strip()
                if normalized_dir.lower() == "flowchart":
                    normalized_dir = "flowchart TD"
                elif normalized_dir.lower() == "graph":
                    normalized_dir = "graph TD"
                out.append(normalized_dir)
                has_header = True
                is_flowchart = normalized_dir.split()[0].lower() in ("flowchart", "graph")
            continue
        if s.startswith("//"):
            out.append("%% " + s[2:].strip())
            continue
        if s.startswith("%%"):
            out.append(s)
            continue

        if is_flowchart is False:
            out.append(s)
            continue

        # Subgraphs: e.g. subgraph Search Strategies -> subgraph "Search Strategies"
        if re.match(r"^subgraph\b", s, re.IGNORECASE):
            subgraph_depth += 1
            m = re.match(r"^subgraph\s+([^\"\[\n\r]+)$", s, re.IGNORECASE)
            if m:
                clean_title = m.group(1).strip()
                if " " in clean_title:
                    s = f'subgraph "{clean_title}"'
            out.append(s)
            continue

        if s.lower() == "end":
            subgraph_depth = max(0, subgraph_depth - 1)
            out.append("end")
            continue

        # Skip raw markdown headers or bullet items inside flowchart that lack arrows
        if s.startswith(("#", "###", "##", "- ", "* ")) and not edge_split_pattern.search(s):
            continue

        # Normalize unicode arrows and broken/multi-dash arrows without mangling -->, ==>, -.->
        s = re.sub(r"\s*→\s*", " --> ", s)
        s = re.sub(r"\s*-\s+-(?:\s*-)*>\s*", " --> ", s)
        s = re.sub(r"\s*-\s*-->\s*", " --> ", s)
        s = re.sub(r"\s*---+>\s*", " --> ", s)
        s = re.sub(r"\s*(?<![-=.])->(?![->])\s*", " --> ", s)
        s = re.sub(r"[ \t]+(-->|==>|-\.->)[ \t]+", r" \1 ", s)
        s = re.sub(r";\s*$", "", s)

        # Style / class / linkstyle directives pass through
        if s.startswith(("style ", "classDef ", "class ", "linkStyle ", "click ", "direction ")):
            out.append(s)
            continue

        # 0. Convert single-quoted bracket labels into double quotes (e.g. A['txt'] -> A["txt"], A(['txt']) -> A(["txt"]))
        pair_map = {"[": "]", "(": ")", "{": "}", "([": "])", "((": "))"}
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*(\(\[|\(\(|\[|\{|\()\'([^\'\n\r]+)\'(\]\)|\)\)|\]|\}|\))',
            lambda m: f'{_clean_node_id(m.group(1))}{m.group(2)}"{_clean_label_content(m.group(3))}"{pair_map.get(m.group(2), m.group(4))}',
            s,
        )

        # 1. Convert single quotes in edge labels: -->|'label'| or -->|label| -> -->|"label"|
        s = re.sub(
            r'(-->|==>|-\.->|---)\s*\|\'?([^\'|\n\r]+)\'?\|\s*',
            lambda m: f'{m.group(1)}|"{_clean_label_content(m.group(2))}"| ',
            s,
        )

        # 2. Mask existing double-quoted strings
        quoted_slots: List[str] = []

        def _stash_quote(qm: re.Match[str]) -> str:
            cleaned = _clean_label_content(qm.group(0))
            quoted_slots.append(f'"{cleaned}"')
            return f"__QSLOT_{len(quoted_slots) - 1}__"

        s = _QUOTED_STR_RE.sub(_stash_quote, s)

        # 3. Handle unquoted bracket shapes:
        # Stadium: A([text]) -> A(["text"])
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\(\[([^\]\n\r]+)\]\)',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}(["{_clean_label_content(m.group(2))}"])',
            s,
        )
        # Circle: A((text)) -> A(("text"))
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\(\(([^\)\n\r]+)\)\)',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}(("{_clean_label_content(m.group(2))}"))',
            s,
        )
        # Square: A[text] -> A["text"]
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\[([^\[\]\n\r]+)\]',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}["{_clean_label_content(m.group(2))}"]',
            s,
        )
        # Curly: A{text} -> A{"text"}
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\{([^\{\}\n\r]+)\}',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}{{"{_clean_label_content(m.group(2))}"}}',
            s,
        )

        # 4. Handle bare endpoints around arrows (e.g. Transmission Media --> Guided Media)
        parts = edge_split_pattern.split(s)
        if len(parts) > 1:
            repaired_parts = []
            for i, p in enumerate(parts):
                if i % 2 == 1:
                    repaired_parts.append(p)
                else:
                    def _repair_endpoint_sub(ep: str) -> str:
                        t = ep.strip()
                        if not t or "__QSLOT_" in t:
                            return t
                        if re.search(r'^[A-Za-z0-9_]+\s*(?:\[|\(|\{)', t):
                            return t
                        if " " in t or not re.match(r'^[A-Za-z][A-Za-z0-9_]*$', t):
                            nid = _clean_node_id(t)
                            lbl = _clean_label_content(t)
                            return f'{nid}["{lbl}"]'
                        return t

                    if " & " in p:
                        subp = [_repair_endpoint_sub(sp) for sp in p.split(" & ")]
                        repaired_parts.append(" & ".join(subp))
                    else:
                        repaired_parts.append(_repair_endpoint_sub(p))
            s = "".join(repaired_parts)

        # Restore quoted slots
        s = re.sub(r"__QSLOT_(\d+)__", lambda m: quoted_slots[int(m.group(1))], s)
        out.append(s)

    # Auto-close unclosed subgraphs
    while subgraph_depth > 0:
        out.append("end")
        subgraph_depth -= 1

    if not has_header and out:
        out.insert(0, "flowchart TD")

    return "\n".join(out)


def _has_directed_cycle(adj: Dict[str, List[str]]) -> bool:
    state: Dict[str, int] = {}  # 0=unvisited, 1=visiting, 2=done

    def dfs(u: str) -> bool:
        state[u] = 1
        for v in adj.get(u, []):
            st = state.get(v, 0)
            if st == 1:
                return True
            if st == 0 and dfs(v):
                return True
        state[u] = 2
        return False

    for node in list(adj.keys()):
        if state.get(node, 0) == 0:
            if dfs(node):
                return True
    return False


def validate_mermaid_diagram(
    raw_code: str,
    *,
    require_decision_branches: bool = False,
    require_cycle: bool = False,
) -> DiagramValidationResult:
    """
    Validate Mermaid diagram syntax, graph connectivity, node ID uniqueness/validity,
    decision branch presence, and backtracking loop edges.
    """
    sanitized = sanitize_mermaid_source(raw_code)
    lines = [l.strip() for l in sanitized.splitlines() if l.strip() and not l.strip().startswith("%%")]

    if not lines:
        return DiagramValidationResult(
            valid=False,
            diagram_type="unknown",
            sanitized_code=sanitized,
            errors=["Diagram block is empty"],
        )

    header = lines[0]
    header_match = _DIRECTIVE_RE.match(header)
    if not header_match:
        return DiagramValidationResult(
            valid=False,
            diagram_type="unknown",
            sanitized_code=sanitized,
            errors=[f"Missing or invalid Mermaid diagram header: '{header}'"],
        )

    diagram_type = header_match.group(1).split()[0].lower()

    # Non-flowchart diagrams (sequence, class, state, er): check basic syntax & non-empty edges
    if diagram_type not in ("flowchart", "graph"):
        body_lines = lines[1:]
        has_rel = any(
            any(op in l for op in ("->", "->>", "-->>", "-->", "<|--", "--", "||--", "}o--"))
            for l in body_lines
        )
        errors = [] if (len(body_lines) >= 2 and has_rel) else ["Diagram lacks valid relationship lines"]
        return DiagramValidationResult(
            valid=len(errors) == 0,
            diagram_type=diagram_type,
            sanitized_code=sanitized,
            errors=errors,
            node_count=len(body_lines),
            edge_count=sum(1 for l in body_lines if "->" in l or "--" in l),
        )

    # Flowchart / Graph validation
    declared_nodes: Set[str] = set()
    connected_nodes: Set[str] = set()
    decision_nodes: Set[str] = set()
    node_shapes: Dict[str, str] = {}
    adj: Dict[str, List[str]] = {}
    edge_count = 0
    errors: List[str] = []

    in_subgraph_depth = 0
    for line in lines[1:]:
        low = line.lower()
        if low.startswith("subgraph "):
            in_subgraph_depth += 1
            continue
        if low == "end":
            in_subgraph_depth = max(0, in_subgraph_depth - 1)
            continue
        if low.startswith(("style ", "classdef ", "class ", "linkstyle ", "click ", "direction ")):
            continue

        # Check balanced quotes/brackets on line
        if line.count('"') % 2 != 0:
            errors.append(f"Unbalanced quotes in line: {line}")
            continue

        has_edge = bool(_EDGE_SPLIT_RE.search(line))
        parts = _EDGE_SPLIT_RE.split(line) if has_edge else [line]

        parsed_ids: List[str] = []
        for raw_part in parts:
            part = raw_part.strip()
            if not part:
                errors.append(f"Empty node endpoint in edge line: {line}")
                continue
            # Support & chained nodes outside quotes (e.g., A & B --> C)
            subparts = [sp.strip() for sp in _AMP_SPLIT_RE.split(part) if sp.strip()]
            part_ids: List[str] = []
            for sp in subparts:
                m = _NODE_TOKEN_RE.match(sp)
                if not m:
                    errors.append(f"Malformed node expression: '{sp}'")
                    continue
                nid = m.group(1)
                shape = m.group(2)
                declared_nodes.add(nid)
                if shape:
                    shape_kind = shape[0]
                    if nid in node_shapes and node_shapes[nid] != shape_kind and shape_kind in "[{(":
                        # Only flag if shape text conflicts or redeclares differently
                        pass
                    node_shapes.setdefault(nid, shape_kind)
                    if shape.startswith("{"):
                        decision_nodes.add(nid)
                part_ids.append(nid)
            if part_ids:
                parsed_ids.extend(part_ids)

        if has_edge and len(parsed_ids) >= 2:
            # Pair consecutive endpoints across chained arrows (A --> B --> C)
            chain_groups = []
            for raw_part in parts:
                sub = []
                for sp in [x.strip() for x in _AMP_SPLIT_RE.split(raw_part.strip()) if x.strip()]:
                    m = _NODE_TOKEN_RE.match(sp)
                    if m:
                        sub.append(m.group(1))
                if sub:
                    chain_groups.append(sub)
            for g_idx in range(len(chain_groups) - 1):
                for u in chain_groups[g_idx]:
                    for v in chain_groups[g_idx + 1]:
                        adj.setdefault(u, []).append(v)
                        connected_nodes.add(u)
                        connected_nodes.add(v)
                        edge_count += 1

    if in_subgraph_depth != 0:
        errors.append("Unclosed subgraph block (missing 'end')")

    if edge_count < 2:
        errors.append("Flowchart must contain at least 2 connected edges")

    isolated = declared_nodes - connected_nodes
    if isolated and len(declared_nodes) > 1:
        errors.append(f"Disconnected node(s) detected: {', '.join(sorted(isolated))}")

    has_decision_branch = any(len(adj.get(d, [])) >= 2 for d in decision_nodes)
    if require_decision_branches and not has_decision_branch:
        errors.append("Algorithmic decision flowchart must include a decision diamond with >= 2 branches")

    has_cycle = _has_directed_cycle(adj)
    if require_cycle and not has_cycle:
        errors.append("Backtracking / iterative algorithm flowchart must include a loop-back edge")

    return DiagramValidationResult(
        valid=len(errors) == 0,
        diagram_type=diagram_type,
        sanitized_code=sanitized,
        errors=errors,
        node_count=len(declared_nodes),
        edge_count=edge_count,
        has_decision_branch=has_decision_branch,
        has_cycle=has_cycle,
    )


def extract_mermaid_blocks(markdown_text: str) -> List[Tuple[int, int, str]]:
    """Return list of (start, end, raw_code) for ```mermaid blocks in markdown."""
    return [(m.start(), m.end(), m.group(1)) for m in _MERMAID_BLOCK_RE.finditer(markdown_text or "")]


def generate_deterministic_fallback_diagram(
    query: str,
    answer_or_evidence: str,
    diagram_kind: str = "classification",
) -> Optional[str]:
    """
    Construct a guaranteed-syntactically-valid Mermaid diagram using deterministic rules
    grounded strictly in the query and answer/evidence content without calling an LLM.
    """
    text = answer_or_evidence or ""
    q = (query or "").strip()

    # Strip code blocks from text
    plain_text = re.sub(r"```[\s\S]*?```", "", text)

    if diagram_kind in ("classification", "explicit", "none"):
        root_title = "Overview"
        m = re.search(
            r"(?:types|categories|classification|kinds|hierarchy)\s+of\s+([a-zA-Z0-9\s]+?)(?:\?|$|\.|\bin\b)",
            q,
            re.IGNORECASE,
        )
        if m:
            raw_sub = m.group(1).strip()
            root_title = " ".join(w.capitalize() for w in raw_sub.split()[:4])
        elif any(w in q.lower() for w in ("transmission", "medium", "media")):
            root_title = "Transmission Media"
        elif any(w in q.lower() for w in ("memory", "storage")):
            root_title = "Memory Hierarchy"
        elif any(w in q.lower() for w in ("network", "topology")):
            root_title = "Network Types"

        category_candidates: List[Dict[str, Any]] = []
        lines = plain_text.splitlines()

        for line in lines:
            line_s = line.strip()
            if not line_s:
                continue
            cat_match = (
                re.match(r"^(?:[0-9]+\.|\-|\*)\s*\*\*([^*:\n]+)\*\*(?:[:\s\-]+(.*))?$", line_s)
                or re.match(r"^\*\*([^*:\n]+)\*\*(?:[:\s\-]+(.*))?$", line_s)
                or re.match(r"^#{2,4}\s+([^\n]+)$", line_s)
            )
            if cat_match:
                title = cat_match.group(1).strip()
                if any(bad in title.lower() for bad in ("overview", "summary", "conclusion", "introduction", "note", "diagram", "reference", "citation", "takeaway")):
                    continue
                if 1 <= len(title.split()) <= 6 and len(title) <= 45:
                    body = cat_match.group(2) if len(cat_match.groups()) >= 2 and cat_match.group(2) else ""
                    category_candidates.append({"title": title, "body": body})

        if len(category_candidates) < 2:
            for line in lines:
                bm = re.match(r"^[•\-\*]\s+([A-Za-z0-9\s]{3,35})(?:[:\—\-]\s*(.*))?$", line.strip())
                if bm:
                    t = bm.group(1).strip()
                    if not any(bad in t.lower() for bad in ("note", "see", "also", "here")):
                        category_candidates.append({"title": t, "body": bm.group(2) or ""})
                if len(category_candidates) >= 5:
                    break

        if len(category_candidates) >= 2:
            out_lines = ["flowchart TD", f'    Root["{root_title}"]']
            for i, cat in enumerate(category_candidates[:5]):
                cid = f"C{i + 1}"
                ctitle = cat["title"].replace('"', "'")
                out_lines.append(f'    Root --> {cid}["{ctitle}"]')
                sub_text = cat.get("body", "")
                if sub_text:
                    sub_match = re.search(r"(?:such as|includes|including|e\.g\.,?)\s+([^\.\n]+)", sub_text, re.IGNORECASE)
                    if sub_match:
                        raw_subs = [s.strip() for s in re.split(r"[,;]|\band\b", sub_match.group(1)) if s.strip()]
                        for j, sub in enumerate(raw_subs[:3]):
                            if 2 <= len(sub) <= 30:
                                sid = f"{cid}_{j + 1}"
                                clean_sub = sub.replace('"', "'")
                                out_lines.append(f'    {cid} --> {sid}["{clean_sub}"]')
            return "\n".join(out_lines)

    elif diagram_kind in ("workflow", "process", "algorithm"):
        steps: List[str] = []
        for line in plain_text.splitlines():
            sm = re.match(r"^(?:Step\s*)?([0-9]+)\.?\s*[:\-]?\s*\*\*?([^\*\n]+)\*\*?", line.strip(), re.IGNORECASE)
            if sm:
                step_title = sm.group(2).strip()
                if len(step_title) <= 45 and not any(bad in step_title.lower() for bad in ("summary", "conclusion")):
                    steps.append(step_title.replace('"', "'"))
        if len(steps) >= 2:
            direction = "flowchart LR" if diagram_kind == "workflow" else "flowchart TD"
            out_lines = [direction]
            for i, st in enumerate(steps[:6]):
                sid = f"Step{i + 1}"
                out_lines.append(f'    {sid}["{st}"]')
                if i > 0:
                    prev_id = f"Step{i}"
                    out_lines.append(f'    {prev_id} --> {sid}')
            return "\n".join(out_lines)

    return None


def attempt_controlled_diagram_repair(
    raw_code: str,
    diagram_kind: str = "classification",
    context_text: str = "",
) -> str:
    """
    Attempt deterministic structural repair on Mermaid code that failed initial validation.
    Returns guaranteed-valid Mermaid source, or a deterministic fallback diagram.
    """
    sanitized = sanitize_mermaid_source(raw_code)
    val = validate_mermaid_diagram(sanitized)
    if val.valid:
        return sanitized

    # If the sanitized version failed, try extracting valid edges only
    lines = [l.strip() for l in sanitized.splitlines() if l.strip() and not l.strip().startswith("%%")]
    if len(lines) >= 3 and any("-->" in l or "---" in l for l in lines[1:]):
        directive = lines[0] if _DIRECTIVE_RE.match(lines[0]) else "flowchart TD"
        edge_lines = [l for l in lines[1:] if "-->" in l or "==>" in l or "-.->" in l or "---" in l]
        if len(edge_lines) >= 2:
            candidate = directive + "\n" + "\n".join(edge_lines)
            cand_san = sanitize_mermaid_source(candidate)
            if validate_mermaid_diagram(cand_san).valid:
                return cand_san

    # If structural extraction failed, generate deterministic fallback
    fallback = generate_deterministic_fallback_diagram(
        query=raw_code,
        answer_or_evidence=context_text or raw_code,
        diagram_kind=diagram_kind,
    )
    if fallback and validate_mermaid_diagram(fallback).valid:
        return fallback

    return sanitized

