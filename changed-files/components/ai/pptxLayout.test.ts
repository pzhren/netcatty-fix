/**
 * Unit tests for components/ai/pptxLayout.ts (node:test, no DOM).
 * Run: node --import tsx --test components/ai/pptxLayout.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, readPptxDocument, type PptxArchive, type PptxShape } from './pptxLayout';

const NS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main"';

function archive(files: Record<string, string>, images: Record<string, string> = {}): PptxArchive {
  const all = { ...files, ...images };
  return {
    entries: () => Object.keys(all),
    text: async (p) => all[p] ?? '',
    base64: async (p) => Buffer.from(all[p] ?? '', 'utf8').toString('base64'),
  };
}

const PRESENTATION = `<?xml version="1.0"?><p:presentation ${NS}><p:sldMasterIdLst/><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen4x3"/></p:presentation>`;
const PRES_RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`;
const THEME = `<?xml version="1.0"?><a:theme ${NS}><a:themeElements><a:clrScheme name="test"><a:dk1><a:srgbClr val="101820"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="002FA7"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
const MASTER = `<?xml version="1.0"?><p:sldMaster ${NS}><p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/></p:sldMaster>`;

const SLIDE1 = `<?xml version="1.0"?><p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></p:bgPr></p:bg><p:spTree>
  <p:sp><p:spPr><a:xfrm><a:off x="457200" y="365760"/><a:ext cx="914400" cy="457200"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 10714"/></a:avLst></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="D7DFEB"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0"/><a:p><a:pPr algn="ctr"><a:lnSpc><a:spcPct val="120000"/></a:lnSpc></a:pPr><a:r><a:rPr sz="2100" b="1"><a:solidFill><a:srgbClr val="101820"/></a:solidFill><a:latin typeface="Microsoft YaHei"/></a:rPr><a:t>Hello &amp; 中文</a:t></a:r><a:br/><a:r><a:rPr sz="1400"/><a:t>World</a:t></a:r></a:p></p:txBody></p:sp>
  <p:pic><p:blipFill><a:blip><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip r:embed="rId9"/></a:ext></a:extLst></a:blip></p:blipFill><p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="190500" cy="190500"/></a:xfrm></p:spPr></p:pic>
</p:spTree></p:cSld></p:sld>`;

const SLIDE2 = `<?xml version="1.0"?><p:sld ${NS}><p:cSld><p:spTree>
  <p:grpSp><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/><a:chOff x="0" y="0"/><a:chExt cx="952500" cy="476250"/></a:xfrm></p:grpSpPr>
    <p:sp><p:spPr><a:xfrm><a:off x="95250" y="47625"/><a:ext cx="190500" cy="95250"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="F5F7FB"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:p/></p:txBody></p:sp>
  </p:grpSp>
</p:spTree></p:cSld></p:sld>`;

const SLIDE1_RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/icon.svg"/></Relationships>`;

function baseArchive(): PptxArchive {
  return archive({
    'ppt/presentation.xml': PRESENTATION,
    'ppt/_rels/presentation.xml.rels': PRES_RELS,
    'ppt/theme/theme1.xml': THEME,
    'ppt/slideMasters/slideMaster1.xml': MASTER,
    'ppt/slides/slide1.xml': SLIDE1,
    'ppt/slides/slide2.xml': SLIDE2,
    'ppt/slides/_rels/slide1.xml.rels': SLIDE1_RELS,
  }, { 'ppt/slides/media/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' });
}

test('parseXml handles self-closing tags, namespaces and entities', () => {
  const root = parseXml('<a:r><a:t>A &amp; B</a:t><a:br/></a:r>');
  const t = root.children[0].children[0];
  assert.equal(t.name, 't');
  assert.equal(t.text, 'A & B');
  assert.equal(root.children[0].children[1].name, 'br');
});

test('readPptxDocument uses presentation slide order and slide size', async () => {
  const doc = await readPptxDocument(baseArchive());
  assert.equal(doc.slides.length, 2);
  assert.equal(doc.slides[0].outline, '');
  assert.equal(doc.slides[1].outline, 'Hello & 中文\nWorld');
  assert.equal(doc.slides[0].width, 1280);
  assert.equal(doc.slides[0].height, 720);
});

test('resolves theme/scheme colors, borders, radius and text runs', async () => {
  const doc = await readPptxDocument(baseArchive());
  const slide = doc.slides[1];
  assert.equal(slide.background, '#FFFFFF');
  const rect = slide.shapes.find((s): s is Extract<PptxShape, { kind: 'rect' }> => s.kind === 'rect');
  assert.ok(rect);
  assert.equal(rect.fill, '#002FA7');
  assert.equal(rect.box.x, 48);
  assert.equal(rect.box.y, 38.4);
  assert.ok(Math.abs(rect.box.w - 96) < 0.001);
  assert.ok(Math.abs((rect.stroke?.widthPx ?? 0) - 12700 / 9525) < 0.001);
  assert.equal(rect.stroke?.color, '#D7DFEB');
  assert.ok(rect.radiusPx > 0 && rect.radiusPx < 6);
  const paragraph = rect.text?.paragraphs[0];
  assert.ok(paragraph);
  assert.equal(paragraph.align, 'center');
  assert.ok(Math.abs((paragraph.lineHeight ?? 0) - 1.2) < 0.001);
  assert.equal(paragraph.runs[0].text, 'Hello & 中文');
  assert.equal(paragraph.runs[0].sizePx, 28);
  assert.equal(paragraph.runs[0].bold, true);
  assert.equal(paragraph.runs[0].color, '#101820');
  assert.equal(paragraph.runs[0].fontFamily, 'Microsoft YaHei');
  assert.equal(paragraph.runs[1].text, '\n');
  assert.equal(paragraph.runs[2].sizePx, 1400 / 75);
  assert.equal(rect.text?.wrap, false);
});

test('maps SVG blip relationships to data URLs', async () => {
  const doc = await readPptxDocument(baseArchive());
  const image = doc.slides[1].shapes.find((s): s is Extract<PptxShape, { kind: 'image' }> => s.kind === 'image');
  assert.ok(image);
  assert.ok(image.src.startsWith('data:image/svg+xml;base64,'));
  assert.equal(image.box.x, 100);
  assert.equal(image.box.w, 20);
});

test('group transforms scale child coordinates', async () => {
  const doc = await readPptxDocument(baseArchive());
  const rect = doc.slides[0].shapes[0];
  assert.equal(rect.box.x, 20);   // 95250 EMU -> 10px * 2
  assert.equal(rect.box.y, 10);   // 47625 EMU -> 5px * 2
  assert.equal(rect.box.w, 40);
  assert.equal(rect.box.h, 20);
  if (rect.kind === 'rect') {
    assert.equal(rect.fill, '#F5F7FB');
    assert.equal(rect.stroke, undefined); // <a:ln><a:noFill/></a:ln>
  } else assert.fail('expected rect shape');
});

test('missing theme falls back to defaults without throwing', async () => {
  const files: Record<string, string> = {
    'ppt/presentation.xml': PRESENTATION,
    'ppt/slides/slide1.xml': SLIDE1,
    'ppt/slides/slide2.xml': SLIDE2,
  };
  const doc = await readPptxDocument(archive(files));
  assert.equal(doc.slides.length, 2);
  assert.equal(doc.slides[1].background, '#FFFFFF');
});
