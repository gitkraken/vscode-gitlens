import type { SVGTemplateResult, TemplateResult } from 'lit';
import { html, nothing, svg } from 'lit';
import type { ElementPart, PartInfo } from 'lit/directive.js';
import { Directive, directive, PartType } from 'lit/directive.js';
import type { GraphHostIcon, GraphSvgAttrs, GraphSvgIcon, GraphSvgNode } from './contracts/state.js';

const svgAttrNames = [
	'd',
	'cx',
	'cy',
	'r',
	'rx',
	'ry',
	'x',
	'y',
	'x1',
	'y1',
	'x2',
	'y2',
	'width',
	'height',
	'points',
	'fill',
	'stroke',
	'stroke-width',
	'stroke-linecap',
	'stroke-linejoin',
	'fill-rule',
	'clip-rule',
	'opacity',
	'transform',
] as const satisfies readonly (keyof GraphSvgAttrs)[];

class SvgAttrsDirective extends Directive {
	private applied?: GraphSvgAttrs;

	constructor(partInfo: PartInfo) {
		super(partInfo);
		if (partInfo.type !== PartType.ELEMENT) {
			throw new Error('svgAttrs must be used in an element position');
		}
	}

	render(_attrs: GraphSvgAttrs | undefined): typeof nothing {
		return nothing;
	}

	override update(part: ElementPart, [attrs]: [GraphSvgAttrs | undefined]): typeof nothing {
		if (attrs === this.applied) return nothing;

		this.applied = attrs;
		const el = part.element;
		for (const name of svgAttrNames) {
			const value = attrs?.[name];
			if (value == null) {
				el.removeAttribute(name);
			} else {
				el.setAttribute(name, String(value));
			}
		}
		return nothing;
	}
}

const svgAttrs = directive(SvgAttrsDirective);

const svgNodeTemplates: Record<GraphSvgNode['tag'], (attrs: GraphSvgAttrs | undefined) => SVGTemplateResult> = {
	path: a => svg`<path ${svgAttrs(a)}></path>`,
	circle: a => svg`<circle ${svgAttrs(a)}></circle>`,
	ellipse: a => svg`<ellipse ${svgAttrs(a)}></ellipse>`,
	rect: a => svg`<rect ${svgAttrs(a)}></rect>`,
	line: a => svg`<line ${svgAttrs(a)}></line>`,
	polyline: a => svg`<polyline ${svgAttrs(a)}></polyline>`,
	polygon: a => svg`<polygon ${svgAttrs(a)}></polygon>`,
};

const renderedSvgIcons = new WeakMap<GraphSvgIcon, Map<string, TemplateResult>>();

export function renderHostIcon(icon: GraphHostIcon, className: string): TemplateResult {
	if (typeof icon === 'string') {
		return html`<code-icon class=${className} icon=${icon} aria-hidden="true"></code-icon>`;
	}

	let byClass = renderedSvgIcons.get(icon);
	let rendered = byClass?.get(className);
	if (rendered != null) return rendered;

	rendered = html`<svg
		class=${className}
		viewBox=${icon.viewBox}
		aria-hidden="true"
		focusable="false"
		${svgAttrs(icon.attrs)}
	>
		${(icon.nodes ?? []).map(renderSvgNode)}
	</svg>`;
	if (byClass == null) {
		byClass = new Map();
		renderedSvgIcons.set(icon, byClass);
	}
	byClass.set(className, rendered);
	return rendered;
}

function renderSvgNode(node: GraphSvgNode): SVGTemplateResult | typeof nothing {
	return Object.hasOwn(svgNodeTemplates, node.tag) ? svgNodeTemplates[node.tag](node.attrs) : nothing;
}
