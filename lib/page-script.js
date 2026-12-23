let socket = window.___browserSync___?.socket;

let checkedForPort = false;

function redirectAdminFromPort() {
	checkedForPort = true;
	if (!window.location.port) { return; }
	const url = new URL(window.location.href);
	const isAdmin = /^\/wp-admin(?:\/|$)/.test(url.pathname);
	const urlParams = new URLSearchParams(url.search);
	if (!isAdmin || urlParams.has('keepPort')) {
		return;
	}
	if (window.localProxyURL && window.localProxyURL !== '') {
		try {
			const proxyUrl = new URL(window.localProxyURL);
			if (proxyUrl.port) {
				url.port = proxyUrl.port;
			} else {
				url.port = '';
			}
		} catch (e) {
			url.port = '';
		}
	} else {
		url.port = '';
	}
	socket.emit('sdc:redirectAdminFromPort', {
		timestamp: Date.now(),
		port: window.location.port,
		from: window.location.href,
		to: url.toString()
	});
	window.location.replace(url.toString());
}

const socketInterval = setInterval(() => {
	socket = window.___browserSync___?.socket;
	if (socket) {
		if (!checkedForPort) { redirectAdminFromPort(); }
		clearInterval(socketInterval);
	}
}, 500);
