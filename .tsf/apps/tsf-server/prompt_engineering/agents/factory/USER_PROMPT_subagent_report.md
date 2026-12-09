# Subagent Report: {{name}}

## Purpose

The subagent you started, "{{name}}" ({{id}}), ended: {{status}}. Its answer is below. Use it for the work you started it for, and check it before you build on it.

## Variables

- `SUBAGENT`: {{id}}
- `STILL_RUNNING`: {{others}}

## Its Task

{{task}}

## Its Answer

{{result}}

## Definition Of Done

- When the work also needs answers from subagents in `STILL_RUNNING`, you ended your turn after one sentence on this answer: their answers arrive as messages like this one. You never waited or polled for them.
- Otherwise you used the answers for the work you started them for (the page that combines them, the reply the engineer asked for), or said why one falls short.
- When one fell short, you started another subagent or did the work yourself, if the work still matters.
- Your reply is one or two sentences: what the answer changed. It never mentions what a subagent cost.
