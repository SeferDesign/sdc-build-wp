// Tracks which files each owner (a style or script entry, or a block) depends on, in both directions.
export default class DependencyGraph {

	constructor() {
		this.dependencies = new Map();
		this.dependents = new Map();
	}

	get(owner) {
		return this.dependencies.get(owner);
	}

	set(owner, dependencies) {
		this.delete(owner);
		this.dependencies.set(owner, dependencies);

		for (const dependency of dependencies) {
			if (!this.dependents.has(dependency)) {
				this.dependents.set(dependency, new Set());
			}

			this.dependents.get(dependency).add(owner);
		}
	}

	delete(owner) {
		for (const dependency of this.dependencies.get(owner) || []) {
			const owners = this.dependents.get(dependency);
			owners?.delete(owner);
			if (owners?.size === 0) {
				this.dependents.delete(dependency);
			}
		}

		this.dependencies.delete(owner);
	}

	dependentsOf(dependency) {
		return new Set(this.dependents.get(dependency));
	}

	dependentsUnder(prefix) {
		const owners = new Set();
		for (const [dependency, dependents] of this.dependents) {
			if (dependency.startsWith(prefix)) { dependents.forEach(owner => owners.add(owner)); }
		}
		return owners;
	}

}
