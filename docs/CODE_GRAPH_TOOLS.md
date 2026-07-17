# code-review-graph MCP — Tool Reference

> Extracted verbatim from `CLAUDE.md` (2026-07-16). Per global token rules, do
> NOT invoke these tools unless the user explicitly asks for a graph query,
> architecture overview, impact analysis or wiki generation.

## MCP Tools: code-review-graph

Graph at `.code-review-graph/graph.db` — 11 communities, auto-updates on file changes via hooks.

| Tool | Use when |
|------|----------|
| `get_architecture_overview` | High-level community map |
| `semantic_search_nodes` | Find functions/classes by name or keyword |
| `list_flows` / `get_flow` | Understand execution paths |
| `query_graph` | Trace callers, callees, imports, tests |
| `detect_changes` | Risk-scored review of recent changes |
| `get_impact_radius` | Blast radius of a change |
| `get_affected_flows` | Which execution paths impacted |
| `get_review_context` | Source snippets for review — token-efficient |
| `refactor_tool` | Plan renames, find dead code |

**Always graph-first. Grep/Read only when graph insufficient.**

---

