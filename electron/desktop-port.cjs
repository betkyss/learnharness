"use strict";

const net = require("node:net");

/**
 * Deterministic preferred localhost port for the packaged Electron Next.js
 * server. Keeping the same origin (`http://127.0.0.1:41731`) across app
 * restarts preserves Chromium localStorage (side-thread frame/mode, sidebar
 * open/folders/scroll state, kind filter, cached tails) instead of wiping it
 * on every launch with a random ephemeral port.
 */
const PREFERRED_DESKTOP_PORT = 41731;

function parsePreferredDesktopPort(env = process.env) {
	const raw = env?.LH_DESKTOP_PORT;
	if (!raw) return PREFERRED_DESKTOP_PORT;
	const parsed = Number.parseInt(String(raw), 10);
	if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) return PREFERRED_DESKTOP_PORT;
	return parsed;
}

function tryBindPort(port, host = "127.0.0.1") {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.unref();
		srv.once("error", reject);
		srv.listen(port, host, () => {
			const address = srv.address();
			const assigned = typeof address === "object" && address ? address.port : port;
			srv.close((closeErr) => (closeErr ? reject(closeErr) : resolve(assigned)));
		});
	});
}

/**
 * Prefer a deterministic localhost port so localStorage survives restarts,
 * transparently falling back to an OS-assigned ephemeral port if occupied.
 */
async function resolveDesktopPort({ preferredPort = PREFERRED_DESKTOP_PORT, host = "127.0.0.1" } = {}) {
	if (Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 65535) {
		try {
			return await tryBindPort(preferredPort, host);
		} catch (err) {
			if (err && err.code !== "EADDRINUSE" && err.code !== "EACCES") throw err;
		}
	}
	return tryBindPort(0, host);
}

module.exports = {
	PREFERRED_DESKTOP_PORT,
	parsePreferredDesktopPort,
	resolveDesktopPort,
};
