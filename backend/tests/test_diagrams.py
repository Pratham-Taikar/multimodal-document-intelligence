"""Tests for Semantic Mermaid Diagram Selection, Sanitization, and Graph Structure Validation."""

from app.services.diagrams import (
    extract_mermaid_blocks,
    sanitize_mermaid_source,
    select_recommended_diagram_type,
    validate_mermaid_diagram,
)


def test_select_recommended_diagram_type():
    assert select_recommended_diagram_type("Draw a flowchart for graph coloring backtracking") == "flowchart TD"
    assert select_recommended_diagram_type("Show the TCP sequence diagram handshake") == "sequenceDiagram"
    assert select_recommended_diagram_type("Create an ER diagram for university database schema") == "erDiagram"
    assert select_recommended_diagram_type("Draw a state diagram for order lifecycle") == "stateDiagram-v2"
    assert select_recommended_diagram_type("Show the data flow pipeline") == "flowchart LR"


def test_validate_graph_coloring_backtracking_flowchart_passes():
    mermaid_code = """flowchart TD
    A["Start (Node v = 0)"] --> B{"All vertices colored?"}
    B -->|Yes| C(["Return Solution"])
    B -->|No| D["Try next color c (1..m)"]
    D --> E{"Is color c safe for v?"}
    E -->|Yes| F["Assign color[v] = c & recurse v + 1"]
    F --> B
    E -->|No| G["Reset & Backtrack"]
    G --> D
    """
    res = validate_mermaid_diagram(
        mermaid_code,
        require_decision_branches=True,
        require_cycle=True,
    )
    assert res.valid is True
    assert res.diagram_type == "flowchart"
    assert res.has_decision_branch is True
    assert res.has_cycle is True
    assert res.node_count >= 6
    assert res.edge_count >= 6


def test_validate_rejects_disconnected_nodes():
    bad = """flowchart TD
    A["Start"] --> B["Step 1"]
    B --> C["End"]
    Orphan["Disconnected Block"]
    """
    res = validate_mermaid_diagram(bad)
    assert res.valid is False
    assert any("Disconnected node" in err for err in res.errors)


def test_validate_rejects_missing_decision_branches_and_cycle_when_required():
    linear = """flowchart TD
    A["Init"] --> B["Color Node"]
    B --> C["Done"]
    """
    res = validate_mermaid_diagram(
        linear,
        require_decision_branches=True,
        require_cycle=True,
    )
    assert res.valid is False
    assert any("decision diamond" in err for err in res.errors)
    assert any("loop-back edge" in err for err in res.errors)


def test_sanitize_quotes_unquoted_labels_and_preserves_sequence_diagram():
    raw_flow = """```mermaid
    flowchart TD
    A[Start: Input Graph (V, E)] -> B{Safe Color?}
    B -->|Yes (Valid)| C[Assign Color]
    ```"""
    sanitized = sanitize_mermaid_source(raw_flow)
    assert 'A["Start: Input Graph (V, E)"]' in sanitized
    assert 'B{"Safe Color?"}' in sanitized
    assert '-->|"Yes (Valid)"|' in sanitized

    seq = """sequenceDiagram
    Client->>API: POST /rag/query
    API-->>Client: 200 JSON"""
    sanitized_seq = sanitize_mermaid_source(seq)
    assert "Client->>API: POST /rag/query" in sanitized_seq


def test_extract_mermaid_blocks():
    md = (
        "Here is the flow:\n\n"
        "```mermaid\nflowchart TD\nA[\"Start\"] --> B[\"End\"]\n```\n\n"
        "Done."
    )
    blocks = extract_mermaid_blocks(md)
    assert len(blocks) == 1
    assert 'A["Start"] --> B["End"]' in blocks[0][2]


def test_sanitize_repairs_single_quotes_and_brackets():
    """Exact reproduction of Category['Search Techniques and Approaches'] failure."""
    raw = """### Search Techniques Overview
    flowchart TD
    Category['Search Techniques and Approaches'] --> N1['Uninformed Search']
    N1 --> N2['Breadth-First Search (BFS)']
    """
    sanitized = sanitize_mermaid_source(raw)
    assert "### Search Techniques" not in sanitized
    assert 'Category["Search Techniques and Approaches"]' in sanitized
    assert 'N1["Uninformed Search"]' in sanitized
    assert 'N2["Breadth-First Search (BFS)"]' in sanitized
    assert "-->" in sanitized
    assert "- -->" not in sanitized

    res = validate_mermaid_diagram(sanitized)
    assert res.valid is True
    assert res.node_count == 3
    assert res.edge_count == 2


def test_sanitize_autocloses_unclosed_subgraphs():
    raw = """flowchart TD
    subgraph Search Strategies
    A["Start"] --> B["Explore Node"]
    B --> C["Finish"]
    """
    sanitized = sanitize_mermaid_source(raw)
    assert 'subgraph "Search Strategies"' in sanitized
    assert sanitized.endswith("end")
    res = validate_mermaid_diagram(sanitized)
    assert res.valid is True
    assert not any("Unclosed subgraph" in err for err in res.errors)


def test_sanitize_preserves_complex_labels_and_quotes():
    raw = """flowchart TD
    A[Node 1: Initialize (x = 0, y = 1)] -> B{Check: Is x < 10?}
    B -->|'Yes (Proceed)'| C(['Compute: x + y & log'])
    C --> B
    B -->|'No (Done)'| D[Return Result]
    """
    sanitized = sanitize_mermaid_source(raw)
    assert 'A["Node 1: Initialize (x = 0, y = 1)"]' in sanitized
    assert 'B{"Check: Is x < 10?"}' in sanitized
    assert '-->|"Yes (Proceed)"|' in sanitized
    assert 'C(["Compute: x + y & log"])' in sanitized
    assert '- -->' not in sanitized
    res = validate_mermaid_diagram(sanitized, require_decision_branches=True, require_cycle=True)
    assert res.valid is True


