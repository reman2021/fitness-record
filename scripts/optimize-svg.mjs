export function optimizeEmbeddedSvg(source) {
	return source
		.replace(/^<\?xml[^>]*>\s*/u, '')
		.replace(/<sodipodi:namedview\b[^>]*\/>\s*/gu, '')
		.replace(/<sodipodi:namedview\b[\s\S]*?<\/sodipodi:namedview>\s*/gu, '')
		.replace(/\s+sodipodi:[\w-]+="[^"]*"/gu, '')
		.replace(/\s+inkscape:(?!label\b)[\w-]+="[^"]*"/gu, '')
		.replace(/>\s+</gu, '><')
		.replace(/\s{2,}/gu, ' ')
		.trim();
}
