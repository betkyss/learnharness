# Team Message: {{title}}

## Purpose

{{from}} sent you a team message in {{conversation_id}} "{{title}}", a {{kind}} conversation. Read it and act on it in your own lane, with your own tools. The sender reads your answer only when you send one with `team_send`.

## Variables

- `CONVERSATION`: {{conversation_id}}
- `MESSAGE`: {{message_id}}
- `FROM`: {{from}}
- `PARTICIPANTS`: {{participants}}
- `ADDRESSED`: {{addressed}}

## Earlier In The Conversation

{{recent}}

## Refs

{{refs}}

## Message

{{text}}

## Definition Of Done

- You decided by `ADDRESSED` and the conversation prompt whether this message is yours. When it is not, you did nothing and stayed quiet.
- When it is yours: the work that fits your lane is done with your own tools, not described, and work in another member's lane went to that member with `team_send`.
- You replied in `CONVERSATION` with `team_send` only when you have an answer, a result, a question or a blocker, short unless detail was asked for. You never sent a bare acknowledgement, a thank-you or "on it".
- Your status line (`team_status`) says where you stand when it changed: working, waiting, needs-engineer or done.
- Your reply here is one sentence: what you did.
