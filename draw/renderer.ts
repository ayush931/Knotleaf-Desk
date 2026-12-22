import { layoutCodeText } from './codeText';
import { rangeStyleAt } from "./textRanges";
import { lineBoxMetrics } from "./codeLayout";
import { canvasElementAppearance, getCanvasUiPalette } from "./canvasAppearance";
import { isLightBackground } from "@/lib/background.mjs";
import { cardBackground } from "./cardAppearance";
import { attachmentSize } from "@/lib/attachments.mjs";
import { drawBackgroundFill } from "./backgroundFill";
import { routeConnector } from "./connectorRouting";
import {
  CanvasElement,
  ArrowElement,
  Theme,
  GridType,
  Point,
  ArrowRouting,
  ArrowHead,
  AnchorPosition,
  FontFamily,
  TextElement,
  TextFormatting,
} from "./types";
import { getIconById } from "./iconsData";
import { getImageResource } from "./imageResource";
import { getIconImage, readIconInk, type IconInkBounds } from "./iconSvg";
import { FONT_OPTIONS } from "./fonts";
import { inkWidths, smoothInkWidths } from "./ink";

export const ACCENT = "#3B82F6";
export { setCanvasUiPalette } from "./canvasAppearance";
const canvasUi = () => getCanvasUiPalette();
/** Outline and stroke colour for canvas chrome: the theme accent, so it follows the theme in both modes. */
export const uiAccent = (light = false) => canvasUi()?.accent ?? (light ? "#000000" : "#FFFFFF");
/** Fill for handle interiors: the theme panel, so knobs read as filled controls. */
export const uiFill = (light = false) => canvasUi()?.panel ?? (light ? "#FFFFFF" : "#000000");
/** Ink drawn on top of an accent-filled control. */
export const uiOnAccent = (light = false) => canvasUi()?.accentInk ?? (light ? "#FFFFFF" : "#000000");
export const LINE_HEIGHT = 1.35;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DrawOptions {
  theme: Theme;
  lightCanvas?: boolean;
  codeScroll?: Point;
  scene?: CanvasElement[];
  selected?: boolean;
  flowOffset?: number;
  zoom?: number;
  onResourceLoad?: () => void;
}

// --- Fonts -----------------------------------------------------------------

const FONT_FALLBACK = Object.fromEntries(FONT_OPTIONS.map(font => [font.id, font.fallback])) as Record<FontFamily, string>;

let resolvedFonts: Record<FontFamily, string> | null = null;

/** Canvas cannot read CSS variables, so resolve the next/font family names once. */
export function fontStack(family: FontFamily): string {
  if (!resolvedFonts) {
    resolvedFonts = { ...FONT_FALLBACK };
    if (typeof document !== "undefined" && document.documentElement && typeof getComputedStyle === "function") {
      const styles = getComputedStyle(document.documentElement);
      FONT_OPTIONS.forEach(font => {
        const value = styles.getPropertyValue(font.variable).trim();
        if (value) resolvedFonts![font.id] = `${value}, ${font.fallback}`;
      });
    }
  }
  return resolvedFonts[family] || resolvedFonts.sans;
}

let labelFontRevision = 0;
const fontLoads = new WeakMap<FontFaceSet, Map<FontFamily, Promise<void>>>();
export async function loadCanvasFonts(families: readonly FontFamily[] = FONT_OPTIONS.map(font=>font.id)): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  const fonts = document.fonts;
  let cached = fontLoads.get(fonts);
  if (!cached) { cached = new Map(); fontLoads.set(fonts, cached); }
  await Promise.all([...new Set(families)].map(id=> {
    const font=FONT_OPTIONS.find(font=>font.id===id);
    if (!font) return;
    let loading=cached.get(id);
    if (!loading) {
      const primary=fontStack(id).split(",")[0].trim();
      loading=Promise.all(["400", "500", "700", "italic 400", "italic 500", "italic 700"].map(style=>fonts.load(`${style} 16px ${primary}`)))
        .then(()=>{textBoundsContexts.get(document)?.cache.clear();labelFontRevision++;})
        .catch(()=>{cached.delete(id);throw new Error(`Could not load the ${font.label} font. Check your connection and retry the export.`);});
      cached.set(id,loading);
    }
    return loading;
  }));
}

export function setFont(
  ctx: CanvasRenderingContext2D,
  size: number,
  family: FontFamily,
  weight: number | string = 500,
  italic = false
) {
  // Match RangeTextEditor and per-character rich-text painting.
  ctx.fontKerning = "none";
  ctx.font = `${italic ? "italic " : ""}${weight} ${size}px ${fontStack(family)}`;
}

// --- Geometry ----------------------------------------------------------------

export function normalizeRect(el: { x: number; y: number; width: number; height: number }) {
  return {
    x: el.width < 0 ? el.x + el.width : el.x,
    y: el.height < 0 ? el.y + el.height : el.y,
    w: Math.abs(el.width),
    h: Math.abs(el.height),
  };
}

export function unionBounds(list: Bounds[]): Bounds | null {
  if (list.length === 0) return null;
  return list.reduce((acc, b) => ({
    minX: Math.min(acc.minX, b.minX),
    minY: Math.min(acc.minY, b.minY),
    maxX: Math.max(acc.maxX, b.maxX),
    maxY: Math.max(acc.maxY, b.maxY),
  }));
}

/** Tight bounds of an element in canvas space, including arrow bends and pencil strokes. */
const iconInkCache = new Map<string, IconInkBounds | null>();
function iconContentBounds(el: Extract<CanvasElement,{type:"icon"}>): Bounds {
  const size=Math.max(1,Math.min(el.width,el.height)),x=el.x+(el.width-size)/2,y=el.y+(el.height-size)/2;
  let ink:IconInkBounds|null|undefined;
  const definition=getIconById(el.iconId),color=el.iconColor||definition?.color||ACCENT;
  try {
    if(el.svgMarkup) ink=getIconImage(el.svgMarkup,el.viewBox||"0 0 24 24",color).ink;
    else {
      const key=`${el.iconId}|${el.viewBox||definition?.viewBox||""}|${color}`;
      if(!iconInkCache.has(key)){
        const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;
        const context=canvas.getContext('2d');if(context)drawIcon(context,{...el,x:0,y:0,width:256,height:256});
        iconInkCache.set(key,readIconInk(canvas));canvas.width=0;canvas.height=0;
        if(iconInkCache.size>256)iconInkCache.delete(iconInkCache.keys().next().value!);
      }
      ink=iconInkCache.get(key);
    }
  } catch { /* Geometry remains usable before browser resources are available. */ }
  return ink?{minX:x+ink.minX*size,minY:y+ink.minY*size,maxX:x+ink.maxX*size,maxY:y+ink.maxY*size}:{minX:x,minY:y,maxX:x+size,maxY:y+size};
}

export function getElementBounds(el: CanvasElement, scene: CanvasElement[] = []): Bounds {
  if(el.type==="icon")return iconContentBounds(el);
  if (el.type === "arrow" || el.type === "line") {
    const pts: Point[] = [];
    if (el.type === "arrow" || el.bendOffset || (el.type === "line" && (el as import("./types").LineElement).routing === "curved")) {
      const info = el.type === "arrow" ? computeArrowPath(el, scene) : computeLinePath(el);
      pts.push(...info.points);
      if (info.cpx !== undefined && info.cpy !== undefined) {
        const a=info.points[0],b=info.points[info.points.length-1],c={x:info.cpx,y:info.cpy};
        for(const axis of ["x","y"] as const){
          const denominator=a[axis]-2*c[axis]+b[axis],t=denominator?(a[axis]-c[axis])/denominator:-1;
          if(t>0&&t<1)pts.push({x:(1-t)**2*a.x+2*(1-t)*t*c.x+t*t*b.x,y:(1-t)**2*a.y+2*(1-t)*t*c.y+t*t*b.y});
        }
      }
    } else {
      pts.push({ x: el.startX, y: el.startY }, { x: el.endX, y: el.endY });
    }
    const bounds = pointsBounds(pts);
    if (el.type === "arrow" && el.label) {
      const label = arrowLabelLayout(el.label, computeArrowPath(el, scene).labelPt);
      return unionBounds([bounds, label.bounds])!;
    }
    return bounds;
  }
  if (el.type === "pencil") {
    return pointsBounds(el.points.length ? el.points : [{ x: el.x, y: el.y }]);
  }
  if (el.type === "text") {
    const isDocCard = el.isDocCard || (el.fill && el.fill !== "transparent");
    if (!isDocCard && !el.isCodeCard && !el.textBox) {
      const ink = cachedTextContentBounds(el);
      if (ink) return ink;
    }
    const pad = isDocCard || el.isCodeCard ? 16 : 0;
    return {
      minX: el.x - pad,
      minY: el.y - pad,
      maxX: el.x + Math.max(el.width, isDocCard ? 24 : 1) + pad,
      maxY: el.y + (el.isCodeCard ? el.height : Math.max(el.height, el.fontSize * 1.35)) + pad,
    };
  }
  const r = normalizeRect(el);
  return { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
}

function pointsBounds(pts: Point[]): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

/** Selection has a small screen-space gap; connector geometry stays in canvas space. */
export const TEXT_PORT_PADDING = 8;
export const SELECTION_PADDING = 3;
/** Keep the painted card and its selection path identical, including corners. */
export function cardCornerRadius(el: CanvasElement): number {
  if(el.type === "sticky")return 8;
  if(el.type === "text" && (el.isDocCard||el.isCodeCard||el.attachment||el.fill&&el.fill!=="transparent"))return el.isCodeCard||el.attachment?10:12;
  return 0;
}
/** Corner radius of the selection outline: the painted corner plus the margin, so the outline stays concentric. */
export function selectionCornerRadius(el: CanvasElement, zoom: number): number {
  const radius = cardCornerRadius(el);
  return radius ? radius + getSelectionPadding(el, zoom) : 0;
}
/** Every element gets the same small screen-space margin between its content and its outline. */
export function getSelectionPadding(el: CanvasElement, zoom: number) {
  const pad = SELECTION_PADDING / (zoom || 1);
  // Plain text ports have a fixed content offset; keep its outline inside those ports at low zoom.
  const plainText = el.type === "text" && !el.isDocCard && !el.isCodeCard && (el.fill === "transparent" || el.fillStyle === "none");
  return plainText ? Math.min(pad, TEXT_PORT_PADDING / 2) : pad;
}

export function getElementAnchors(el: CanvasElement): { anchor: AnchorPosition; x: number; y: number }[] {
  if (el.type === "arrow" || el.type === "line" || el.type === "pencil" || el.type === "frame") return [];
  const bounds = getElementBounds(el);
  const pad = el.type === "text" && !el.isDocCard && !el.isCodeCard && (el.fill==="transparent"||el.fillStyle==="none") ? TEXT_PORT_PADDING : 0;
  const r = { x: bounds.minX - pad, y: bounds.minY - pad, w: bounds.maxX - bounds.minX + pad * 2, h: bounds.maxY - bounds.minY + pad * 2 };
  return [
    { anchor: "top", x: r.x + r.w / 2, y: r.y },
    { anchor: "right", x: r.x + r.w, y: r.y + r.h / 2 },
    { anchor: "bottom", x: r.x + r.w / 2, y: r.y + r.h },
    { anchor: "left", x: r.x, y: r.y + r.h / 2 },
  ];
}

// --- Text helpers -------------------------------------------------------------

/** Greedy word wrap that also breaks words longer than the available width. */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph === "") {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of paragraph.split(/(\s+)/)) {
      if (word === "") continue;
      const candidate = line + word;
      if (ctx.measureText(candidate.trimEnd()).width <= maxWidth || line === "") {
        line = candidate;
        // Hard-break a single token that is wider than the box.
        while (ctx.measureText(line.trimEnd()).width > maxWidth && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxWidth) cut--;
          out.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        out.push(line.trimEnd());
        line = word.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Truncates a string with an ellipsis so it fits within maxWidth. */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + "…").width > maxWidth) s = s.slice(0, -1);
  return s + "…";
}

export interface DocLine {
  sourceLine?: number;
  raw: string;
  type:
    | "h1"
    | "h2"
    | "h3"
    | "divider"
    | "quote"
    | "bullet-disc"
    | "bullet-circle"
    | "bullet-square"
    | "bullet-diamond"
    | "bullet-dash"
    | "bullet-arrow"
    | "number"
    | "todo-unchecked"
    | "todo-checked"
    | "normal";
  sourceOffset?: number;
  content: string;
  prefix?: string;
  indentLevel: number;
  listTextOffset?: number;
  fontSize: number;
  fontWeight: number | string;
  isItalic?: boolean;
  isStrikethrough?: boolean;
  lineHeight: number;
  yOffset: number;
  width: number;
}

export interface DocumentLayout {
  lines: DocLine[];
  totalWidth: number;
  totalHeight: number;
}

const ORDERED_LIST_PREFIX = /^(\d+\.)\s+/;
const BULLET_TEXT_OFFSET = 14;
const TODO_TEXT_OFFSET = 20;
const LIST_MARKER_GAP = 6;
const CHECKBOX_SIZE = 14;

function listNumberFontSize(fontSize: number) {
  return Math.max(10, fontSize - 1);
}

function documentIndent(line: string) {
  const leading = line.match(/^[ \t]*/)?.[0] || "";
  let width = 0;
  for (const ch of leading) width += ch === "\t" ? 2 : 1;
  return Math.min(6, Math.floor(width / 2));
}

export function layoutDocument(
  ctx: CanvasRenderingContext2D | null,
  text: string,
  baseFontSize: number,
  family: FontFamily,
  formatting: TextFormatting & { textBox?: boolean; isDocCard?: boolean; width?: number } = {}
): DocumentLayout {
  const wraps = formatting.textBox || formatting.isDocCard;
  const rawLines = text.split("\n");
  const orderedPrefixes = rawLines.map(raw => raw.trimStart().match(ORDERED_LIST_PREFIX));
  const numberOffsets = new Map<number, number>();
  const markerSize = listNumberFontSize(baseFontSize);
  orderedPrefixes.forEach((ordered, index) => {
    if (!ordered) return;
    if (!numberOffsets.size && ctx) {
      ctx.save();
      setFont(ctx, markerSize, family, 600);
      ctx.textAlign = "right";
    }
    const prefix = ordered[1];
    const level = documentIndent(rawLines[index]);
    const metrics = ctx?.measureText(prefix);
    const width = Math.max(metrics?.width ?? prefix.length * markerSize * 0.6, metrics?.actualBoundingBoxLeft || 0);
    numberOffsets.set(level, Math.max(numberOffsets.get(level) ?? 0, Math.ceil(width) + LIST_MARKER_GAP));
  });
  if (numberOffsets.size) ctx?.restore();
  const lines: DocLine[] = [];
  let currentY = 0;
  let maxLineWidth = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const leadingSpaces = raw.match(/^[ \t]*/)?.[0].length || 0;
    const indentLevel = documentIndent(raw);
    const trimmedStart = raw.slice(leadingSpaces);
    const trimmed = trimmedStart.trimEnd();
    const ordered = orderedPrefixes[i];

    let type: DocLine["type"] = "normal";
    let content = trimmedStart;
    let prefix = "";
    let prefixLength = 0;
    let fontSize = baseFontSize;
    let fontWeight: number | string = formatting.bold ? 700 : 500;
    let isItalic = !!formatting.italic;
    let isStrikethrough = false;
    let lineHeight = baseFontSize * LINE_HEIGHT;

    let match: RegExpMatchArray | null = null;
    if (trimmedStart.startsWith("# ")) {
      type = "h1";
      prefixLength = 2;
      content = trimmedStart.slice(2);
      fontSize = Math.round(baseFontSize * 1.5);
      fontWeight = 700;
      lineHeight = Math.round(fontSize * 1.35) + 6;
    } else if (trimmedStart.startsWith("## ")) {
      type = "h2";
      prefixLength = 3;
      content = trimmedStart.slice(3);
      fontSize = Math.round(baseFontSize * 1.25);
      fontWeight = 600;
      lineHeight = Math.round(fontSize * 1.35) + 4;
    } else if (trimmedStart.startsWith("### ")) {
      type = "h3";
      prefixLength = 4;
      content = trimmedStart.slice(4);
      fontSize = Math.round(baseFontSize * 1.12);
      fontWeight = 600;
      lineHeight = Math.round(fontSize * 1.35) + 2;
    } else if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
      type = "divider";
      prefixLength = trimmedStart.length;
      content = "";
      lineHeight = 16;
    } else if (trimmedStart.startsWith("> ")) {
      type = "quote";
      prefixLength = 2;
      content = trimmedStart.slice(2);
      isItalic = true;
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if ((match = trimmedStart.match(/^(\-\s*|\*\s*|\+\s*)?\[\s*\]\s+/))) {
      type = "todo-unchecked";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "[ ]";
      lineHeight = baseFontSize * LINE_HEIGHT + 3;
    } else if ((match = trimmedStart.match(/^(\-\s*|\*\s*|\+\s*)?\[[xX]\]\s+/))) {
      type = "todo-checked";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "[x]";
      isStrikethrough = true;
      lineHeight = baseFontSize * LINE_HEIGHT + 3;
    } else if ((match = trimmedStart.match(/^(\u2022|\-|\*|\+)\s+/))) {
      type = "bullet-disc";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "•";
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if ((match = trimmedStart.match(/^(\u25CB|o|\(\))\s+/))) {
      type = "bullet-circle";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "○";
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if ((match = trimmedStart.match(/^(\u25AA|\u25A0)\s+/))) {
      type = "bullet-square";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "▪";
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if ((match = trimmedStart.match(/^(\u25C6|\u25C7)\s+/))) {
      type = "bullet-diamond";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "◆";
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if ((match = trimmedStart.match(/^(\u2013|\-\-)\s+/))) {
      type = "bullet-dash";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "–";
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if ((match = trimmedStart.match(/^(\u2192|\->|\u25B8)\s+/))) {
      type = "bullet-arrow";
      prefixLength = match[0].length;
      content = trimmedStart.slice(prefixLength);
      prefix = "→";
      lineHeight = baseFontSize * LINE_HEIGHT;
    } else if (ordered) {
      type = "number";
      prefixLength = ordered[0].length;
      prefix = ordered[1];
      content = trimmedStart.slice(prefixLength);
      lineHeight = baseFontSize * LINE_HEIGHT;
    }

    let measuredContentWidth = content.length * fontSize * 0.6;
    if (ctx) {
      setFont(ctx, fontSize, family, fontWeight, isItalic);
      measuredContentWidth = ctx.measureText(content).width;
    }

    const indentPx = indentLevel * 18;
    const listTextOffset = type === "number" ? numberOffsets.get(indentLevel) :
      type.startsWith("todo-") ? TODO_TEXT_OFFSET :
      type.startsWith("bullet-") ? BULLET_TEXT_OFFSET : undefined;
    const gutterPx = listTextOffset ?? (type === "quote" ? 18 : 0);
    const available = Math.max(16,(formatting.width||240)-indentPx-gutterPx);
    const measureContext=ctx||{measureText:(value:string)=>({width:value.length*fontSize*0.6})} as CanvasRenderingContext2D;
    let pieces=wraps?wrapText(measureContext,content,available):[content];
    const contentStart = leadingSpaces + prefixLength;
    if(wraps && ctx && formatting.textRanges?.length){
      pieces=[];let piece="", width=0, offset=rawLines.slice(0,i).reduce((n,l)=>n+l.length+1,0)+contentStart;
      ctx.save();
      for(const char of content){const st=rangeStyleAt(formatting.textRanges,offset);setFont(ctx,st.fontSize||fontSize,st.fontFamily||family,(st.bold??formatting.bold)?700:500,st.italic??formatting.italic);const w=ctx.measureText(char).width;
        if(piece&&width+w>available){pieces.push(piece);piece="";width=0;}piece+=char;width+=w;offset+=char.length;
      }
      pieces.push(piece);ctx.restore();
    }
    for(let piece=0;piece<pieces.length;piece++){
      const rangeStart=rawLines.slice(0,i).reduce((n,l)=>n+l.length+1,0);
      const rangeSize=Math.max(fontSize,...(formatting.textRanges||[]).filter(r=>r.start<rangeStart+raw.length&&r.end>rangeStart).map(r=>r.style.fontSize||fontSize));
      lineHeight=Math.max(lineHeight,rangeSize*LINE_HEIGHT);
      const lineWidth=indentPx+gutterPx+(wraps?measureContext.measureText(pieces[piece]).width:measuredContentWidth);
      let richWidth=lineWidth;
      if(ctx&&formatting.textRanges?.length){let offset=rangeStart+contentStart+pieces.slice(0,piece).reduce((n,p)=>n+p.length,0);richWidth=indentPx+gutterPx;ctx.save();for(const char of pieces[piece]){const st=rangeStyleAt(formatting.textRanges,offset);setFont(ctx,st.fontSize||fontSize,st.fontFamily||family,(st.bold??formatting.bold)?700:500,st.italic??formatting.italic);richWidth+=ctx.measureText(char).width;offset+=char.length;}ctx.restore();}
      maxLineWidth=Math.max(maxLineWidth,richWidth);
      const pieceType: DocLine["type"] = piece === 0 ? type : type === "quote" ? "quote" : "normal";
      lines.push({sourceOffset:rangeStart+contentStart+pieces.slice(0,piece).reduce((n,p)=>n+p.length,0),raw,sourceLine:i,type:pieceType,content:pieces[piece],prefix:piece===0?prefix:undefined,indentLevel,listTextOffset,fontSize,fontWeight,isItalic,isStrikethrough,lineHeight,yOffset:currentY,width:richWidth});
      currentY+=lineHeight;
    }
  }

  return {
    lines,
    totalWidth: Math.max(maxLineWidth, baseFontSize * 2) + 12,
    totalHeight: Math.max(currentY, baseFontSize * LINE_HEIGHT),
  };
}

export function measureTextBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontSize: number,
  family: FontFamily,
  formatting: TextFormatting = {}
): { width: number; height: number } {
  const layout = layoutDocument(ctx, text, fontSize, family, formatting);
  return { width: Math.ceil(Math.max(1, ...layout.lines.map(line => line.width))), height: Math.ceil(layout.totalHeight) };
}

/** Visible glyph bounds for free text; stored alignment boxes need not be resized. */
export function textContentBounds(ctx: CanvasRenderingContext2D, el: TextElement): Bounds | null {
  const layout = layoutDocument(ctx, el.text, el.fontSize, el.fontFamily, el);
  const boxes: Bounds[] = [];
  ctx.save();
  ctx.textBaseline = "alphabetic";
  for (const line of layout.lines) {
    const ly = line.yOffset, indent = line.indentLevel * 18;
    if (line.type === "divider") {
      boxes.push({ minX: el.x, maxX: el.x + Math.max(el.width, layout.totalWidth, 120), minY: el.y + ly + 7.5, maxY: el.y + ly + 8.5 });
      continue;
    }
    const list = line.listTextOffset !== undefined;
    const listAnchor = indent + (line.listTextOffset ?? 0);
    setFont(ctx, line.fontSize, el.fontFamily, line.fontWeight, line.isItalic);
    let baseline = lineBoxMetrics(ctx, line.fontSize, LINE_HEIGHT).baseline;
    const align = list || line.type === "quote" ? "left" : el.textAlign || "left";
    const anchor = list ? listAnchor : line.type === "quote" ? 14 : align === "center" ? el.width / 2 : align === "right" ? el.width : indent;
    const textY = ly + (line.type === "quote" ? 1 : 0);

    if (line.content.trim() && el.textRanges?.length) {
      const glyphs = Array.from(line.content);
      let index = line.sourceOffset ?? 0;
      const parts = glyphs.map(char => {
        const style = rangeStyleAt(el.textRanges, index);
        index += char.length;
        const size = style.fontSize || line.fontSize;
        const family = style.fontFamily || el.fontFamily;
        const weight = style.bold !== undefined ? (style.bold ? 700 : 500) : line.fontWeight;
        const italic = style.italic ?? line.isItalic;
        return { char, style, size, family, weight, italic };
      });
      const widths = parts.map(part => {
        setFont(ctx, part.size, part.family, part.weight, part.italic);
        return ctx.measureText(part.char).width;
      });
      baseline = parts.reduce((max, part) => {
        setFont(ctx, part.size, part.family, part.weight, part.italic);
        return Math.max(max, lineBoxMetrics(ctx, part.size, LINE_HEIGHT).baseline);
      }, 0);
      const totalWidth = widths.reduce((a, b) => a + b, 0);
      let left = align === "center" ? anchor - totalWidth / 2 : align === "right" ? anchor - totalWidth : anchor;
      ctx.textAlign = "left";
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const underline = part.style.underline ?? el.underline;
        const strike = part.style.strikethrough ?? el.strikethrough ?? line.isStrikethrough;
        if (!part.char.trim() && !underline && !strike) {
          left += widths[i];
          continue;
        }
        setFont(ctx, part.size, part.family, part.weight, part.italic);
        const metrics = ctx.measureText(part.char);
        if (![metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxRight, metrics.actualBoundingBoxAscent, metrics.actualBoundingBoxDescent].every(Number.isFinite)) { ctx.restore(); return null; }
        const partY = textY + baseline - lineBoxMetrics(ctx, part.size, LINE_HEIGHT).baseline;
        let boxLeft = left - metrics.actualBoundingBoxLeft;
        let boxRight = left + metrics.actualBoundingBoxRight;
        let boxBottom = textY + baseline + metrics.actualBoundingBoxDescent;
        if (underline || strike) {
          boxLeft = Math.min(boxLeft, left);
          boxRight = Math.max(boxRight, left + widths[i]);
          if (underline) boxBottom = Math.max(boxBottom, partY + part.size * 1.05 + Math.max(1, part.size / 16) / 2);
        }
        boxes.push({ minX: el.x + boxLeft, maxX: el.x + boxRight, minY: el.y + textY + baseline - metrics.actualBoundingBoxAscent, maxY: el.y + boxBottom });
        left += widths[i];
      }
      setFont(ctx, line.fontSize, el.fontFamily, line.fontWeight, line.isItalic);
    }

    if (line.type === "quote") boxes.push({ minX: el.x, maxX: el.x + 3, minY: el.y + ly, maxY: el.y + ly + line.lineHeight - 2 });
    if (line.type.startsWith("todo-")) {
      const top = el.y + ly + (line.lineHeight - CHECKBOX_SIZE) / 2;
      const strokePad = line.type === "todo-unchecked" ? 0.7 : 0;
      boxes.push({ minX: el.x + indent - strokePad, maxX: el.x + indent + CHECKBOX_SIZE + strokePad, minY: top - strokePad, maxY: top + CHECKBOX_SIZE + strokePad });
    } else if (line.type === "number") {
      ctx.save();
      setFont(ctx, listNumberFontSize(line.fontSize), el.fontFamily, 600);
      ctx.textAlign = "right";
      const prefix = ctx.measureText(line.prefix || "1.");
      ctx.restore();
      if (![prefix.actualBoundingBoxLeft, prefix.actualBoundingBoxRight, prefix.actualBoundingBoxAscent, prefix.actualBoundingBoxDescent].every(Number.isFinite)) { ctx.restore(); return null; }
      const markerX = el.x + listAnchor - LIST_MARKER_GAP;
      const markerY = el.y + ly + baseline;
      boxes.push({ minX: markerX - prefix.actualBoundingBoxLeft, maxX: markerX + prefix.actualBoundingBoxRight, minY: markerY - prefix.actualBoundingBoxAscent, maxY: markerY + prefix.actualBoundingBoxDescent });
    } else if (line.type.startsWith("bullet-")) {
      const bx = el.x + indent + 4;
      const by = el.y + ly + line.lineHeight / 2;
      const [rxL, rxR, ry] =
        line.type === "bullet-circle" ? [3.75, 3.75, 3.75] :
        line.type === "bullet-diamond" ? [4, 4, 4] :
        line.type === "bullet-dash" ? [4, 4, 1] :
        line.type === "bullet-arrow" ? [3, 4, 4] : [3, 3, 3];
      boxes.push({ minX: bx - rxL, maxX: bx + rxR, minY: by - ry, maxY: by + ry });
    }

    if (!line.content.trim() || el.textRanges?.length) continue;
    ctx.textAlign = align;
    const metrics = ctx.measureText(line.content);
    if (![metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxRight, metrics.actualBoundingBoxAscent, metrics.actualBoundingBoxDescent].every(Number.isFinite)) { ctx.restore(); return null; }
    let bottom = textY + baseline + metrics.actualBoundingBoxDescent;
    let left = anchor - metrics.actualBoundingBoxLeft, right = anchor + metrics.actualBoundingBoxRight;
    if (el.underline || el.strikethrough || line.isStrikethrough) {
      const start = align === "center" ? anchor - metrics.width / 2 : align === "right" ? anchor - metrics.width : anchor;
      left = Math.min(left, start); right = Math.max(right, start + metrics.width);
      if (el.underline) bottom = Math.max(bottom, textY + line.fontSize * 1.05 + Math.max(1, line.fontSize / 16) / 2);
    }
    boxes.push({ minX: el.x + left, maxX: el.x + right, minY: el.y + textY + baseline - metrics.actualBoundingBoxAscent, maxY: el.y + bottom });
  }
  ctx.restore(); return boxes.length ? unionBounds(boxes) : null;
}

const textBoundsContexts = new WeakMap<Document, { ctx: CanvasRenderingContext2D; cache: Map<string, Bounds | null> }>();
function cachedTextContentBounds(el: TextElement): Bounds | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  let entry = textBoundsContexts.get(document);
  if (!entry) { const ctx = document.createElement("canvas").getContext("2d"); if (!ctx) return null; entry = { ctx, cache: new Map() }; textBoundsContexts.set(document, entry); }
  const key = JSON.stringify([el.text, el.textRanges, el.width, el.fontSize, el.fontFamily, el.textAlign, el.bold, el.italic, el.underline, el.strikethrough]);
  if (!entry.cache.has(key)) {
    if (entry.cache.size >= 1000) entry.cache.clear();
    entry.cache.set(key, textContentBounds(entry.ctx, { ...el, x: 0, y: 0 }));
  }
  const b = entry.cache.get(key);
  return b ? { minX: b.minX + el.x, maxX: b.maxX + el.x, minY: b.minY + el.y, maxY: b.maxY + el.y } : null;
}

// --- Grid -------------------------------------------------------------------

export function gridAppearance(zoom: number, light = false) {
  let spacing = 24 * zoom;
  while (spacing < 14) spacing *= 2;
  return {
    spacing, radius: Math.max(1, Math.min(zoom, 1.4)),
    dotColor: light ? "rgba(0, 0, 0, 0.10)" : "rgba(255, 255, 255, 0.18)",
    lineColor: light ? "rgba(0, 0, 0, 0.06)" : "rgba(255, 255, 255, 0.10)",
  };
}

export function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pan: Point,
  zoom: number,
  gridType: GridType,
  light = false
) {
  if (gridType === "none") return;

  // Keep the on-screen spacing readable when zoomed far out.
  const { spacing, radius, dotColor, lineColor } = gridAppearance(zoom, light);
  const startX = ((pan.x % spacing) + spacing) % spacing;
  const startY = ((pan.y % spacing) + spacing) % spacing;

  ctx.save();
  if (gridType === "dot") {
    ctx.fillStyle = dotColor;
    const r = radius;
    ctx.beginPath();
    for (let x = startX; x < width; x += spacing) {
      for (let y = startY; y < height; y += spacing) {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  } else {
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x < width; x += spacing) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, height);
    }
    for (let y = startY; y < height; y += spacing) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(width, Math.round(y) + 0.5);
    }
    ctx.stroke();
  }
  ctx.restore();
}

// --- Dispatch ---------------------------------------------------------------

export function drawElement(ctx: CanvasRenderingContext2D, el: CanvasElement, opts: DrawOptions) {
  const { theme, flowOffset = 0 } = opts;
  el = canvasElementAppearance(el, opts.lightCanvas ?? theme === "light", opts.scene);
  ctx.save();
  ctx.globalAlpha = el.opacity ?? 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  switch (el.type) {
    case "rectangle":
      drawRectangle(ctx, el);
      break;
    case "diamond":
      drawDiamond(ctx, el);
      break;
    case "circle":
      drawCircle(ctx, el);
      break;
    case "arrow":
      drawArrow(ctx, el, (opts.lightCanvas ?? theme === "light") ? "light" : "dark", flowOffset, opts.scene);
      break;
    case "line":
      drawLine(ctx, el);
      break;
    case "pencil":
      drawPencil(ctx, el);
      break;
    case "text":
      drawText(ctx, el, opts.codeScroll);
      break;
    case "sticky":
      drawSticky(ctx, el);
      break;
    case "image": {
      try { const resource = getImageResource(el.source, opts.onResourceLoad, el.localOnly ? Infinity : 4_000_000); if (resource.ready) {
      ctx.imageSmoothingEnabled = true;ctx.imageSmoothingQuality = "high";
      const m=ctx.getTransform?.();
      if(m&&m.a>0&&m.d>0&&m.b===0&&m.c===0)ctx.drawImage(resource.image,(Math.round(el.x*m.a+m.e)-m.e)/m.a,(Math.round(el.y*m.d+m.f)-m.f)/m.d,Math.max(1,Math.round(el.width*m.a))/m.a,Math.max(1,Math.round(el.height*m.d))/m.d);
      else ctx.drawImage(resource.image,el.x,el.y,el.width,el.height);
    } } catch { /* Invalid imported images cannot stop the scene. */ }
      break;
    }
    case "icon":
      drawIcon(ctx, el, opts.onResourceLoad);
      break;
    case "frame":
      drawFrame(ctx, el);
      break;
  }

  ctx.restore();

  if (opts.selected) {
    drawSelection(ctx, el, opts.zoom ?? 1, opts.scene, opts.lightCanvas ?? theme === "light");
  }
}

// --- Stroke helpers -----------------------------------------------------------

function applyDash(ctx: CanvasRenderingContext2D, el: { strokeStyle: string; strokeWidth: number }) {
  const w = Math.max(1, el.strokeWidth || 2);
  if (el.strokeStyle === "dashed") {
    ctx.setLineDash([Math.max(6, w * 4), Math.max(5, w * 3)]);
    ctx.lineCap = "butt";
  } else if (el.strokeStyle === "dotted") {
    ctx.setLineDash([0.01, w * 2.6]);
    ctx.lineCap = "round";
    ctx.lineWidth = w * 1.4;
  } else {
    ctx.setLineDash([]);
  }
}

function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  }
  return h >>> 0 || 1;
}

function mulberry(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Perturb each edge without moving its endpoints or smoothing across corners. */
function strokeSketch(
  ctx: CanvasRenderingContext2D,
  pts: Point[],
  closed: boolean,
  seed: number,
  width: number
) {
  if (pts.length < 2) return;
  const ring = closed ? [...pts, pts[0]] : pts;
  const rand = mulberry(seed);
  const amplitude = Math.min(1.6, Math.max(0.4, width * 0.5));
  for (let pass = 0; pass < 2; pass++) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (pass === 1) { ctx.globalAlpha *= 0.55; ctx.lineWidth *= 0.7; }
    ctx.beginPath();
    ctx.moveTo(ring[0].x, ring[0].y);
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i], b = ring[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
      if (!length) continue;
      const steps = Math.max(1, Math.ceil(length / 48));
      // Short arc samples and tiny shapes need proportionally less variation.
      const amount = Math.min(amplitude, length * 0.06);
      for (let step = 0; step < steps; step++) {
        const mid = (step + 0.5) / steps, end = (step + 1) / steps;
        const offset = (rand() - 0.5) * 2 * amount;
        ctx.quadraticCurveTo(a.x + dx * mid - dy / length * offset, a.y + dy * mid + dx / length * offset, a.x + dx * end, a.y + dy * end);
      }
    }
    if (closed) ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }
}

/** Stable sketch ink follows the same connector path used for handles and bindings. */
function sketchConnector(ctx: CanvasRenderingContext2D, info: ArrowPathInfo, id: string, width: number) {
  let points = info.points;
  if (info.cpx !== undefined && info.cpy !== undefined) {
    const start = points[0], end = points[points.length - 1], cx = info.cpx, cy = info.cpy;
    points = Array.from({ length: 9 }, (_, index) => {
      const t = index / 8, u = 1 - t;
      return { x: u*u*start.x + 2*u*t*cx + t*t*end.x, y: u*u*start.y + 2*u*t*cy + t*t*end.y };
    });
  }
  strokeSketch(ctx, points, false, seedOf(id), width);
}

/** All four corner arcs share the same radius and sampling, including the seam. */
function roundedOutline(x: number, y: number, width: number, height: number, radius: number): Point[] {
  const points: Point[] = [{ x: x + radius, y }];
  const centers = [
    { x: x + width - radius, y: y + radius },
    { x: x + width - radius, y: y + height - radius },
    { x: x + radius, y: y + height - radius },
    { x: x + radius, y: y + radius },
  ];
  centers.forEach((center, corner) => {
    for (let step = 0; step <= 8; step++) {
      const angle = -Math.PI / 2 + corner * Math.PI / 2 + step * Math.PI / 16;
      points.push({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius });
    }
  });
  return points.slice(0, -1); // Closing the path supplies the final shared tangent.
}

/** Circular fillets with one radius, reduced uniformly when a corner is acute. */
function roundedPolygon(points: Point[], requestedRadius: number) {
  const vertices = points.map((point, i) => {
    const previous = points[(i + points.length - 1) % points.length], next = points[(i + 1) % points.length];
    const before = Math.max(1e-6, Math.hypot(previous.x - point.x, previous.y - point.y));
    const after = Math.max(1e-6, Math.hypot(next.x - point.x, next.y - point.y));
    const u = { x: (previous.x - point.x) / before, y: (previous.y - point.y) / before };
    const v = { x: (next.x - point.x) / after, y: (next.y - point.y) / after };
    const angle = Math.acos(Math.max(-0.999999, Math.min(0.999999, u.x * v.x + u.y * v.y)));
    return { point, before, after, u, v, angle };
  });
  const radius = Math.min(requestedRadius, ...vertices.map(v => Math.min(Math.min(v.before, v.after) * 0.4 * Math.tan(v.angle / 2), requestedRadius * Math.sin(v.angle / 2) / (1 - Math.sin(v.angle / 2)))));
  const corners = vertices.map(({ point, u, v, angle }) => {
    const distance = radius / Math.tan(angle / 2), bisector = Math.hypot(u.x + v.x, u.y + v.y);
    const centerDistance = radius / Math.sin(angle / 2);
    const center = { x: point.x + (u.x + v.x) / bisector * centerDistance, y: point.y + (u.y + v.y) / bisector * centerDistance };
    const entry = { x: point.x + u.x * distance, y: point.y + u.y * distance };
    const exit = { x: point.x + v.x * distance, y: point.y + v.y * distance };
    return { point, entry, exit, center };
  });
  const samples: Point[] = [];
  for (const corner of corners) {
    samples.push(corner.entry);
    const start = Math.atan2(corner.entry.y - corner.center.y, corner.entry.x - corner.center.x);
    const end = Math.atan2(corner.exit.y - corner.center.y, corner.exit.x - corner.center.x);
    const sweep = (end - start + Math.PI * 2) % (Math.PI * 2);
    const steps = Math.max(4, Math.ceil(sweep / (Math.PI / 16)));
    for (let i = 1; i <= steps; i++) {
      const angle = start + sweep * i / steps;
      samples.push(i === steps ? corner.exit : { x: corner.center.x + Math.cos(angle) * radius, y: corner.center.y + Math.sin(angle) * radius });
    }
  }
  return { corners, samples, radius };
}

function smoothPath(ctx: CanvasRenderingContext2D, pts: Point[]) {
  if (pts.length < 3) {
    if (pts.length === 2) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
    }
    return;
  }
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

/** Fills and strokes a closed or open outline, sketching it when strokeStyle is "rough". */
function paintShape(
  ctx: CanvasRenderingContext2D,
  el: CanvasElement,
  build: () => void,
  sketchPts: Point[] | null,
  closed = true
) {
  const bounds = getElementBounds(el);
  drawBackgroundFill(ctx, el, build, { x: bounds.minX, y: bounds.minY, width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY });
  ctx.strokeStyle = el.stroke;
  ctx.lineWidth = el.strokeWidth || 2;
  applyDash(ctx, el);
  if (el.strokeStyle === "rough" && sketchPts) {
    strokeSketch(ctx, sketchPts, closed, seedOf(el.id), ctx.lineWidth);
  } else {
    ctx.beginPath();
    build();
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

// --- Shapes -------------------------------------------------------------------

function drawRectangle(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "rectangle") return;
  const { x, y, w, h } = normalizeRect(el);
  const r = el.roundness === "rounded" ? Math.min(12, w / 4, h / 4) : 0;
  const corners = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  paintShape(
    ctx,
    el,
    () => {
      if (r > 0 && ctx.roundRect) ctx.roundRect(x, y, w, h, r);
      else ctx.rect(x, y, w, h);
    },
    r > 0 ? roundedOutline(x, y, w, h, r) : corners
  );
  drawShapeLabel(ctx, el, { x, y, w, h });
}

function drawDiamond(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "diamond") return;
  const { x, y, w, h } = normalizeRect(el);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const pts = [
    { x: cx, y },
    { x: x + w, y: cy },
    { x: cx, y: y + h },
    { x, y: cy },
  ];
  const rounded = el.roundness === "rounded" && w > 0 && h > 0 ? roundedPolygon(pts, Math.min(12, w / 4, h / 4)) : null;
  paintShape(
    ctx,
    el,
    () => {
      if (rounded) {
        ctx.moveTo(rounded.corners[0].entry.x, rounded.corners[0].entry.y);
        for (const corner of rounded.corners) {
          ctx.lineTo(corner.entry.x, corner.entry.y);
          ctx.arcTo(corner.point.x, corner.point.y, corner.exit.x, corner.exit.y, rounded.radius);
        }
      } else {
        ctx.moveTo(pts[0].x, pts[0].y);
        pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
      }
      ctx.closePath();
    },
    rounded?.samples || pts
  );
  drawShapeLabel(ctx, el, { x, y, w, h });
}

function drawCircle(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "circle") return;
  const { x, y, w, h } = normalizeRect(el);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = Math.max(0.5, w / 2);
  const ry = Math.max(0.5, h / 2);
  const samples: Point[] = [];
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    samples.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  paintShape(ctx, el, () => ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2), samples, true);
  drawShapeLabel(ctx, el, { x, y, w, h });
}

/** Centered, wrapped label for shapes. */
function drawShapeLabel(
  ctx: CanvasRenderingContext2D,
  el: CanvasElement,
  box: { x: number; y: number; w: number; h: number }
) {
  if (!el.label) return;
  ctx.save();
  const size = 14;
  setFont(ctx, size, "sans", 500);
  const lines = wrapText(ctx, el.label, Math.max(20, box.w - 16));
  const total = lines.length * size * LINE_HEIGHT;
  let y = box.y + box.h / 2 - total / 2 + (size * LINE_HEIGHT) / 2;
  ctx.fillStyle = el.stroke;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const line of lines) {
    ctx.fillText(line, box.x + box.w / 2, y);
    y += size * LINE_HEIGHT;
  }
  ctx.restore();
}

// --- Lines & arrows ----------------------------------------------------------

function drawLine(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "line") return;
  const a = { x: el.startX, y: el.startY };
  const b = { x: el.endX, y: el.endY };
  ctx.strokeStyle = el.stroke;
  ctx.lineWidth = el.strokeWidth || 2;
  applyDash(ctx, el);
  const info = computeLinePath(el);
  if (el.strokeStyle === "rough" && info.cpx !== undefined && info.cpy !== undefined) {
    sketchConnector(ctx, info, el.id, ctx.lineWidth);
  } else if (info.cpx !== undefined && info.cpy !== undefined) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(info.cpx, info.cpy, b.x, b.y);
    ctx.stroke();
  } else if (info.routing === "elbow" && info.points.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(info.points[0].x, info.points[0].y);
    for (let i = 1; i < info.points.length - 1; i++) {
      const radius = Math.min(ELBOW_RADIUS, Math.hypot(info.points[i].x - info.points[i - 1].x, info.points[i].y - info.points[i - 1].y) / 2, Math.hypot(info.points[i + 1].x - info.points[i].x, info.points[i + 1].y - info.points[i + 1].y) / 2);
      ctx.arcTo(info.points[i].x, info.points[i].y, info.points[i + 1].x, info.points[i + 1].y, radius);
    }
    const last = info.points[info.points.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  } else if (el.strokeStyle === "rough") {
    strokeSketch(ctx, [a, b], false, seedOf(el.id), ctx.lineWidth);
  } else {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

export interface ArrowPathInfo {
  points: Point[];
  routing: ArrowRouting;
  cpx?: number;
  cpy?: number;
  labelPt: Point;
  midPt: Point;
  startAngle: number;
  endAngle: number;
}

export function computeLinePath(el: import("./types").LineElement, scene: CanvasElement[] = []): ArrowPathInfo {
  const routing = (el.bendOffset === 0 ? "straight" : (el.routing || (el.bendOffset ? "curved" : "straight"))) as ArrowRouting;
  const bendOffset = el.bendOffset !== undefined
    ? el.bendOffset
    : (routing === "curved" ? Math.max(22, Math.min(65, Math.hypot(el.endX - el.startX, el.endY - el.startY) * 0.22)) : 0);
  return computeArrowPath({ ...el, type: "arrow", routing, bendOffset }, scene);
}

export function computeArrowPath(el: ArrowElement, scene: CanvasElement[] = []): ArrowPathInfo {
  const { startX, startY, endX, endY } = el;
  const routing = (el.routing || el.elbow || "straight") as ArrowRouting;
  const dx = endX - startX;
  const dy = endY - startY;

  if (routing === "curved") {
    const mx = (startX + endX) / 2;
    const my = (startY + endY) / 2;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const offset = el.bendOffset !== undefined ? el.bendOffset : Math.max(22, Math.min(65, dist * 0.22));
    const cpx = mx + nx * offset;
    const cpy = my + ny * offset;
    const labelX = 0.25 * startX + 0.5 * cpx + 0.25 * endX;
    const labelY = 0.25 * startY + 0.5 * cpy + 0.25 * endY;
    return {
      points: [{ x: startX, y: startY }, { x: endX, y: endY }],
      routing: "curved",
      cpx,
      cpy,
      labelPt: { x: labelX, y: labelY },
      midPt: { x: labelX, y: labelY },
      startAngle: Math.atan2(cpy - startY, cpx - startX),
      endAngle: Math.atan2(endY - cpy, endX - cpx),
    };
  }

  if (routing === "elbow") {
    if (el.startBinding || el.endBinding) {
      const boundIds = new Set([el.startBinding?.elementId, el.endBinding?.elementId]);
      const obstacles = scene.filter(e => boundIds.has(e.id) && e.type !== "arrow").map(e => getElementBounds(e));
      const pts = routeConnector({ x: startX, y: startY }, { x: endX, y: endY }, el.startBinding?.anchor, el.endBinding?.anchor, obstacles, el.bendOffset === undefined ? undefined : el.startBinding?.anchor === "top" || el.startBinding?.anchor === "bottom" ? { y: startY + el.bendOffset } : { x: startX + el.bendOffset });
      const lengths = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
      let remaining = lengths.reduce((a, b) => a + b, 0) / 2;
      let midPt = pts[0];
      for (let i = 0; i < lengths.length; i++) {
        if (remaining <= lengths[i]) {
          const t = lengths[i] ? remaining / lengths[i] : 0;
          midPt = { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
          break;
        }
        remaining -= lengths[i];
      }
      const last = pts.length - 1;
      return { points: pts, routing: "elbow", labelPt: midPt, midPt,
        startAngle: Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x),
        endAngle: Math.atan2(pts[last].y - pts[last - 1].y, pts[last].x - pts[last - 1].x) };
    }
    // Unbound elbow arrows use the pointer direction and optional manual bend.
    const horizontalFirst = Math.abs(dx) >= Math.abs(dy);

    let pts: Point[];
    let midPt: Point;
    if (horizontalFirst) {
      const midX = el.bendOffset !== undefined ? startX + el.bendOffset : startX + dx / 2;
      pts = [
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ];
      midPt = { x: midX, y: (startY + endY) / 2 };
    } else {
      const midY = el.bendOffset !== undefined ? startY + el.bendOffset : startY + dy / 2;
      pts = [
        { x: startX, y: startY },
        { x: startX, y: midY },
        { x: endX, y: midY },
        { x: endX, y: endY },
      ];
      midPt = { x: (startX + endX) / 2, y: midY };
    }

    const last = pts.length - 1;
    return {
      points: pts,
      routing: "elbow",
      labelPt: midPt,
      midPt,
      startAngle: Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x),
      endAngle: Math.atan2(pts[last].y - pts[last - 1].y, pts[last].x - pts[last - 1].x),
    };
  }

  const angle = Math.atan2(dy, dx);
  return {
    points: [{ x: startX, y: startY }, { x: endX, y: endY }],
    routing: "straight",
    labelPt: { x: (startX + endX) / 2, y: (startY + endY) / 2 },
    midPt: { x: (startX + endX) / 2, y: (startY + endY) / 2 },
    startAngle: angle,
    endAngle: angle,
  };
}

function normalizeCap(cap: ArrowHead | boolean | undefined, fallback: ArrowHead): ArrowHead {
  if (cap === undefined) return fallback;
  if (cap === true) return "arrow";
  if (cap === false) return "none";
  return cap;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  angle: number,
  cap: ArrowHead,
  stroke: string,
  strokeWidth: number,
  theme: Theme
) {
  if (cap === "none") return;
  const w = Math.max(1.5, strokeWidth);
  ctx.save();
  ctx.fillStyle = stroke;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1.5, w);
  ctx.setLineDash([]);

  if (cap === "arrow") {
    const len = Math.max(10, w * 4.5);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px - len * Math.cos(angle - Math.PI / 6), py - len * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(px - len * 0.72 * Math.cos(angle), py - len * 0.72 * Math.sin(angle));
    ctx.lineTo(px - len * Math.cos(angle + Math.PI / 6), py - len * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  } else if (cap === "dot") {
    ctx.beginPath();
    ctx.arc(px, py, Math.max(3.5, w * 1.8), 0, Math.PI * 2);
    ctx.fill();
  } else if (cap === "diamond") {
    const d = Math.max(7, w * 3);
    ctx.fillStyle = theme === "dark" ? "#121212" : "#FFFFFF";
    ctx.translate(px, py);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-d, -d * 0.6);
    ctx.lineTo(-d * 2, 0);
    ctx.lineTo(-d, d * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (cap === "bar") {
    const len = Math.max(6, w * 3);
    ctx.beginPath();
    ctx.moveTo(px + len * Math.cos(angle + Math.PI / 2), py + len * Math.sin(angle + Math.PI / 2));
    ctx.lineTo(px + len * Math.cos(angle - Math.PI / 2), py + len * Math.sin(angle - Math.PI / 2));
    ctx.stroke();
  }
  ctx.restore();
}

const ELBOW_RADIUS = 10;

function drawArrow(ctx: CanvasRenderingContext2D, el: CanvasElement, theme: Theme, flowOffset: number, scene: CanvasElement[] = []) {
  if (el.type !== "arrow") return;
  const arrow = el as ArrowElement;
  const info = computeArrowPath(arrow, scene);
  const { points, cpx, cpy } = info;
  const width = el.strokeWidth || 2;

  ctx.save();
  ctx.strokeStyle = el.stroke;
  ctx.lineWidth = width;
  if (arrow.animated) {
    ctx.setLineDash([7, 7]);
    ctx.lineDashOffset = -flowOffset;
  } else {
    applyDash(ctx, el);
  }

  ctx.beginPath();
  if (el.strokeStyle === "rough") {
    sketchConnector(ctx, info, el.id, width);
  } else if (info.routing === "curved" && cpx !== undefined && cpy !== undefined) {
    ctx.moveTo(arrow.startX, arrow.startY);
    ctx.quadraticCurveTo(cpx, cpy, arrow.endX, arrow.endY);
    ctx.stroke();
  } else if (info.routing === "elbow" && points.length >= 3) {
    // Rounded corners: arcTo each bend with a fillet of ELBOW_RADIUS.
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length - 1; i++) {
      const radius = Math.min(ELBOW_RADIUS, Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y) / 2, Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y) / 2);
      ctx.arcTo(points[i].x, points[i].y, points[i + 1].x, points[i + 1].y, radius);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  } else {
    ctx.moveTo(arrow.startX, arrow.startY);
    ctx.lineTo(arrow.endX, arrow.endY);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  drawArrowHead(
    ctx,
    arrow.startX,
    arrow.startY,
    info.startAngle + Math.PI,
    normalizeCap(arrow.arrowHeadStart, "none"),
    el.stroke,
    width,
    theme
  );
  drawArrowHead(
    ctx,
    arrow.endX,
    arrow.endY,
    info.endAngle,
    normalizeCap(arrow.arrowHeadEnd, "arrow"),
    el.stroke,
    width,
    theme
  );
  ctx.restore();

  if (arrow.label) {
    drawPill(ctx, arrow.label, info.labelPt, theme);
  }
}

export const ARROW_LABEL_FONT_SIZE = 16;
export const ARROW_LABEL_LINE_HEIGHT = 20;
const labelContexts = new WeakMap<Document, CanvasRenderingContext2D>();
const labelMeasurements = new WeakMap<CanvasRenderingContext2D, {revision:number; values:Map<string,{lines:string[];width:number;height:number;contentWidth:number}>}>();
const fallbackLabelContext = {save(){},restore(){},measureText:(value:string)=>({width:Array.from(value).length * ARROW_LABEL_FONT_SIZE * .6})} as CanvasRenderingContext2D;

/** One measured label box shared by painting, editing, pointer targets and exports. */
export function arrowLabelLayout(text: string, at: Point, supplied?: CanvasRenderingContext2D) {
  let context = supplied;
  if (!context && typeof document !== "undefined" && typeof document.createElement === "function") {
    context = labelContexts.get(document);
    if (!context) { const created = document.createElement("canvas").getContext("2d"); if (created) { context = created; labelContexts.set(document, created); } }
  }
  const measure = context || fallbackLabelContext;
  let cache = labelMeasurements.get(measure);
  if (!cache || cache.revision !== labelFontRevision) { cache = {revision:labelFontRevision,values:new Map()}; labelMeasurements.set(measure,cache); }
  const cached = cache.values.get(text);
  if (cached) return {...cached,bounds:{minX:at.x-cached.width/2,minY:at.y-cached.height/2,maxX:at.x+cached.width/2,maxY:at.y+cached.height/2}};
  measure.save(); setFont(measure, ARROW_LABEL_FONT_SIZE, "sans", 600); measure.fontKerning = "none";
  const lines: string[] = [];
  // Break long tokens incrementally, so pasted URLs do not require quadratic scans.
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const char of paragraph) {
      if (line && measure.measureText(line + char).width > 240) {
        const space = line.lastIndexOf(" ");
        if (space > 0) { lines.push(line.slice(0, space).trimEnd()); line = line.slice(space + 1) + char; }
        else { lines.push(line); line = char; }
      } else line += char;
    }
    lines.push(line.trimEnd());
  }
  const contentWidth = lines.reduce((width, line) => Math.max(width, measure.measureText(line).width), 24);
  measure.restore();
  const width = contentWidth + 24, height = Math.max(1, lines.length) * ARROW_LABEL_LINE_HEIGHT + 12;
  cache.values.set(text,{lines,width,height,contentWidth});
  while(cache.values.size>256 || cache.values.size>1 && [...cache.values.keys()].reduce((total,key)=>total+key.length,0)>1_000_000)cache.values.delete(cache.values.keys().next().value!);
  return { lines, width, height, contentWidth, bounds: { minX: at.x - width / 2, minY: at.y - height / 2, maxX: at.x + width / 2, maxY: at.y + height / 2 } };
}

export function arrowLabelColors(theme: Theme) {
  return theme === "dark" ? { background: "#181818", border: "#79736b", ink: "#faf9f5" } : { background: "#ffffff", border: "#8c877e", ink: "#20201e" };
}

function drawPill(ctx: CanvasRenderingContext2D, text: string, at: Point, theme: Theme) {
  const layout = arrowLabelLayout(text, at, ctx), colors = arrowLabelColors(theme);
  ctx.save();
  setFont(ctx, ARROW_LABEL_FONT_SIZE, "sans", 600); ctx.fontKerning = "none";
  ctx.fillStyle = colors.background; ctx.strokeStyle = colors.border; ctx.lineWidth = 1.25;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(layout.bounds.minX, layout.bounds.minY, layout.width, layout.height, 8);
  else ctx.rect(layout.bounds.minX, layout.bounds.minY, layout.width, layout.height);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = colors.ink; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  layout.lines.forEach((line, index) => ctx.fillText(line, at.x, at.y - (layout.lines.length - 1) * ARROW_LABEL_LINE_HEIGHT / 2 + index * ARROW_LABEL_LINE_HEIGHT + .5));
  ctx.restore();
}

// --- Freehand & text ---------------------------------------------------------

function drawPencil(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "pencil" || !el.points.length) return;
  const pts = el.points;
  if (pts.length === 1) {
    const radius = inkWidths(pts, el.strokeWidth || 2, el.inkStyle)[0] / 2;
    ctx.fillStyle = el.stroke;
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.strokeStyle = el.stroke;
  ctx.setLineDash([]);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const bounds = getElementBounds(el);
  drawBackgroundFill(ctx, el, () => { smoothPath(ctx, pts); ctx.closePath(); }, { x: bounds.minX, y: bounds.minY, width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY });

  const style = el.inkStyle;
  if (!style || style === "marker" || style === "technical") {
    ctx.beginPath();
    smoothPath(ctx, pts);
    ctx.lineWidth = style === "technical" ? Math.max(1, (el.strokeWidth || 2) * 0.62) : style === "marker" ? Math.max(1, (el.strokeWidth || 2) * 1.08) : (el.strokeWidth || 2);
    ctx.stroke();
    return;
  }
  drawVariableInk(ctx, pts, smoothInkWidths(inkWidths(pts, el.strokeWidth || 2, style)));
}

/** Draw a smoothed freehand path in short segments so each sample can own its width. */
function drawVariableInk(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], widths: readonly number[]) {
  if (pts.length < 2) return;
  if (pts.length === 2) {
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineWidth = widths[1] ?? widths[0] ?? 2; ctx.stroke();
    return;
  }
  let start = { x: pts[0].x, y: pts[0].y };
  for (let index = 1; index < pts.length; index++) {
    const point = pts[index];
    const last = index === pts.length - 1;
    const end = last
      ? point
      : { x: (point.x + pts[index + 1].x) / 2, y: (point.y + pts[index + 1].y) / 2 };
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    if (last) ctx.lineTo(end.x, end.y);
    else ctx.quadraticCurveTo(point.x, point.y, end.x, end.y);
    ctx.lineWidth = Math.max(0.5, widths[index] ?? widths[widths.length - 1] ?? 2);
    ctx.stroke();
    start = end;
  }
}


function drawStyledText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, formatting: TextFormatting & {text?:string; fontFamily?:FontFamily}, sourceOffset=0): number {
  if(text && formatting.textRanges?.length){
    const glyphs=Array.from(text);let index=sourceOffset;
    const parts=glyphs.map(char=>{const style=rangeStyleAt(formatting.textRanges,index);index+=char.length;return {char,style};});
    ctx.save();const align=ctx.textAlign;
    const measure=(part:typeof parts[number])=>{setFont(ctx,part.style.fontSize||size,part.style.fontFamily||formatting.fontFamily||"sans",(part.style.bold??formatting.bold)?700:500,part.style.italic??formatting.italic);return ctx.measureText(part.char).width;};
    const widths=parts.map(measure),baseline=parts.reduce((max,part)=>{measure(part);return Math.max(max,lineBoxMetrics(ctx,part.style.fontSize||size,LINE_HEIGHT).baseline);},0),width=widths.reduce((a,b)=>a+b,0);let left=align==="center"?x-width/2:align==="right"?x-width:x;ctx.textAlign="left";
    parts.forEach((part,i)=>{ctx.save();measure(part);if(part.style.color)ctx.fillStyle=part.style.color;drawStyledText(ctx,part.char,left,y+baseline-lineBoxMetrics(ctx,part.style.fontSize||size,LINE_HEIGHT).baseline,part.style.fontSize||size,{...formatting,...part.style,textRanges:undefined});ctx.restore();left+=widths[i];});ctx.restore();return y + baseline;
  }
  const baseline = y + lineBoxMetrics(ctx, size, LINE_HEIGHT).baseline;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text, x, baseline);
  ctx.restore();
  if (!text || (!formatting.underline && !formatting.strikethrough)) return baseline;
  const width = ctx.measureText(text).width;
  const left = ctx.textAlign === "center" ? x - width / 2 : ctx.textAlign === "right" ? x - width : x;
  ctx.save(); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = Math.max(1, size / 16); ctx.setLineDash([]);
  for (const offset of [formatting.underline ? size * 1.05 : null, formatting.strikethrough ? size * 0.55 : null]) {
    if (offset === null) continue;
    ctx.beginPath(); ctx.moveTo(left, y + offset); ctx.lineTo(left + width, y + offset); ctx.stroke();
  }
  ctx.restore();
  return baseline;
}

function drawText(ctx: CanvasRenderingContext2D, el: CanvasElement, codeScroll?: Point) {
  if (el.type !== "text") return;
  const isLight = isLightBackground({ fill: el.fill, fillStyle: el.fillStyle === "none" ? "solid" : el.fillStyle, fillOpacity: el.fillOpacity ?? 1 });
  if (el.attachment) {
    const x=el.x-16,y=el.y-16,w=el.width+32,h=el.height+32;
    ctx.save();ctx.fillStyle=el.fill;ctx.strokeStyle=isLight?"#d4d4d8":"#3f3f46";ctx.lineWidth=1;
    ctx.beginPath();ctx.roundRect(x,y,w,h,10);ctx.fill();ctx.stroke();
    ctx.strokeStyle=el.stroke;ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(x+20,y+20);ctx.lineTo(x+36,y+20);ctx.lineTo(x+44,y+28);ctx.lineTo(x+44,y+52);ctx.lineTo(x+20,y+52);ctx.closePath();ctx.stroke();
    ctx.textBaseline="top";ctx.textAlign="left";ctx.fillStyle=el.stroke;setFont(ctx,14,"sans",600);
    let name=el.attachment.name;while(name.length>1&&ctx.measureText(name).width>w-88)name=name.slice(0,-2)+"…";
    ctx.fillText(name,x+60,y+21);ctx.fillStyle=isLight?"#52525b":"#a1a1aa";setFont(ctx,11,"sans");
    ctx.fillText(`${el.attachment.name.split('.').pop()?.toUpperCase().slice(0,12)||'FILE'} · ${attachmentSize(el.attachment.size)}`,x+60,y+43);
    ctx.fillStyle=isLight?"#71717a":"#71717a";ctx.fillText("Local file · Select to download",x+20,y+h-27);ctx.restore();return;
  }
  el = cardBackground(el);
  if (el.isCodeCard) {
    const layout = layoutCodeText(ctx,el,setFont,isLight);
    const cardLight = isLightBackground({ fill: el.fill, fillStyle: "solid", fillOpacity: 1 });
    ctx.save(); ctx.fillStyle = cardLight ? "#ffffff" : "#10151e"; ctx.strokeStyle = cardLight ? "#d4d4d8" : "#334155"; ctx.lineWidth = 1;
    const build = () => ctx.roundRect(el.x - 16, el.y - 16, el.width + 32, el.height + 32, cardCornerRadius(el));
    drawBackgroundFill(ctx, el, build, { x: el.x - 16, y: el.y - 16, width: el.width + 32, height: el.height + 32 });
    ctx.beginPath(); build(); ctx.stroke();
    ctx.beginPath(); ctx.rect(el.x, el.y, el.width, el.height); ctx.clip();
    ctx.textBaseline = "alphabetic"; ctx.textAlign = "left"; ctx.fontKerning = "none";
    for(const line of layout.lines){
      const left=el.x-(codeScroll?.x||0)+(el.textAlign==='center'?(el.width-line.width)/2:el.textAlign==='right'?el.width-line.width:0);
      for(const glyph of line.glyphs){
        setFont(ctx,glyph.size,glyph.family,glyph.weight,glyph.italic);ctx.fillStyle=glyph.color||el.stroke;
        const y=el.y+line.y+line.baseline-(codeScroll?.y||0),x=left+glyph.x;
        ctx.fillText(glyph.text,x,y);
        ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=Math.max(1,glyph.size/16);
        for(const offset of [glyph.underline?glyph.size*.1:null,glyph.strikethrough?-glyph.size*.3:null])if(offset!==null){ctx.beginPath();ctx.moveTo(x,y+offset);ctx.lineTo(x+glyph.width,y+offset);ctx.stroke();}
      }
    }
    ctx.restore(); return;
  }
  const { x, y, text, fontSize, fontFamily, textAlign, stroke, fill } = el;
  const isDocCard = el.isDocCard || (fill && fill !== "transparent");

  const layout = layoutDocument(ctx, text, fontSize, fontFamily, el);

  // If this element is a Document Card or has a background fill, render a sleek card container
  if (isDocCard) {
    const pad = 16;
    const cardX = x - pad;
    const cardY = y - pad;
    const cardW = Math.max(el.width,24) + pad * 2;
    const cardH = Math.max(el.height,el.fontSize*LINE_HEIGHT) + pad * 2;
    ctx.save();
    ctx.shadowColor = isLight ? "rgba(0, 0, 0, 0.08)" : "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    const buildCard = () => { if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, cardCornerRadius(el)); else ctx.rect(cardX, cardY, cardW, cardH); };
    drawBackgroundFill(ctx, el, buildCard, { x: cardX, y: cardY, width: cardW, height: cardH });
    ctx.strokeStyle = isLight ? "#d4d4d8" : "#3f3f46";
    ctx.lineWidth = el.strokeWidth || 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, cardCornerRadius(el));
    else ctx.rect(cardX, cardY, cardW, cardH);
    ctx.shadowColor = "transparent";
    ctx.stroke();

    ctx.restore();
  }

  // Draw lines
  ctx.save();
  ctx.textBaseline = "top";

  for (const line of layout.lines) {
    ctx.textAlign = "left";
    const ly = y + line.yOffset;
    setFont(ctx, line.fontSize, fontFamily, line.fontWeight, line.isItalic);
    const color = stroke || (isLight ? "#1f2937" : "#FFFFFF");
    ctx.fillStyle = color;

    if (line.type === "divider") {
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = isLight ? "rgba(0, 0, 0, 0.12)" : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1;
      ctx.moveTo(x, ly + 8);
      ctx.lineTo(x + Math.max(el.width, layout.totalWidth, 120), ly + 8);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    if (line.type === "quote") {
      ctx.save();
      ctx.fillStyle = color;
      ctx.fillRect(x, ly, 3, line.lineHeight - 2);
      ctx.fillStyle = color;
      setFont(ctx, line.fontSize, fontFamily, line.fontWeight, true);
      drawStyledText(ctx, line.content, x + 14, ly + 1, line.fontSize, el, line.sourceOffset);
      ctx.restore();
      continue;
    }

    const indentX = x + line.indentLevel * 18;
    const listTextX = indentX + (line.listTextOffset ?? 0);

    if (line.type === "todo-unchecked" || line.type === "todo-checked") {
      const boxSize = CHECKBOX_SIZE;
      const boxY = ly + (line.lineHeight - boxSize) / 2;
      ctx.save();
      if (line.type === "todo-checked") {
        ctx.fillStyle = color;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(indentX, boxY, boxSize, boxSize, 3);
        else ctx.rect(indentX, boxY, boxSize, boxSize);
        ctx.fill();
        // Checkmark
        ctx.strokeStyle = isLightBackground({fill:color,fillStyle:"solid",fillOpacity:1}) ? "#000000" : "#FFFFFF";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(indentX + 3, boxY + 7);
        ctx.lineTo(indentX + 6, boxY + 10.5);
        ctx.lineTo(indentX + 11, boxY + 3.5);
        ctx.stroke();
      } else {
        ctx.fillStyle = isLightBackground({fill:color,fillStyle:"solid",fillOpacity:1}) ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.04)";
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(indentX, boxY, boxSize, boxSize, 3);
        else ctx.rect(indentX, boxY, boxSize, boxSize);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      // Text with optional strikethrough
      const textX = listTextX;
      drawStyledText(ctx, line.content, textX, ly, line.fontSize, line.isStrikethrough ? { ...el, strikethrough: true } : el, line.sourceOffset);
      continue;
    }

    if (line.type === "number") {
      const baseline = drawStyledText(ctx, line.content, listTextX, ly, line.fontSize, el, line.sourceOffset);
      ctx.save();
      setFont(ctx, listNumberFontSize(line.fontSize), fontFamily, 600);
      ctx.textAlign = "right";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(line.prefix || "1.", listTextX - LIST_MARKER_GAP, baseline);
      ctx.restore();
      continue;
    }

    if (line.type.startsWith("bullet-")) {
      const bx = indentX + 4;
      const by = ly + line.lineHeight / 2;
      ctx.save();
      ctx.strokeStyle = color;

      switch (line.type) {
        case "bullet-disc":
          ctx.beginPath();
          ctx.arc(bx, by, 3, 0, Math.PI * 2);
          ctx.fill();
          break;
        case "bullet-circle":
          ctx.beginPath();
          ctx.arc(bx, by, 3, 0, Math.PI * 2);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          break;
        case "bullet-square":
          ctx.fillRect(bx - 3, by - 3, 6, 6);
          break;
        case "bullet-diamond":
          ctx.beginPath();
          ctx.moveTo(bx, by - 4);
          ctx.lineTo(bx + 4, by);
          ctx.lineTo(bx, by + 4);
          ctx.lineTo(bx - 4, by);
          ctx.closePath();
          ctx.fill();
          break;
        case "bullet-dash":
          ctx.beginPath();
          ctx.moveTo(bx - 4, by);
          ctx.lineTo(bx + 4, by);
          ctx.lineWidth = 2;
          ctx.stroke();
          break;
        case "bullet-arrow":
          ctx.beginPath();
          ctx.moveTo(bx - 3, by - 4);
          ctx.lineTo(bx + 4, by);
          ctx.lineTo(bx - 3, by + 4);
          ctx.closePath();
          ctx.fill();
          break;
      }
      ctx.restore();

      drawStyledText(ctx, line.content, listTextX, ly, line.fontSize, el, line.sourceOffset);
      continue;
    }

    if (line.listTextOffset !== undefined) {
      drawStyledText(ctx, line.content, listTextX, ly, line.fontSize, line.isStrikethrough ? { ...el, strikethrough: true } : el, line.sourceOffset);
      continue;
    }

    // Normal line or Heading
    const anchorX = textAlign === "center" ? x + el.width / 2 : textAlign === "right" ? x + el.width : x + line.indentLevel * 18;
    ctx.textAlign = textAlign || "left";
    drawStyledText(ctx, line.content, anchorX, ly, line.fontSize, el, line.sourceOffset);
  }

  ctx.restore();
}

export function getCheckboxAtPoint(
  el: CanvasElement,
  pt: Point,
  ctx: CanvasRenderingContext2D | null = null
): { lineIndex: number; newChecked: boolean; newText: string } | null {
  if (el.type !== "text" || el.isCodeCard || el.attachment || !el.text.includes("[")) return null;
  ctx?.save();
  const layout = layoutDocument(ctx, el.text, el.fontSize, el.fontFamily, el);
  ctx?.restore();
  const tol = 6;
  const rawLines = el.text.split("\n");

  for (let i = 0; i < layout.lines.length; i++) {
    const line = layout.lines[i];
    if (line.type === "todo-unchecked" || line.type === "todo-checked") {
      const boxSize = CHECKBOX_SIZE;
      const boxX = el.x + line.indentLevel * 18;
      const boxY = el.y + line.yOffset + (line.lineHeight - boxSize) / 2;

      if (
        pt.x >= boxX - tol &&
        pt.x <= boxX + boxSize + tol &&
        pt.y >= boxY - tol &&
        pt.y <= boxY + boxSize + tol
      ) {
        const isChecked = line.type === "todo-checked";
        const sourceIndex=line.sourceLine??i;
        const currentLine = rawLines[sourceIndex];
        let toggledLine = currentLine;
        if (isChecked) {
          toggledLine = currentLine.replace(/\[[xX]\]/, "[ ]");
        } else {
          toggledLine = currentLine.replace(/\[\s*\]/, "[x]");
        }
        rawLines[sourceIndex] = toggledLine;
        return {
          lineIndex: sourceIndex,
          newChecked: !isChecked,
          newText: rawLines.join("\n"),
        };
      }
    }
  }
  return null;
}

function drawSticky(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "sticky") return;
  const { x, y, width, height, text, color, fontSize } = el;
  const r = cardCornerRadius(el);

  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.22)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  const background = el.fill !== "transparent" ? el.fill : color || "#FEF08A";
  drawBackgroundFill(ctx, { ...el, fill: background, fillStyle: background !== "transparent" && el.fillStyle === "none" ? "solid" : el.fillStyle }, () => { if (ctx.roundRect) ctx.roundRect(x, y, width, height, r); else ctx.rect(x, y, width, height); }, { x, y, width, height });
  ctx.restore();

  ctx.save();
  const size = fontSize || 14;
  setFont(ctx, size, el.fontFamily || "sans", el.bold ? 700 : 500, el.italic);
  ctx.fillStyle = el.stroke || "#1E293B";
  ctx.textBaseline = "top";
  ctx.textAlign = el.textAlign || "left";
  if (el.textRanges?.length) {
    const available = Math.max(20, width - 24);
    const family = el.fontFamily || "sans";
    const paragraphs = (text || "").split("\n");
    let offset = 0;
    let ly = y + 12;
    for (const para of paragraphs) {
      let piece = "";
      let pieceStart = offset;
      let pieceWidth = 0;
      let pieceMaxSize = size;
      const flush = () => {
        const lh = pieceMaxSize * LINE_HEIGHT;
        if (ly + lh <= y + height) {
          drawStyledText(ctx, piece, el.textAlign === "center" ? x + width / 2 : el.textAlign === "right" ? x + width - 12 : x + 12, ly, size, el, pieceStart);
        }
        ly += lh;
      };
      for (const char of para) {
        const st = rangeStyleAt(el.textRanges, offset);
        const charSize = st.fontSize || size;
        setFont(ctx, charSize, st.fontFamily || family, (st.bold ?? el.bold) ? 700 : 500, st.italic ?? el.italic);
        const w = ctx.measureText(char).width;
        if (piece && pieceWidth + w > available) {
          flush();
          piece = "";
          pieceStart = offset;
          pieceWidth = 0;
          pieceMaxSize = size;
        }
        piece += char;
        pieceWidth += w;
        pieceMaxSize = Math.max(pieceMaxSize, charSize);
        offset += char.length;
      }
      flush();
      offset += 1;
    }
    ctx.restore();
    return;
  }
  const lines = wrapText(ctx, text || "", Math.max(20, width - 24));
  const lineHeight = size * LINE_HEIGHT;
  let sourceOffset=0;
  lines.forEach((line, i) => {
    sourceOffset=text.indexOf(line,sourceOffset);
    const ly = y + 12 + i * lineHeight;
    if (ly + lineHeight <= y + height) drawStyledText(ctx, line, el.textAlign === "center" ? x + width / 2 : el.textAlign === "right" ? x + width - 12 : x + 12, ly, size, el, sourceOffset);
    sourceOffset+=line.length;
  });
  ctx.restore();
}

// --- Icons ---------------------------------------------------------------------

interface IconPart {
  path: Path2D;
  fill: string | null;
  stroke: string | null;
  lineWidth: number;
  cap: CanvasLineCap;
  join: CanvasLineJoin;
}

const iconCache = new Map<string, IconPart[]>();

function num(node: Element, name: string, fallback = 0): number {
  const v = parseFloat(node.getAttribute(name) ?? "");
  return isFinite(v) ? v : fallback;
}

function elementToPath(node: Element): Path2D | null {
  const p = new Path2D();
  switch (node.tagName) {
    case "path": {
      const d = node.getAttribute("d");
      return d ? new Path2D(d) : null;
    }
    case "circle":
      p.arc(num(node, "cx"), num(node, "cy"), num(node, "r"), 0, Math.PI * 2);
      return p;
    case "ellipse":
      p.ellipse(num(node, "cx"), num(node, "cy"), num(node, "rx"), num(node, "ry"), 0, 0, Math.PI * 2);
      return p;
    case "rect": {
      const x = num(node, "x");
      const y = num(node, "y");
      const w = num(node, "width");
      const h = num(node, "height");
      const rx = num(node, "rx");
      if (rx > 0 && typeof p.roundRect === "function") p.roundRect(x, y, w, h, rx);
      else p.rect(x, y, w, h);
      return p;
    }
    case "line":
      p.moveTo(num(node, "x1"), num(node, "y1"));
      p.lineTo(num(node, "x2"), num(node, "y2"));
      return p;
    case "polyline":
    case "polygon": {
      const nums = (node.getAttribute("points") || "")
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter((n) => isFinite(n));
      if (nums.length < 4) return null;
      p.moveTo(nums[0], nums[1]);
      for (let i = 2; i + 1 < nums.length; i += 2) p.lineTo(nums[i], nums[i + 1]);
      if (node.tagName === "polygon") p.closePath();
      return p;
    }
    default:
      return null;
  }
}

/**
 * Converts an icon's SVG markup into vector Path2D parts. Icons are drawn as
 * vectors, so they stay crisp at any zoom and every shape in the icon renders.
 */
function getIconParts(iconId: string, svgMarkup: string): IconPart[] {
  const cached = iconCache.get(iconId);
  if (cached) return cached;
  const parts: IconPart[] = [];
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(
      `<svg xmlns="http://www.w3.org/2000/svg">${svgMarkup}</svg>`,
      "image/svg+xml"
    );
    if (!doc.querySelector("parsererror")) {
      for (const node of Array.from(doc.documentElement.children)) {
        const path = elementToPath(node);
        if (!path) continue;
        const fill = node.getAttribute("fill") ?? "none";
        const stroke = node.getAttribute("stroke") ?? "none";
        parts.push({
          path,
          fill: fill === "none" ? null : fill,
          stroke: stroke === "none" ? null : stroke,
          lineWidth: num(node, "stroke-width", 1),
          cap: (node.getAttribute("stroke-linecap") as CanvasLineCap) || "butt",
          join: (node.getAttribute("stroke-linejoin") as CanvasLineJoin) || "miter",
        });
      }
    }
  }
  iconCache.set(iconId, parts);
  return parts;
}

/** Parses an SVG viewBox ("minX minY w h"); defaults to a 24-unit square. */
function parseViewBox(vb?: string): { minX: number; minY: number; size: number } {
  const n = (vb || "").trim().split(/[\s,]+/).map(Number);
  if (n.length === 4 && n.every((v) => isFinite(v)) && n[2] > 0) {
    return { minX: n[0], minY: n[1], size: Math.max(n[2], n[3]) };
  }
  return { minX: 0, minY: 0, size: 24 };
}

function drawIcon(ctx: CanvasRenderingContext2D, el: CanvasElement, onResourceLoad?: () => void) {
  if (el.type !== "icon") return;
  const { x, y, width, height, iconId } = el;
  const iconDef = getIconById(iconId);
  const color = el.iconColor || (iconDef ? iconDef.color : "#3B82F6");

  // Icon glyph: embedded markup (online icons) takes precedence over the bundled set.
  const markup = el.svgMarkup ?? iconDef?.svgPath;
  if (el.svgMarkup) {
    try {
      const image = getIconImage(el.svgMarkup, el.viewBox || "0 0 24 24", color, onResourceLoad);
      const size = Math.max(1, Math.min(width, height));
      if (image.ready) ctx.drawImage(image.image, x + (width - size) / 2, y + (height - size) / 2, size, size);
    } catch { /* Malformed imported artwork must not stop the rest of the board rendering. */ }
  } else if (markup) {
    const vb = parseViewBox(el.viewBox ?? iconDef?.viewBox);
    const size = Math.max(1, Math.min(width, height));
    const scale = size / vb.size;
    const ox = x + (width - size) / 2;
    const oy = y + (height - size) / 2;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.translate(-vb.minX, -vb.minY);
    for (const part of getIconParts(iconId, markup)) {
      if (part.fill) {
        ctx.fillStyle = part.fill === "currentColor" ? color : part.fill;
        ctx.fill(part.path);
      }
      if (part.stroke) {
        ctx.strokeStyle = part.stroke === "currentColor" ? color : part.stroke;
        ctx.lineWidth = part.lineWidth;
        ctx.lineCap = part.cap;
        ctx.lineJoin = part.join;
        ctx.stroke(part.path);
      }
    }
    ctx.restore();
  }


}

// --- Frames -------------------------------------------------------------------

function drawFrame(ctx: CanvasRenderingContext2D, el: CanvasElement) {
  if (el.type !== "frame") return;
  const { x, y, w, h } = normalizeRect(el);
  const color = el.stroke || ACCENT;

  ctx.save();
  drawBackgroundFill(ctx, el, () => { if (ctx.roundRect) ctx.roundRect(x, y, w, h, 14); else ctx.rect(x, y, w, h); }, { x, y, width: w, height: h });
  ctx.strokeStyle = color;
  ctx.lineWidth = el.strokeWidth || 1.5;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, 14);
  else ctx.rect(x, y, w, h);
  ctx.stroke();
  ctx.setLineDash([]);

  const title = el.title;
  if (title) {
    setFont(ctx, 12, "sans", 600);
    const tagW = ctx.measureText(title).width + 16;
    const tagH = 22;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x + 12, y - tagH / 2, tagW, tagH, 6);
    else ctx.rect(x + 12, y - tagH / 2, tagW, tagH);
    ctx.fill();
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(title, x + 12 + tagW / 2, y + 0.5);
  }
  ctx.restore();
}

// --- Selection & overlays --------------------------------------------------------

/** Keep the draggable bend diamond clear of the label's text plate. */
export function getBendHandle(el: ArrowElement | import("./types").LineElement, zoom = 1, scene: CanvasElement[] = [], context?: CanvasRenderingContext2D): Point & {labelTop?: number} {
  const info = el.type === "arrow" ? computeArrowPath(el, scene) : computeLinePath(el);
  if (el.type === "arrow" && el.label) {
    const label = arrowLabelLayout(el.label, info.labelPt, context);
    return { x: info.midPt.x, y: label.bounds.minY - 12 / Math.max(.01, zoom), labelTop: label.bounds.minY };
  }
  return info.midPt;
}

export function drawSelection(ctx: CanvasRenderingContext2D, el: CanvasElement, zoom: number, scene: CanvasElement[] = [], lightCanvas = false) {
  const z = zoom || 1;
  ctx.save();
  ctx.setLineDash([]);
  ctx.strokeStyle = uiAccent(lightCanvas);
  ctx.fillStyle = uiFill(lightCanvas);
  ctx.lineWidth = 1.5 / z;

  if (el.type === "arrow" || el.type === "line") {
    const r = 5 / z;
    const endpoints = [
      { x: el.startX, y: el.startY, bound: !!el.startBinding },
      { x: el.endX, y: el.endY, bound: !!el.endBinding },
    ];
    for (const p of endpoints) {
      ctx.fillStyle = p.bound ? uiAccent(lightCanvas) : uiFill(lightCanvas);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    {
      ctx.fillStyle = uiFill(lightCanvas);
      const mid = getBendHandle(el, z, scene, ctx);
      const d = 4.5 / z;
      if (mid.labelTop !== undefined) {
        ctx.beginPath(); ctx.moveTo(mid.x, mid.y + d); ctx.lineTo(mid.x, mid.labelTop - 1 / z); ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(mid.x, mid.y - d);
      ctx.lineTo(mid.x + d, mid.y);
      ctx.lineTo(mid.x, mid.y + d);
      ctx.lineTo(mid.x - d, mid.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  } else {
    const b = getElementBounds(el);
    const pad = getSelectionPadding(el, z);
    drawBoundsOutline(ctx, b, z, pad, false, lightCanvas, selectionCornerRadius(el, z));
    drawResizeHandles(ctx, b, z, hasSideResizeHandles(el), pad, lightCanvas);
  }
  ctx.restore();
}

export function drawBoundsOutline(ctx: CanvasRenderingContext2D, b: Bounds, zoom: number, pad = 0, dashed = true, lightCanvas = false, radius = 0) {
  ctx.save();
  ctx.strokeStyle = uiAccent(lightCanvas);
  ctx.lineWidth = 1.2 / zoom;
  ctx.setLineDash(dashed ? [5 / zoom, 4 / zoom] : []);
  if(radius && ctx.roundRect){
    ctx.beginPath();ctx.roundRect(b.minX-pad,b.minY-pad,b.maxX-b.minX+pad*2,b.maxY-b.minY+pad*2,radius);ctx.stroke();
  }else ctx.strokeRect(b.minX - pad, b.minY - pad, b.maxX - b.minX + pad * 2, b.maxY - b.minY + pad * 2);
  ctx.restore();
}

export type ResizeHandle = "nw" | "ne" | "se" | "sw" | "n" | "e" | "s" | "w";

/** Code cards resize freely on each axis; their connectors sit outside the border. */
export function hasSideResizeHandles(el: CanvasElement): boolean {
  return el.type === "frame" || el.type === "text" && !!el.isCodeCard;
}

/** Shared positions for painting and hit testing. */
export function getResizeHandles(b: Bounds, zoom: number, includeSides = false, pad = 0): { handle: ResizeHandle; x: number; y: number }[] {
  const x0 = b.minX - pad, x1 = b.maxX + pad;
  const y0 = b.minY - pad, y1 = b.maxY + pad;
  const corners: { handle: ResizeHandle; x: number; y: number }[] = [
    { handle: "nw", x: x0, y: y0 }, { handle: "ne", x: x1, y: y0 },
    { handle: "se", x: x1, y: y1 }, { handle: "sw", x: x0, y: y1 },
  ];
  // Frames and code cards expose explicit side handles in addition to corners.
  if (includeSides) corners.push(
    { handle: "n", x: (x0 + x1) / 2, y: y0 }, { handle: "e", x: x1, y: (y0 + y1) / 2 },
    { handle: "s", x: (x0 + x1) / 2, y: y1 }, { handle: "w", x: x0, y: (y0 + y1) / 2 },
  );
  return corners;
}

export function drawResizeHandles(ctx: CanvasRenderingContext2D, b: Bounds, zoom: number, includeSides = false, pad = 0, lightCanvas = false) {
  const s = 8 / zoom;
  const pts = getResizeHandles(b, zoom, includeSides, pad);
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = uiFill(lightCanvas);
  ctx.strokeStyle = uiAccent(lightCanvas);
  ctx.lineWidth = 1.5 / zoom;
  for (const p of pts) {
    ctx.beginPath();
    ctx.rect(p.x - s / 2, p.y - s / 2, s, s);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Larger controls sit outside selection borders, separate from move/resize targets. */
export function getConnectorHandles(el: CanvasElement, zoom = 1) {
  const offset = 22 / zoom;
  return getElementAnchors(el).map(port => ({ ...port, portX: port.x, portY: port.y,
    x: port.x + (port.anchor === "left" ? -offset : port.anchor === "right" ? offset : 0),
    y: port.y + (port.anchor === "top" ? -offset : port.anchor === "bottom" ? offset : 0) }));
}
export function drawConnectorHandles(
  ctx: CanvasRenderingContext2D,
  el: CanvasElement,
  zoom: number,
  active?: AnchorPosition,
  lightCanvas = false
) {
  ctx.save();
  ctx.setLineDash([]);
  const handles = getConnectorHandles(el, zoom);
  for (const handle of handles) {
    const isHovered = active === handle.anchor;
    // Connecting line from edge port to handle
    ctx.beginPath();
    ctx.moveTo(handle.portX, handle.portY);
    ctx.lineTo(handle.x, handle.y);
    ctx.strokeStyle = isHovered ? uiAccent(lightCanvas) : (lightCanvas ? "rgba(0, 0, 0, 0.35)" : "rgba(255, 255, 255, 0.35)");
    ctx.lineWidth = (isHovered ? 1.5 : 1) / zoom;
    ctx.stroke();

    // Circle background and border
    ctx.beginPath();
    ctx.arc(handle.x, handle.y, 8 / zoom, 0, Math.PI * 2);
    if (isHovered) {
      ctx.fillStyle = uiAccent(lightCanvas);
      ctx.strokeStyle = uiAccent(lightCanvas);
      ctx.lineWidth = 1.5 / zoom;
    } else {
      ctx.fillStyle = lightCanvas ? "rgba(255, 255, 255, 0.9)" : "rgba(0, 0, 0, 0.85)";
      ctx.strokeStyle = lightCanvas ? "rgba(0, 0, 0, 0.45)" : "rgba(255, 255, 255, 0.45)";
      ctx.lineWidth = 1.2 / zoom;
    }
    ctx.fill();
    ctx.stroke();

    // Plus (+) sign inside circle
    const plusColor = isHovered ? uiOnAccent(lightCanvas) : (lightCanvas ? "rgba(0, 0, 0, 0.65)" : "rgba(255, 255, 255, 0.7)");
    ctx.strokeStyle = plusColor;
    ctx.lineWidth = 1.5 / zoom;
    ctx.beginPath();
    ctx.moveTo(handle.x - 3.5 / zoom, handle.y);
    ctx.lineTo(handle.x + 3.5 / zoom, handle.y);
    ctx.moveTo(handle.x, handle.y - 3.5 / zoom);
    ctx.lineTo(handle.x, handle.y + 3.5 / zoom);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawElementAnchors(
  ctx: CanvasRenderingContext2D,
  anchors: { anchor: AnchorPosition; x: number; y: number }[],
  snappedAnchor: AnchorPosition | null | undefined,
  zoom = 1,
  lightCanvas = false
) {
  ctx.save();
  for (const a of anchors) {
    const snapped = snappedAnchor === a.anchor;
    const r = (snapped ? 6 : 4.5) / zoom;
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
    ctx.fillStyle = snapped ? uiAccent(lightCanvas) : uiFill(lightCanvas);
    ctx.fill();
    ctx.strokeStyle = uiAccent(lightCanvas);
    ctx.lineWidth = (snapped ? 2 : 1.5) / zoom;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawMarquee(ctx: CanvasRenderingContext2D, b: Bounds, zoom: number, lightCanvas = false) {
  ctx.save();
  ctx.fillStyle = lightCanvas ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.08)";
  ctx.strokeStyle = uiAccent(lightCanvas);
  ctx.lineWidth = 1 / zoom;
  ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
  ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
  ctx.restore();
}
