import type {
  ExplainDecorator,
  ExplainDependency,
  ExplainField,
  ExplainIo,
  ExplainRule,
  ExplainStep,
  ExplainValue,
  Explanation,
} from './explain-types.ts';

/** The most characters of the options shown on one line. */
const MAX_OPTIONS = 100;

/** Writes an explanation of `leyyo explain` as text for the terminal. */
export interface ExplainRenderer {
  /** The explanation as lines of text, ending with a new line. */
  text(explanation: Explanation): string;
}

class ExplainRendererImpl implements ExplainRenderer {
  text(explanation: Explanation): string {
    const lines: string[] = [];
    switch (explanation.kind) {
      case 'handler':
        this._handler(explanation, lines);
        break;
      case 'class':
        this._class(explanation, lines);
        break;
      case 'field':
        lines.push(
          `${explanation.target}  field of ${explanation.fqn ?? explanation.owner}`,
          ...this._field(explanation.field, '  '),
        );
        break;
    }
    return `${lines.join('\n')}\n`;
  }

  private _handler(e: Explanation & { kind: 'handler' }, lines: string[]): void {
    lines.push(`${e.target}  handler of ${e.fqn ?? e.class}`);
    lines.push(`  transport   ${e.transport}`);
    if (e.parents.length > 0) {
      lines.push(`  extends     ${e.parents.join(' < ')}`);
    }
    if (e.host !== undefined) {
      lines.push(`  host        ${this._decorator(e.host)}`);
    }
    for (const endpoint of e.endpoints) {
      lines.push(`  endpoint    ${this._decorator(endpoint)}`);
    }
    lines.push('', 'pipeline, in run order');
    if (e.pipeline.length === 0) {
      lines.push('  (no middleware)');
    }
    e.pipeline.forEach((s, index) => {
      lines.push(`  ${String(index + 1)}. ${this._step(s)}`);
    });
    lines.push('', 'security');
    lines.push(
      `  public      ${e.security.isPublic ? `yes (@Public on the ${e.security.publicAt ?? 'class'})` : 'no'}`,
    );
    lines.push(
      `  checks      ${this._list(e.security.checks.map((s) => `${s.name} (${s.scope})`))}`,
    );
    lines.push(`  policies    ${this._list(e.security.policies.map((d) => this._decorator(d)))}`);
    if (e.security.dropped.length > 0) {
      lines.push(`  dropped     ${e.security.dropped.join(', ')}`);
    }
    this._io('input', e.input, lines);
    this._io('output', e.output, lines);
    lines.push('', 'limits and resilience');
    const limits = Object.entries(e.durationLimits).map(([k, v]) => `${k}=${String(v)}`);
    lines.push(`  durations   ${this._list(limits)}`);
    lines.push(`  methods     ${this._list(e.interceptors.map((d) => this._decorator(d)))}`);
    lines.push(
      '',
      `throws  ${this._list(e.throws.map((t) => (t.fqn === undefined ? t.name : `${t.name} (${t.fqn})`)))}`,
    );
    this._dependencies(e.dependencies, lines);
    if (e.decorators.length > 0) {
      lines.push('', 'other decorators');
      for (const d of e.decorators) {
        lines.push(`  ${this._decorator(d)}`);
      }
    }
    if (e.problems.length > 0) {
      lines.push('', 'problems');
      for (const p of e.problems) {
        lines.push(`  ${p}`);
      }
    }
  }

  private _class(e: Explanation & { kind: 'class' }, lines: string[]): void {
    lines.push(`${e.target}  class${e.at === undefined ? '' : `  ${e.at}`}`);
    lines.push(`  fqn         ${e.fqn ?? '-'}`);
    lines.push(
      `  stereotype  ${e.stereotype === undefined ? '-' : `${e.stereotype.kind}${e.stereotype.sub === undefined ? '' : ` (${e.stereotype.sub})`}`}`,
    );
    lines.push(`  scope       ${e.scope ?? '- (not provided by the container)'}`);
    if (e.parents.length > 0) {
      lines.push(`  extends     ${e.parents.join(' < ')}`);
    }
    lines.push(`  handlers    ${this._list(e.handlers)}`);
    lines.push(`  fields      ${this._list(e.fields)}`);
    if (e.decorators.length > 0) {
      lines.push('', 'decorators');
      for (const d of e.decorators) {
        lines.push(`  ${this._decorator(d)}`);
      }
    }
    this._dependencies(e.dependencies, lines);
  }

  private _io(part: 'input' | 'output', io: ExplainIo | undefined, lines: string[]): void {
    lines.push('');
    if (io === undefined) {
      lines.push(`${part}  none`);
      return;
    }
    const options = io.options === undefined ? '' : `  ${this._value(io.options)}`;
    lines.push(
      `${part}  ${io.type}  (from ${io.source === 'decorator' ? `@${part === 'input' ? 'Input' : 'Output'}` : 'types.json'})${options}`,
    );
    for (const type of io.types) {
      lines.push(`  ${type.fqn ?? type.name}`);
      if (type.fields.length === 0) {
        lines.push('    (no fields)');
      }
      for (const f of type.fields) {
        lines.push(...this._field(f, '    '));
      }
    }
  }

  private _field(f: ExplainField, indent: string): string[] {
    const marks = [
      ...(f.pii === undefined ? [] : [`pii ${this._value(f.pii)}`]),
      ...(f.isSecret ? ['secret'] : []),
      ...(f.isServerSet ? ['server-set'] : []),
    ];
    const lines = [
      `${indent}${f.name}: ${f.type ?? '?'}${marks.length > 0 ? `  [${marks.join(', ')}]` : ''}`,
    ];
    const deeper = `${indent}  `;
    if (f.rules.length > 0) {
      lines.push(`${deeper}rules   ${f.rules.map((r) => this._rule(r)).join(', ')}`);
    }
    if (f.pipes.length > 0) {
      lines.push(`${deeper}pipes   ${f.pipes.map((r) => this._rule(r)).join(', ')}`);
    }
    if (f.views.length > 0) {
      lines.push(`${deeper}views   ${f.views.map((d) => this._decorator(d)).join(', ')}`);
    }
    if (f.others.length > 0) {
      lines.push(`${deeper}other   ${f.others.map((d) => this._decorator(d)).join(', ')}`);
    }
    return lines;
  }

  private _dependencies(dependencies: readonly ExplainDependency[], lines: string[]): void {
    lines.push('', 'dependencies');
    if (dependencies.length === 0) {
      lines.push('  (none known)');
    }
    for (const d of dependencies) {
      lines.push(`  ${d.key}  ${d.scope ?? 'not provided'}  via ${d.via.join(', ')}`);
    }
  }

  private _step(s: ExplainStep): string {
    const options = s.options === undefined ? '' : ` ${this._value(s.options)}`;
    const at = s.at === undefined ? '' : `  ${s.at}`;
    return `${s.stage.padEnd(19)} @${s.name}${options}  (${s.scope}${s.isSecurity ? ', security' : ''})${at}`;
  }

  private _rule(r: ExplainRule): string {
    const options = r.options === undefined ? '' : ` ${this._value(r.options)}`;
    return `${r.name}${options}${r.source === 'record' ? ' (types.json)' : ''}${r.at === undefined ? '' : ` ${r.at}`}`;
  }

  private _decorator(d: ExplainDecorator): string {
    const options = d.options === undefined ? '' : ` ${this._value(d.options)}`;
    const origin = d.origin === 'assigned' ? ' (assigned)' : '';
    return `@${d.name}${options}${origin}${d.at === undefined ? '' : `  ${d.at}`}`;
  }

  private _value(value: ExplainValue): string {
    const text = JSON.stringify(value);
    return text.length > MAX_OPTIONS ? `${text.slice(0, MAX_OPTIONS - 1)}…` : text;
  }

  private _list(items: readonly string[]): string {
    return items.length === 0 ? '-' : items.join(', ');
  }
}

/** Writes an explanation of `leyyo explain` as text. */
export const explainRenderer: ExplainRenderer = new ExplainRendererImpl();
