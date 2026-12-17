/**
 * PPTX layout reader (renderer-safe, zero DOM dependencies).
 *
 * The old preview only extracted `<a:t>` runs into a flat list. This module
 * reads the actual slide geometry instead: shape positions (`a:xfrm`), solid
 * fills, borders, text runs with font sizes/colors, images (including the SVG
 * blip extension) and group transforms. The React view scales the resulting
 * EMU-based canvas to the panel width, so slides keep their real layout.
 *
 * Only a pragmatic OOXML subset is covered (shapes, pictures, groups, text).
 * Charts/tables/gradient fills fall back to a warning + text outline.
 */

/* ------------------------------------------------------------------ XML -- */

export interface XmlNode {
  /** Local name without namespace prefix. */
  name: string;
  qname: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Direct character data (descendant text is not concatenated here). */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (_all, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _all;
    }
    return ENTITIES[entity.toLowerCase()] ?? _all;
  });
}

function localName(qname: string): string {
  const i = qname.indexOf(':');
  return i >= 0 ? qname.slice(i + 1) : qname;
}

/** Small streaming tokenizer: enough for OOXML (attributes never contain raw `>`). */
export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: '#root', qname: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]*>|[^<]+/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(source))) {
    const token = match[0];
    if (token.startsWith('<!--') || token.startsWith('<?')) continue;
    if (token.startsWith('<![CDATA[')) {
      stack[stack.length - 1].text += token.slice(9, -3);
      continue;
    }
    if (token.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (token.startsWith('<')) {
      const selfClosing = /\/>$/.test(token);
      const inner = token.replace(/^<\s*/, '').replace(/\s*\/?>$/, '').trim();
      const nameMatch = /^([^\s/>]+)/.exec(inner);
      if (!nameMatch) continue;
      const qname = nameMatch[1];
      const attrs: Record<string, string> = {};
      const attrRe = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrRe.exec(inner))) {
        attrs[attrMatch[1]] = decodeEntities(attrMatch[2] ?? attrMatch[3] ?? '');
      }
      const node: XmlNode = { name: localName(qname), qname, attrs, children: [], text: '' };
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    stack[stack.length - 1].text += decodeEntities(token);
  }
  return root;
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

export function children(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

/** Attribute lookup that ignores namespace prefixes (e.g. `r:embed`). */
export function attribute(node: XmlNode | undefined, name: string): string {
  if (!node) return '';
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name];
  const found = Object.keys(node.attrs).find((key) => localName(key) === name);
  return found ? node.attrs[found] : '';
}

export function descendant(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const c of node.children) {
    if (c.name === name) return c;
    const nested = descendant(c, name);
    if (nested) return nested;
  }
  return undefined;
}

export function descendants(node: XmlNode | undefined, name: string): XmlNode[] {
  const out: XmlNode[] = [];
  const walk = (n: XmlNode | undefined) => {
    if (!n) return;
    for (const c of n.children) {
      if (c.name === name) out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

function number(value: string, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/* ------------------------------------------------------------- geometry -- */

/** 1 inch = 914400 EMU = 96 CSS px. */
export const EMU_PER_PX = 9525;

export interface PptxBox {
  x: number; y: number; w: number; h: number;
  /** Degrees (clockwise). */
  rotation: number;
}

interface Transform { ox: number; oy: number; sx: number; sy: number }
const IDENTITY: Transform = { ox: 0, oy: 0, sx: 1, sy: 1 };

function readXfrm(node: XmlNode | undefined): {
  off: { x: number; y: number };
  ext: { cx: number; cy: number };
  chOff: { x: number; y: number };
  chExt: { cx: number; cy: number };
  rotation: number;
} {
  const xfrm = node ?? undefined;
  const off = child(xfrm, 'off');
  const ext = child(xfrm, 'ext');
  const chOff = child(xfrm, 'chOff') ?? off;
  const chExt = child(xfrm, 'chExt') ?? ext;
  return {
    off: { x: number(attribute(off, 'x')), y: number(attribute(off, 'y')) },
    ext: { cx: number(attribute(ext, 'cx')), cy: number(attribute(ext, 'cy')) },
    chOff: { x: number(attribute(chOff, 'x')), y: number(attribute(chOff, 'y')) },
    chExt: { cx: number(attribute(chExt, 'cx')), cy: number(attribute(chExt, 'cy')) },
    rotation: number(attribute(xfrm, 'rot')) / 60000,
  };
}

function applyTransform(t: Transform, x: number, y: number, w: number, h: number, rotation = 0): PptxBox {
  return {
    x: (t.ox + t.sx * x) / EMU_PER_PX,
    y: (t.oy + t.sy * y) / EMU_PER_PX,
    w: (t.sx * w) / EMU_PER_PX,
    h: (t.sy * h) / EMU_PER_PX,
    rotation,
  };
}

function groupTransform(parent: Transform, xfrmNode: XmlNode | undefined): Transform {
  const { off, ext, chOff, chExt } = readXfrm(xfrmNode);
  if (!ext.cx || !ext.cy || !chExt.cx || !chExt.cy) return parent;
  const sx = ext.cx / chExt.cx;
  const sy = ext.cy / chExt.cy;
  return {
    ox: parent.ox + parent.sx * (off.x - chOff.x * sx),
    oy: parent.oy + parent.sy * (off.y - chOff.y * sy),
    sx: parent.sx * sx,
    sy: parent.sy * sy,
  };
}

/* ----------------------------------------------------------------- color -- */

type ThemeColors = Record<string, string>;
type ColorMap = Record<string, string>;

const DEFAULT_THEME: ThemeColors = {
  dk1: '#000000', lt1: '#FFFFFF', dk2: '#44546A', lt2: '#E7E6E6',
  accent1: '#4472C4', accent2: '#ED7D31', accent3: '#A5A5A5',
  accent4: '#FFC000', accent5: '#5B9BD5', accent6: '#70AD47',
  hlink: '#0563C1', folHlink: '#954F72',
};

function hexWithAlpha(hex: string, alpha: number): string {
  if (alpha >= 1) return hex;
  const raw = hex.replace('#', '');
  if (raw.length !== 6) return hex;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

function colorFrom(node: XmlNode | undefined, theme: ThemeColors, clrMap: ColorMap): string | undefined {
  if (!node) return undefined;
  if (descendant(node, 'noFill')) return undefined;
  const srgb = descendant(node, 'srgbClr');
  if (srgb) {
    const val = attribute(srgb, 'val');
    if (!/^[0-9a-fA-F]{6}$/.test(val)) return undefined;
    const alphaNode = child(srgb, 'alpha');
    const alpha = alphaNode ? number(attribute(alphaNode, 'val'), 100000) / 100000 : 1;
    return hexWithAlpha(`#${val.toUpperCase()}`, alpha);
  }
  const scheme = descendant(node, 'schemeClr');
  if (scheme) {
    const val = attribute(scheme, 'val');
    const mapped = clrMap[val] ?? val;
    const base = theme[mapped] ?? DEFAULT_THEME[mapped] ?? DEFAULT_THEME.dk1;
    const alphaNode = child(scheme, 'alpha');
    const alpha = alphaNode ? number(attribute(alphaNode, 'val'), 100000) / 100000 : 1;
    return hexWithAlpha(base, alpha);
  }
  const sys = descendant(node, 'sysClr');
  if (sys) {
    const last = attribute(sys, 'lastClr');
    return /^[0-9a-fA-F]{6}$/.test(last) ? `#${last.toUpperCase()}` : undefined;
  }
  return undefined;
}

/* ------------------------------------------------------------------ text -- */

export interface PptxRun {
  text: string;
  sizePx: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
  fontFamily?: string;
  letterSpacingPx?: number;
}

export interface PptxParagraph {
  runs: PptxRun[];
  align: 'left' | 'center' | 'right' | 'justify';
  level: number;
  bullet?: string;
  marginLeftPx: number;
  indentPx: number;
  lineHeight?: number;
  spaceBeforePx?: number;
  spaceAfterPx?: number;
}

export interface PptxTextBody {
  paragraphs: PptxParagraph[];
  insets: { left: number; right: number; top: number; bottom: number };
  anchor: 'top' | 'middle' | 'bottom';
  wrap: boolean;
  fontScale: number;
}

function readRun(runNode: XmlNode, theme: ThemeColors, clrMap: ColorMap, defaultSizePx: number): PptxRun {
  const rPr = child(runNode, 'rPr');
  const textNode = child(runNode, 't');
  const size = number(attribute(rPr, 'sz'), 0);
  const spc = number(attribute(rPr, 'spc'), 0);
  const latin = child(rPr, 'latin');
  const ea = child(rPr, 'ea');
  const family = attribute(latin, 'typeface') || attribute(ea, 'typeface') || undefined;
  return {
    text: textNode?.text ?? '',
    sizePx: size ? size / 75 : defaultSizePx,
    bold: /^(1|true)$/i.test(attribute(rPr, 'b')),
    italic: /^(1|true)$/i.test(attribute(rPr, 'i')),
    underline: !!attribute(rPr, 'u') && attribute(rPr, 'u') !== 'none',
    color: colorFrom(child(rPr, 'solidFill'), theme, clrMap) ?? theme.dk1 ?? DEFAULT_THEME.dk1,
    fontFamily: family,
    letterSpacingPx: spc ? spc / 75 : undefined,
  };
}

function readParagraph(pNode: XmlNode, theme: ThemeColors, clrMap: ColorMap, defaultSizePx: number): PptxParagraph {
  const pPr = child(pNode, 'pPr');
  const lnSpc = child(pPr, 'lnSpc');
  const spcPct = child(lnSpc, 'spcPct');
  const spcPts = child(lnSpc, 'spcPts');
  const spcBef = child(child(pPr, 'spcBef'), 'spcPts');
  const spcAft = child(child(pPr, 'spcAft'), 'spcPts');
  const buChar = child(pPr, 'buChar');
  const alignment = attribute(pPr, 'algn') || 'l';
  const align: PptxParagraph['align'] =
    alignment === 'ctr' ? 'center' : alignment === 'r' ? 'right' : alignment === 'just' ? 'justify' : 'left';
  const runs: PptxRun[] = [];
  for (const node of pNode.children) {
    if (node.name === 'r' || node.name === 'fld') {
      const run = readRun(node, theme, clrMap, defaultSizePx);
      if (node.name === 'fld') {
        const textNode = descendant(node, 't');
        run.text = textNode?.text ?? '';
      }
      if (run.text) runs.push(run);
    } else if (node.name === 'br') {
      runs.push({ ...readRun({ name: 'r', qname: 'a:r', attrs: {}, children: [], text: '' }, theme, clrMap, defaultSizePx), text: '\n' });
    }
  }
  return {
    runs,
    align,
    level: Math.max(0, Math.min(4, number(attribute(pPr, 'lvl'), 0))),
    bullet: buChar ? attribute(buChar, 'char') || '\u2022' : undefined,
    marginLeftPx: number(attribute(pPr, 'marL'), 0) / EMU_PER_PX,
    indentPx: number(attribute(pPr, 'indent'), 0) / EMU_PER_PX,
    lineHeight: spcPct ? number(attribute(spcPct, 'val'), 100000) / 100000 : undefined,
    spaceBeforePx: spcBef ? number(attribute(spcBef, 'val'), 0) / 75 : undefined,
    spaceAfterPx: spcAft ? number(attribute(spcAft, 'val'), 0) / 75 : undefined,
  };
}

function readTextBody(txBody: XmlNode | undefined, theme: ThemeColors, clrMap: ColorMap): PptxTextBody | undefined {
  if (!txBody) return undefined;
  const bodyPr = child(txBody, 'bodyPr');
  const normAutofit = descendant(bodyPr, 'normAutofit');
  const fontScale = normAutofit ? number(attribute(normAutofit, 'fontScale'), 100000) / 100000 : 1;
  const paragraphs = children(txBody, 'p').map((p) => readParagraph(p, theme, clrMap, 24));
  const anchor = attribute(bodyPr, 'anchor');
  return {
    paragraphs,
    insets: {
      left: number(attribute(bodyPr, 'lIns'), 91440) / EMU_PER_PX,
      right: number(attribute(bodyPr, 'rIns'), 91440) / EMU_PER_PX,
      top: number(attribute(bodyPr, 'tIns'), 45720) / EMU_PER_PX,
      bottom: number(attribute(bodyPr, 'bIns'), 45720) / EMU_PER_PX,
    },
    anchor: anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top',
    wrap: attribute(bodyPr, 'wrap') !== 'none',
    fontScale: fontScale > 0 ? fontScale : 1,
  };
}

/* ---------------------------------------------------------------- shapes -- */

export interface PptxStroke { color: string; widthPx: number; dashed: boolean }

export type PptxShape =
  | {
      kind: 'rect';
      box: PptxBox;
      fill?: string;
      stroke?: PptxStroke;
      radiusPx: number;
      geometry: string;
      text?: PptxTextBody;
    }
  | { kind: 'image'; box: PptxBox; src: string };

export interface PptxSlide {
  index: number;
  width: number;
  height: number;
  background: string;
  shapes: PptxShape[];
  /** Plain-text outline (kept for the outline view and diagnostics). */
  outline: string;
}

export interface PptxDocument {
  slides: PptxSlide[];
  warnings: string[];
}

export interface PptxArchive {
  /** All entry names inside the package. */
  entries(): string[];
  text(path: string): Promise<string>;
  /** Base64-encoded bytes for an image entry. */
  base64(path: string): Promise<string>;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp', emf: 'image/emf', wmf: 'image/wmf',
};

function normalizePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const dir = base.slice(0, base.lastIndexOf('/'));
  const combined = `${dir}/${target}`;
  const parts: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function parseRels(xml: string, basePath: string): Record<string, string> {
  const root = parseXml(xml);
  const map: Record<string, string> = {};
  for (const rel of descendants(root, 'Relationship')) {
    const id = attribute(rel, 'Id');
    const target = attribute(rel, 'Target');
    if (id && target) map[id] = normalizePath(basePath, target);
  }
  return map;
}

function parseTheme(xml: string): ThemeColors {
  const scheme = descendant(parseXml(xml), 'clrScheme');
  const colors: ThemeColors = { ...DEFAULT_THEME };
  if (!scheme) return colors;
  for (const entry of scheme.children) {
    const srgb = child(entry, 'srgbClr');
    const sys = child(entry, 'sysClr');
    const val = attribute(srgb, 'val') || attribute(sys, 'lastClr');
    if (/^[0-9a-fA-F]{6}$/.test(val)) colors[entry.name] = `#${val.toUpperCase()}`;
  }
  return colors;
}

function parseColorMap(xml: string | undefined): ColorMap {
  if (!xml) return {};
  const node = descendant(parseXml(xml), 'clrMap');
  return node ? { ...node.attrs } : {};
}

function radiusFor(spPr: XmlNode | undefined, geometry: string, box: PptxBox): number {
  if (geometry === 'ellipse') return Math.min(box.w, box.h) / 2;
  if (geometry !== 'roundRect') return 0;
  const adjust = descendants(spPr, 'gd').find((gd) => attribute(gd, 'name') === 'adj');
  const formula = attribute(adjust, 'fmla');
  const val = /val\s+(\d+)/.exec(formula)?.[1];
  const ratio = val ? number(val, 16667) / 100000 : 0.16667;
  return Math.min(box.w, box.h) * Math.min(0.5, ratio);
}

function readShape(
  sp: XmlNode,
  transform: Transform,
  theme: ThemeColors,
  clrMap: ColorMap,
  media: Record<string, string>,
): PptxShape | undefined {
  const spPr = child(sp, 'spPr');
  const xfrm = child(spPr, 'xfrm');
  const { off, ext, rotation } = readXfrm(xfrm);
  if (!ext.cx || !ext.cy) return undefined;
  const box = applyTransform(transform, off.x, off.y, ext.cx, ext.cy, rotation);
  const geometry = attribute(descendant(spPr, 'prstGeom'), 'prst') || 'rect';
  const fill = colorFrom(child(spPr, 'solidFill'), theme, clrMap);
  const ln = child(spPr, 'ln');
  const strokeColor = colorFrom(ln, theme, clrMap);
  const stroke: PptxStroke | undefined = strokeColor
    ? {
        color: strokeColor,
        widthPx: Math.max(0.5, number(attribute(ln, 'w'), 12700) / EMU_PER_PX),
        dashed: attribute(descendant(ln, 'prstDash'), 'val') !== 'solid' && !!descendant(ln, 'prstDash'),
      }
    : undefined;
  return {
    kind: 'rect',
    box,
    fill,
    stroke,
    radiusPx: radiusFor(spPr, geometry, box),
    geometry,
    text: readTextBody(child(sp, 'txBody'), theme, clrMap),
  };
}

function readPicture(
  pic: XmlNode,
  transform: Transform,
  media: Record<string, string>,
): PptxShape | undefined {
  const spPr = child(pic, 'spPr');
  const { off, ext, rotation } = readXfrm(child(spPr, 'xfrm'));
  if (!ext.cx || !ext.cy) return undefined;
  // Office writes SVG images as an extension blip; prefer it over the PNG fallback.
  const blip = descendant(pic, 'svgBlip') ?? descendant(pic, 'blip');
  const embed = attribute(blip, 'embed');
  const src = embed ? media[embed] : undefined;
  if (!src) return undefined;
  return { kind: 'image', box: applyTransform(transform, off.x, off.y, ext.cx, ext.cy, rotation), src };
}

function readShapes(
  spTree: XmlNode | undefined,
  transform: Transform,
  theme: ThemeColors,
  clrMap: ColorMap,
  media: Record<string, string>,
): PptxShape[] {
  const out: PptxShape[] = [];
  if (!spTree) return out;
  for (const node of spTree.children) {
    if (node.name === 'sp') {
      const shape = readShape(node, transform, theme, clrMap, media);
      if (shape) out.push(shape);
    } else if (node.name === 'pic') {
      const shape = readPicture(node, transform, media);
      if (shape) out.push(shape);
    } else if (node.name === 'grpSp') {
      const grpXfrm = child(child(node, 'grpSpPr'), 'xfrm');
      out.push(...readShapes(node, groupTransform(transform, grpXfrm), theme, clrMap, media));
    }
  }
  return out;
}

function outlineOf(slideXml: XmlNode): string {
  return descendants(slideXml, 't').map((n) => n.text).filter(Boolean).join('\n');
}

/* --------------------------------------------------------------- document -- */

export async function readPptxDocument(archive: PptxArchive): Promise<PptxDocument> {
  const entries = archive.entries();
  const has = (p: string) => entries.includes(p);
  const warnings: string[] = [];

  const presentationXml = has('ppt/presentation.xml') ? await archive.text('ppt/presentation.xml') : '';
  const presentation = parseXml(presentationXml);
  const sldSz = descendant(presentation, 'sldSz');
  const slideWidth = number(attribute(sldSz, 'cx'), 12192000) / EMU_PER_PX;
  const slideHeight = number(attribute(sldSz, 'cy'), 6858000) / EMU_PER_PX;

  const themeXml = entries.find((p) => /^ppt\/theme\/theme\d+\.xml$/.test(p));
  const theme = parseTheme(themeXml ? await archive.text(themeXml) : '');
  const masterXml = entries.find((p) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(p));
  const clrMap = parseColorMap(masterXml ? await archive.text(masterXml) : undefined);

  const presRelsPath = 'ppt/_rels/presentation.xml.rels';
  const presRels = parseRels(has(presRelsPath) ? await archive.text(presRelsPath) : '', 'ppt/presentation.xml');
  const sldIds = descendants(descendant(presentation, 'sldIdLst'), 'sldId');
  const orderedPaths = sldIds
    // `p:sldId` has both a plain `id` (slide number) and `r:id` (relationship).
    .map((n) => presRels[n.attrs['r:id'] ?? attribute(n, 'id')])
    .filter((p): p is string => !!p && has(p));
  const slidePaths = orderedPaths.length
    ? orderedPaths
    : entries.filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => {
        const na = number(/slide(\d+)\.xml$/.exec(a)?.[1] ?? '0');
        const nb = number(/slide(\d+)\.xml$/.exec(b)?.[1] ?? '0');
        return na - nb;
      });

  const slides: PptxSlide[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i];
    const xml = await archive.text(slidePath);
    const root = parseXml(xml);
    const relsPath = `${slidePath.slice(0, slidePath.lastIndexOf('/'))}/_rels/${slidePath.split('/').pop()}.rels`;
    const rels = parseRels(has(relsPath) ? await archive.text(relsPath) : '', slidePath);
    const media: Record<string, string> = {};
    for (const [id, target] of Object.entries(rels)) {
      if (!has(target)) continue;
      const ext = (target.split('.').pop() || '').toLowerCase();
      const mime = MIME_BY_EXT[ext];
      if (!mime) continue;
      try {
        media[id] = `data:${mime};base64,${await archive.base64(target)}`;
      } catch { /* skip unreadable image */ }
    }
    if (descendants(root, 'graphicFrame').length) warnings.push('图表/表格对象暂以文字大纲展示');
    if (descendants(root, 'gradFill').length) warnings.push('渐变填充暂以纯色近似');

    const bg = descendant(descendant(root, 'bg'), 'solidFill');
    const background = colorFrom(bg, theme, clrMap) ?? theme.lt1 ?? '#FFFFFF';
    const spTree = descendant(root, 'spTree');
    slides.push({
      index: i + 1,
      width: slideWidth,
      height: slideHeight,
      background,
      shapes: readShapes(spTree, IDENTITY, theme, clrMap, media),
      outline: outlineOf(root),
    });
  }
  return { slides, warnings: [...new Set(warnings)] };
}
