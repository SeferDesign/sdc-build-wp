// Hot markup updates: patch the page with what changed between the old and new server HTML.
// Comparing server HTML with server HTML leaves whatever scripts did to the live page alone.
// Anything that cannot be placed with certainty throws, and the page reloads instead.
window.sdcHotMarkup = (() => {
	const fetchPage = async () => {
		const response = await fetch(window.location.href, { headers: { Accept: 'text/html' }, cache: 'no-store' });
		return { status: response.status, document: new DOMParser().parseFromString(await response.text(), 'text/html') };
	};

	// Meta tags show nothing on the page, and Query Monitor's panel reports on each request. Both are left alone.
	const isSkipped = element => element.nodeName === 'META' || /^(?:query-monitor|wp-admin-bar-query-monitor)/.test(element.id);
	const meaningful = node => [...node.childNodes].filter(child =>
		(child.nodeType === 1 && !isSkipped(child)) || (child.nodeType === 3 && child.textContent.trim()));
	const signature = node => node.nodeType === 3 ? '#text' : `${node.nodeName}#${node.id}`;
	const serverClasses = node => [...(node.classList || [])];
	const isScript = node => node.nodeName === 'SCRIPT' || !!node.querySelector?.('script');

	// Signed media URLs and BrowserSync's cache busters change without the file changing.
	const stable = value => value?.replace(/[?&](?:X-Amz-[A-Za-z-]+|browsersync)=[^&\s]*/g, '') ?? value;

	// Some values differ on every request (random ids, form tokens). Whatever differs between two copies of an unedited page is ignored.
	const noiseKey = (element, name) => [element.nodeName, element.getAttribute('class'), element.getAttribute('name'),
		element.nodeName === 'SCRIPT' ? element.textContent.slice(0, 40) : '', name].join('|');
	const ignored = new WeakMap();

	function learnNoise(one, two, noise) {
		if (one.nodeName !== two.nodeName) { return noise; }
		for (const { name, value } of one.attributes) {
			if (stable(two.getAttribute(name)) !== stable(value)) { noise.add(noiseKey(one, name)); }
		}
		if (one.nodeName === 'SCRIPT' && one.textContent !== two.textContent) { noise.add(noiseKey(one, '#text')); }
		if (one.children.length === two.children.length) {
			[...one.children].forEach((child, index) => learnNoise(child, two.children[index], noise));
		}
		return noise;
	}

	function scrub(page, noise) {
		for (const element of page.document.querySelectorAll('*')) {
			const names = [...element.getAttributeNames(), ...(element.nodeName === 'SCRIPT' ? ['#text'] : [])]
				.filter(name => noise.has(noiseKey(element, name)));
			const signed = [...element.attributes].filter(({ name, value }) => !names.includes(name) && stable(value) !== value);
			if (!names.length && !signed.length) { continue; }
			const read = name => [name, name === '#text' ? element.textContent : element.getAttribute(name)];
			ignored.set(element, [...names, ...signed.map(({ name }) => name)].map(read));
			for (const name of names) {
				if (name === '#text') { element.textContent = ''; } else { element.removeAttribute(name); }
			}
			for (const { name, value } of signed) { element.setAttribute(name, stable(value)); }
		}
		return { ...page, noise };
	}

	// A copy for the live page, with the ignored values put back.
	function adopt(node) {
		const copy = document.importNode(node, true);
		if (node.nodeType !== 1) { return copy; }
		const copies = [copy, ...copy.querySelectorAll('*')];
		[node, ...node.querySelectorAll('*')].forEach((source, index) => {
			for (const [name, value] of ignored.get(source) || []) {
				if (name === '#text') { copies[index].textContent = value; } else { copies[index].setAttribute(name, value); }
			}
		});
		return copy;
	}

	// The live node for a server node: same tag, identifying attributes and server classes, at the same position among its lookalikes.
	// Text is found by position alone, because greetings, counts and dates differ from one request to the next.
	function locate(old, oldSiblings, live) {
		// An id finds the element even when a script has moved it.
		const byId = old.id && document.getElementById(old.id);
		if (byId && byId.nodeName === old.nodeName) { return byId; }
		const matches = node => {
			if (old.nodeType === 3) { return node.nodeType === 3; }
			return node.nodeName === old.nodeName &&
				['id', 'name', 'rel', 'href', 'src', 'type'].every(name => !old.hasAttribute(name) || stable(node.getAttribute(name)) === old.getAttribute(name)) &&
				serverClasses(old).every(name => node.classList.contains(name));
		};
		const expected = oldSiblings.filter(matches);
		const found = meaningful(live).filter(matches);
		if (!found.length || found.length !== expected.length) {
			const description = old.nodeType === 3 ? `text "${old.textContent.trim().slice(0, 40)}"` : signature(old);
			throw new Error(`cannot place ${description} in ${live.nodeName}${live.id ? `#${live.id}` : ''}`);
		}
		return found[expected.indexOf(old)];
	}

	// Longest run of identical children, so insertions and removals do not shift everything after them.
	function unchangedPairs(before, after) {
		const lengths = Array.from({ length: before.length + 1 }, () => new Array(after.length + 1).fill(0));
		for (let i = before.length - 1; i >= 0; i--) {
			for (let j = after.length - 1; j >= 0; j--) {
				lengths[i][j] = before[i].isEqualNode(after[j]) ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
			}
		}
		const pairs = [];
		for (let i = 0, j = 0; i < before.length && j < after.length;) {
			if (before[i].isEqualNode(after[j])) {
				pairs.push([i++, j++]);
			} else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
				i++;
			} else {
				j++;
			}
		}
		return pairs;
	}

	function patchAttributes(old, next, live, changes) {
		for (const { name } of [...old.attributes]) {
			if (name !== 'class' && !next.hasAttribute(name)) { changes.push(() => live.removeAttribute(name)); }
		}
		for (const { name, value } of [...next.attributes]) {
			if (name === 'class' || old.getAttribute(name) === value) { continue; }
			const full = ignored.get(next)?.find(([ignoredName]) => ignoredName === name)?.[1] ?? value;
			changes.push(() => live.setAttribute(name, full));
		}
		// Classes are applied one by one to keep those added by scripts.
		const before = serverClasses(old);
		const after = serverClasses(next);
		if (before.join(' ') !== after.join(' ')) {
			changes.push(() => {
				live.classList.remove(...before.filter(name => !after.includes(name)));
				live.classList.add(...after.filter(name => !before.includes(name)));
			});
		}
	}

	// A changed script that differs only by its ?ver= needs nothing: a rebuilt script reloads the page by itself.
	function isSameScript(old, next) {
		const unversioned = node => {
			const copy = node.cloneNode(true);
			if (copy.hasAttribute('src')) { copy.setAttribute('src', copy.getAttribute('src').replace(/[?&]ver=[^&]*/, '')); }
			return copy;
		};
		return unversioned(old).isEqualNode(unversioned(next));
	}

	// Collects every change before applying any, so a page is never left half updated.
	function diff(old, next, live, changes) {
		if (old.isEqualNode(next)) { return; }
		if (old.nodeName === 'SCRIPT') {
			if (isSameScript(old, next)) { return; }
			throw new Error('a script changed');
		}
		if (old.nodeType === 1) { patchAttributes(old, next, live, changes); }
		const before = meaningful(old);
		const after = meaningful(next);
		let i = 0;
		let j = 0;
		for (const [oldIndex, newIndex] of [...unchangedPairs(before, after), [before.length, after.length]]) {
			const removed = before.slice(i, oldIndex);
			const added = after.slice(j, newIndex);
			while (removed.length && added.length && signature(removed[0]) === signature(added[0])) {
				const oldChild = removed.shift();
				const newChild = added.shift();
				if (oldChild.nodeType === 3) {
					const target = locate(oldChild, before, live);
					changes.push(() => { target.textContent = newChild.textContent; });
				} else {
					diff(oldChild, newChild, locate(oldChild, before, live), changes);
				}
			}
			for (const node of removed) {
				if (isScript(node)) { throw new Error('a script was removed'); }
				const target = locate(node, before, live);
				changes.push(() => target.remove());
			}
			if (added.length) {
				if (added.some(isScript)) { throw new Error('a script was added'); }
				const anchor = oldIndex < before.length ? locate(before[oldIndex], before, live) : null;
				changes.push(() => added.forEach(node => live.insertBefore(adopt(node), anchor)));
			}
			i = oldIndex + 1;
			j = newIndex + 1;
		}
	}

	async function baseline() {
		await new Promise(resolve => {
			if (document.readyState === 'complete') { resolve(); } else { window.addEventListener('load', resolve); }
		});
		const [one, two] = [await fetchPage(), await fetchPage()];
		const noise = learnNoise(one.document.documentElement, two.document.documentElement, new Set());
		return scrub(one, noise);
	}

	const isAdmin = /^\/wp-(?:admin|login)/.test(window.location.pathname);
	// Requesting these again would repeat what they do, such as adding to the cart.
	const actsOnRequest = [...new URLSearchParams(window.location.search).keys()]
		.some(key => /^(?:add-to-cart|remove_item|undo_item|action|_wpnonce)$/.test(key));
	const startURL = window.location.href;
	let previous = isAdmin || actsOnRequest ? null : baseline().catch(() => null);
	let queue = Promise.resolve();

	async function apply() {
		const old = await previous;
		if (!old || window.location.href !== startURL) { throw new Error('no baseline for this page'); }
		const next = scrub(await fetchPage(), old.noise);
		if (next.status !== old.status) { throw new Error(`status changed to ${next.status}`); }
		const changes = [];
		for (const part of ['head', 'body']) {
			diff(old.document[part], next.document[part], document[part], changes);
		}
		changes.forEach(change => change());
		previous = Promise.resolve(next);
		if (document.title !== next.document.title) { document.title = next.document.title; }
		if (changes.length) { document.dispatchEvent(new CustomEvent('sdc:hot-update')); }
	}

	return {
		update() {
			queue = queue.then(apply).catch(error => {
				console.info(`sdc-build-wp: reloading, ${error.message}`);
				window.location.reload();
			});
		}
	};
})();
