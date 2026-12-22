'use strict';

// Child of perf-session only. Bind an OS-assigned port, then return it
// through the inherited IPC channel instead of trusting an existing app.
if (!process.send || !process.env.LH_DATA_DIR || process.env.LH_IGNORE_ENV_KEYS !== '1') process.exit(1);
process.on('disconnect', () => process.exit());
const http = require('node:http');
const next = require('next')({ dev: false, hostname: '127.0.0.1' });
next.prepare().then(() => {
	const handle = next.getRequestHandler();
	const server = http.createServer((req, res) => handle(req, res));
	server.listen(0, '127.0.0.1', () => process.send(server.address().port));
});
