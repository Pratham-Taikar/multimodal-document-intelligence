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


def test_classify_diagram_intent():
    from app.services.diagrams import classify_diagram_intent

    # Positive classification & architecture & workflow queries
    req, kind, dtype = classify_diagram_intent("Tell me about the types of medium")
    assert req is True
    assert kind == "classification"
    assert dtype == "flowchart TD"

    req, kind, dtype = classify_diagram_intent("Explain the working of BFS with a flowchart")
    assert req is True
    assert kind == "algorithm"
    assert dtype == "flowchart TD"

    req, kind, dtype = classify_diagram_intent("Show the architecture of a RAG system")
    assert req is True
    assert kind == "architecture"
    assert dtype == "flowchart TD"

    req, kind, dtype = classify_diagram_intent("Explain the types of transmission media")
    assert req is True
    assert kind == "classification"
    assert dtype == "flowchart TD"

    # Negative definition and summary queries
    req, kind, _ = classify_diagram_intent("What is the definition of BFS?")
    assert req is False
    assert kind == "none"

    req, kind, _ = classify_diagram_intent("Give me a short summary of this chapter")
    assert req is False
    assert kind == "none"

    req, kind, _ = classify_diagram_intent("Define transmission media")
    assert req is False
    assert kind == "none"


def test_deterministic_fallback_diagram_generation():
    from app.services.diagrams import generate_deterministic_fallback_diagram

    answer_text = """
    Physical transmission media are generally categorized into:

    1. **Copper Media**: Includes twisted pair cables and coaxial cables used for electrical signals.
    2. **Optical Fiber Media**: Transmits modulated light pulses through glass fibers.
    3. **Wireless Media**: Uses electromagnetic frequencies such as radio waves and microwaves.
    """
    fallback = generate_deterministic_fallback_diagram(
        "Tell me about the types of medium",
        answer_text,
        "classification",
    )
    assert fallback is not None
    assert "flowchart TD" in fallback
    assert 'Root["Transmission Media"]' in fallback or 'Root["Medium"]' in fallback
    assert 'C1["Copper Media"]' in fallback
    assert 'C2["Optical Fiber Media"]' in fallback
    assert 'C3["Wireless Media"]' in fallback

    res = validate_mermaid_diagram(fallback)
    assert res.valid is True
    assert res.edge_count >= 3


def test_attempt_controlled_diagram_repair_unquoted_nodes():
    from app.services.diagrams import attempt_controlled_diagram_repair

    malformed = """flowchart TD
    Transmission Media --> Guided Media
    Transmission Media --> Unguided Media
    Guided Media --> Twisted Pair Cable & Coaxial Cable
    Unguided Media --> Radio Waves
    """
    repaired = attempt_controlled_diagram_repair(malformed, "classification")
    assert 'Transmission_Media["Transmission Media"]' in repaired
    assert 'Guided_Media["Guided Media"]' in repaired

    res = validate_mermaid_diagram(repaired)
    assert res.valid is True
    assert res.node_count >= 4


def test_sanitize_normalizes_malformed_connectors_and_unmatched_parens():
    malformed = """flowchart TD
    A["Physical Media [Layer 1]"] - --> B["Copper Media {UTP}"]
    B - -> C["Variable Length)"]
    C ---> D["Addressing (Standard)"]
    D --> E["Option A) Guided"]
    E --> F["Port: 8080"]
    F --> G["café: 100% 🚀"]
    """
    sanitized = sanitize_mermaid_source(malformed)
    assert "- -->" not in sanitized
    assert "- ->" not in sanitized
    assert "-->" in sanitized
    assert 'A["Physical Media [Layer 1]"]' in sanitized
    assert 'B["Copper Media {UTP}"]' in sanitized
    assert 'C["Variable Length"]' in sanitized
    assert 'D["Addressing (Standard)"]' in sanitized
    assert 'E["Option A) Guided"]' in sanitized
    assert 'F["Port: 8080"]' in sanitized
    assert 'G["café: 100% 🚀"]' in sanitized

    res = validate_mermaid_diagram(sanitized)
    assert res.valid is True


