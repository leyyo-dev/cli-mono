/** The start order of the services of a run: who waits for whom, and the cycles found. */
export interface ServiceOrderResult {
  /**
   * The services each service starts after, by its name; every service of the run has an entry.
   * The calls inside a cycle are left out, so its members start together.
   */
  readonly after: ReadonlyMap<string, readonly string[]>;
  /**
   * The cycles, each as the path of one of them, closed (`['web', 'orders', 'web']`: web calls
   * orders, orders calls web).
   */
  readonly cycles: readonly (readonly string[])[];
}

/** Orders the services of a run by the calls between them. */
export interface ServiceOrder {
  /**
   * The start order from `calls` (a service and the services it calls, which must be ready
   * before it): a name that is not a service of the run and a call of a service to itself are
   * left out; services that call each other in a cycle are reported and wait for none of the
   * cycle.
   */
  of(calls: ReadonlyMap<string, readonly string[]>): ServiceOrderResult;
}

/**
 * The start order of the services `leyyo dev` runs together (cli-22): a caller starts after the
 * services it calls. A cycle (web calls orders, orders calls web) has no order; it is named and
 * its members start together, while the services outside it keep theirs.
 */
class ServiceOrderImpl implements ServiceOrder {
  of(calls: ReadonlyMap<string, readonly string[]>): ServiceOrderResult {
    const edges = new Map<string, string[]>();
    for (const [name, callees] of calls) {
      edges.set(name, [...new Set(callees.filter((c) => c !== name && calls.has(c)))]);
    }
    const groups = this._groups(edges);
    const groupOf = new Map<string, readonly string[]>();
    for (const group of groups) {
      for (const name of group) {
        groupOf.set(name, group);
      }
    }
    const cycles = groups.filter((g) => g.length > 1).map((g) => this._pathOf(g, edges));
    const after = new Map<string, readonly string[]>();
    for (const [name, callees] of edges) {
      const own = groupOf.get(name) ?? [];
      after.set(
        name,
        callees.filter((c) => !own.includes(c)),
      );
    }
    return { after, cycles };
  }

  /** The strongly connected groups of the calls (Tarjan), each in the order of the run. */
  private _groups(edges: ReadonlyMap<string, readonly string[]>): string[][] {
    const names = [...edges.keys()];
    const indexes = new Map<string, number>();
    const lows = new Map<string, number>();
    const stack: string[] = [];
    const groups: string[][] = [];
    let counter = 0;
    const visit = (name: string): void => {
      indexes.set(name, counter);
      lows.set(name, counter);
      counter++;
      stack.push(name);
      for (const callee of edges.get(name) ?? []) {
        if (!indexes.has(callee)) {
          visit(callee);
          lows.set(name, Math.min(lows.get(name) ?? 0, lows.get(callee) ?? 0));
        } else if (stack.includes(callee)) {
          lows.set(name, Math.min(lows.get(name) ?? 0, indexes.get(callee) ?? 0));
        }
      }
      if (lows.get(name) === indexes.get(name)) {
        const at = stack.lastIndexOf(name);
        const group = stack.splice(at);
        groups.push(names.filter((n) => group.includes(n)));
      }
    };
    for (const name of names) {
      if (!indexes.has(name)) {
        visit(name);
      }
    }
    return groups;
  }

  /** One cycle of a group as a closed path, from its first service. */
  private _pathOf(
    group: readonly string[],
    edges: ReadonlyMap<string, readonly string[]>,
  ): string[] {
    const path: string[] = [];
    let current = group[0];
    while (current !== undefined && !path.includes(current)) {
      path.push(current);
      current = (edges.get(current) ?? []).find((c) => group.includes(c));
    }
    return current === undefined ? path : [...path.slice(path.indexOf(current)), current];
  }
}

/** The start order of the services of `leyyo dev`. */
export const serviceOrder: ServiceOrder = new ServiceOrderImpl();
