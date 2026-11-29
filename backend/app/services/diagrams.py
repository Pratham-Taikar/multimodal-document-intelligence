"""Semantic Mermaid diagram type selection, sanitization, and structural graph validation."""

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple


_MERMAID_BLOCK_RE = re.compile(r"```mermaid\s*\n([\s\S]*?)```", re.IGNORECASE)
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
    """Strip enclosing single quotes or double quotes, and escape internal double quotes."""
    s = (txt or "").strip()
    if (s.startswith("'") and s.endswith("'") and len(s) >= 2) or (s.startswith('"') and s.endswith('"') and len(s) >= 2):
        s = s[1:-1].strip()
    return s.replace('"', "'")


def _clean_node_id(raw_id: str) -> str:
    """Ensure a safe alphanumeric node identifier with no spaces or invalid characters."""
    cleaned = re.sub(r"[^A-Za-z0-9_]", "_", (raw_id or "").strip())
    if cleaned and cleaned[0].isdigit():
        cleaned = "N_" + cleaned
    return cleaned or "Node"


def sanitize_mermaid_source(raw: str) -> str:
    """Normalize Mermaid syntax, discard preamble chatter/headings, and quote labels safely."""
    text = (raw or "").strip()
    text = re.sub(r"^```(?:mermaid)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"```\s*$", "", text).strip()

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

        # Protect already-quoted labels so inner brackets like color[v] aren't re-quoted
        quoted_slots: List[str] = []

        def _stash_quote(qm: re.Match[str]) -> str:
            quoted_slots.append(qm.group(0))
            return f"__QSLOT_{len(quoted_slots) - 1}__"

        s = _QUOTED_STR_RE.sub(_stash_quote, s)

        # Normalize unicode arrows and lone arrows without mangling -->, ==>, -.->
        s = s.replace("→", " --> ")
        s = re.sub(r"(?<![-=.])->(?![->])", " --> ", s)
        s = re.sub(r";\s*$", "", s)

        # Edge labels: -->|'label'| or -->|label| -> -->|"label"|
        s = re.sub(
            r'(-->|==>|-\.->|---)\s*\|([^|\n\r]+)\|\s*',
            lambda m: (
                f'{m.group(1)}|{m.group(2).strip()}| '
                if "__QSLOT_" in m.group(2)
                else f'{m.group(1)}|"{_clean_label_content(m.group(2))}"| '
            ),
            s,
        )

        # Stadium nodes: A([Text]) / A(['Text']) -> A(["Text"])
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\(\[([^\]\n\r]+)\]\)',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}(["{_clean_label_content(m.group(2))}"])',
            s,
        )
        # Circle nodes: A((Text)) / A(('Text')) -> A(("Text"))
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\(\(([^\)\n\r]+)\)\)',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}(("{_clean_label_content(m.group(2))}"))',
            s,
        )
        # Square bracket nodes: A[Text] / A['Text'] -> A["Text"]
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\[([^\[\]\n\r]+)\]',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}["{_clean_label_content(m.group(2))}"]',
            s,
        )
        # Curly decision nodes: A{Text} / A{'Text'} -> A{"Text"}
        s = re.sub(
            r'\b([A-Za-z][A-Za-z0-9_]*)\s*\{([^\{\}\n\r]+)\}',
            lambda m: m.group(0) if "__QSLOT_" in m.group(2) else f'{_clean_node_id(m.group(1))}{{"{_clean_label_content(m.group(2))}"}}',
            s,
        )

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

