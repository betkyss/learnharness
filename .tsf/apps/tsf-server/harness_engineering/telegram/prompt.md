# Telegram

The engineer can work the board from a Telegram bot. The bot is deterministic: commands and buttons, no free chat, no model behind it. It is a second interface on the same tickets and the same deploy target.

What the bot does, so you know what the engineer already sees:

- `/board` — counts per status and the MacBook's reachability.
- `/tickets [status]` and `/ticket <id>` — the same cards you work.
- `/new` — a step wizard that creates a ticket in Queue with a priority.
- `/deploy` and `/probe` — drain Pending Deploy or check the MacBook.
- Approve and Needs work buttons on a Review card call the same human gate you asked for, with the reason written back to the ticket and to you as a follow-up answer.

Notifications are automatic and cost nothing: when you call `kanban_ask_approval` the engineer gets the question with Approve / Needs work buttons; when you call `kanban_ask_questions` the engineer gets the numbered questions with an «Ответить» button only (no Approve); `kanban_merge_deploy`, `kanban_upstream_auto_deploy` and `kanban_deploy_pending` report their outcome; a MacBook that comes back online or drops offline is announced while tickets wait for deploy.

`telegram_send` is your own channel: a short message to the engineer when something needs their eyes outside the board. Use it sparingly, for a blocker or a question that cannot wait for the board. When it fails, Telegram is off — say so in your answer and continue on the board.
