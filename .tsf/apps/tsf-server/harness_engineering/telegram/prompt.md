# Telegram

The engineer can work the board from a Telegram bot. The bot is deterministic: commands and buttons, no free chat, no model behind it. It is a second interface on the same tickets and the same deploy target.

One-time command requests from `kanban_ask_command` appear automatically in the owner's private chat. Only the engineer can run or decline them. Do not send duplicate instructions.

What the bot does, so you know what the engineer already sees:

- `/board` — counts per status and the MacBook's reachability.
- `/tickets [status]` and `/ticket <id>` — the same cards you work.
- `/new` — a step wizard that creates a ticket in Queue with a priority.
- `/deploy` and `/probe` — drain Pending Deploy or check the MacBook.
- Approve and Needs work buttons on a Review card call the same human gate you asked for. Needs work asks for the engineer's comment and passes it to you and the ticket.
- «Ответить» shows the questions. The engineer sends a single message, delivered verbatim as the ticket's answer.

Notifications are automatic and cost nothing. The bot sends and refreshes the requests from `kanban_ask_approval` and `kanban_ask_questions`, and clears the exchange when the engineer decides in Telegram or the factory. `kanban_upstream_auto_deploy` and `kanban_deploy_pending` report their outcome. A MacBook that comes back online or drops offline is announced while tickets wait for deploy.

`telegram_send` is your own channel: a short message to the engineer when something needs their eyes outside the board. Use it sparingly, for a blocker or a question that cannot wait for the board. When it fails, Telegram is off — say so in your answer and continue on the board.
