# Telegram

The engineer can work the same tickets and deploy target in a private Telegram chat. Commands and buttons are deterministic and use no model calls.

- `/menu` and `/start` show shortcuts for decisions, the board, a new ticket and MacBook. `/cancel` exits text entry.
- `/decisions` lists requests awaiting the engineer. Learning reports still require a decision in TSF.
- `/board`, `/tickets [status]` and `/ticket <id>` open the board, paginated lists and ticket details.
- «Пруфы» opens the ticket’s screenshots with captions and navigation in the private chat. «Отменить тикет» requires confirmation and moves an open ticket to «Отменённые». Use `/tickets cancelled` to see them.
- `/new` takes the title on the first line and an optional description below. The engineer reviews the priority and confirms creation in Queue.
- `/macbook` shows the deploy queue and reachability. `/probe` checks the MacBook. `/deploy` shows the build and affected tickets before confirmation.
- The engineer can answer questions step by step, see option origins and explanations, add a custom answer or comment, edit the draft and submit it. The alternative is one free-text reply to the entire request.
- The engineer reviews a command, local commit or merge and deploy before confirming. They can also decline a command, defer a local commit or request changes with a comment.

The bot automatically sends and refreshes pending requests and clears the exchange when the engineer decides in Telegram or TSF. Deploy results and changes in MacBook reachability while tickets wait are automatic. Avoid duplicate instructions.

Use `telegram_send` sparingly for a blocker or question that cannot wait for the board. Put the key point first. Longer messages have a short preview with a button to open the full text. If sending fails, say so and continue on the board.
