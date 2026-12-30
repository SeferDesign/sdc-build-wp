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

// CSS can only be swapped into a matching <link>. Stylesheets a page prints inline need a full reload.
function reloadForUnlinkedCSS(file) {
	if (file.ext !== 'css') { return; }
	if (file.basename.endsWith('-rtl.css') && document.dir !== 'rtl') { return; }
	const isLinked = [...document.querySelectorAll('link[rel~="stylesheet"]')]
		.some(link => new URL(link.href).pathname.endsWith(`/${file.path}`));
	if (isLinked) { return; }
	// Inlined CSS is part of the markup, so it can be patched in place.
	if (window.sdcHotMarkup) {
		window.sdcHotMarkup.update();
	} else {
		window.location.reload();
	}
}

const socketInterval = setInterval(() => {
	socket = window.___browserSync___?.socket;
	if (socket) {
		if (!checkedForPort) { redirectAdminFromPort(); }
		socket.on('file:reload', reloadForUnlinkedCSS);
		socket.on('sdc:markup', () => window.sdcHotMarkup?.update());
		clearInterval(socketInterval);
	}
}, 500);
