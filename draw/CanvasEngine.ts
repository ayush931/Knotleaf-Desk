import { layoutCodeText } from './codeText';
import { selectionCornerRadius } from "./renderer";
import { clearRangeOverrides, editRanges } from "./textRanges";
import { arrangementDeltas, type Arrangement } from "./arrangement";
import { canvasBackground, setCanvasUiPalette, type CanvasUiPalette } from "./canvasAppearance";
import { stepCanvasFontSize, textSizeShortcut } from "@/lib/textShortcuts";
import { capturePointer, isContextPointer, releasePointer } from "@/lib/pointerInput";
import { CODE_CARD_FILL, DOCUMENT_CARD_FILL, MIN_CODE_WIDTH, MIN_CODE_HEIGHT } from "./cardAppearance";
import { sceneFontFamilies } from "./fonts";
import { HIGHLIGHTER_LIFETIME, HIGHLIGHTER_LIMIT, liveHighlights, type HighlightPoint } from "./highlighter";
import { smoothPressure, velocityPressure } from "./ink";
import { isLocalAsset } from "@/lib/localAssets.mjs";
import { DEFAULT_BACKGROUND, normalizeBackground, isLightBackground } from "@/lib/background.mjs";
import { drawCanvasBackground, drawBackgroundFill } from "./backgroundFill";
import { isValidAttachment } from "@/lib/attachments.mjs";
import type { PreparedAsset } from "@/lib/assetUpload";
import { isEmbeddedImage } from "./imageResource";
import {
  CanvasElement,
  ArrowElement,
  LineElement,
  TextElement,
  StickyElement,
  Tool,
  Theme,
  GridType,
  Point,
  ElementStyleProps,
  InlineTextState,
  AnchorPosition,
  DEFAULT_STYLE,
  FontFamily,
  TextFormatting,
} from "./types";
import {
  Bounds,
  ACCENT,
  uiAccent,
  computeArrowPath, getBendHandle, arrowLabelLayout, arrowLabelColors, ARROW_LABEL_FONT_SIZE, ARROW_LABEL_LINE_HEIGHT,
  computeLinePath,
  drawBoundsOutline,
  drawElement,
  drawElementAnchors,
  getConnectorHandles,
  drawConnectorHandles,
  drawGrid,
  drawMarquee,
  loadCanvasFonts,
  getElementAnchors,
  getElementBounds,
  getResizeHandles,
  hasSideResizeHandles,
  getSelectionPadding,
  SELECTION_PADDING,
  measureTextBlock,
  layoutDocument, LIST_INDENT,
  normalizeRect,
  unionBounds,
  setFont,
  getCheckboxAtPoint,
  wrapText,
} from "./renderer";
import { smartGuides, drawSmartGuides, type Guide } from "./smartGuides";
import { getIconById } from "./iconsData";

type Handle =
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w"
  | "start"
  | "end"
  | "mid";

const SNAP_GRID = 20;
const MIN_SIZE = 4;
const HISTORY_LIMIT = 100;
const MAX_VIEWPORT_BITMAP_SIDE = 4096;
const EDGE_PAN_INSET = 24;
const EDGE_PAN_SPEED = 520;

const HANDLE_CURSOR: Record<Handle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  start: "crosshair",
  end: "crosshair",
  mid: "move",
};

type Gesture =
  | { kind: "text-box"; origin: Point; current: Point }
  | { kind: "highlight" }
  | { kind: "pan"; last: Point }
  | { kind: "erase"; erased: boolean; last: Point }
  | {
      kind: "move";
      origin: Point;
      snapshots: Map<string, CanvasElement>;
      moved: boolean;
      /** Element to select alone if the pointer is released without dragging. */
      soloId: string | null;
      duplicate: boolean;
      duplicated: boolean;
      originalSelection: Set<string>;
    }
  | { kind: "resize"; handle: Handle; origin: Point; moved?: boolean; snapshot: CanvasElement }
  | { kind: "endpoint"; handle: Handle; origin: Point; moved?: boolean; snapshot: ArrowElement | LineElement }
  | { kind: "marquee"; start: Point; base: Set<string> }
  /** clickMode: released without dragging, so the draft follows the pointer until the next click. */
  /** startShapeId: arrow started inside a shape; its start anchor follows the free end. */
  /** connectorHandle: set when dragging or clicking an outside + connector button. */
  | { kind: "draft"; origin: Point; downClient?: Point; dragged?: boolean; clickMode?: boolean; startShapeId?: string; connectorHandle?: { elementId: string; anchor: AnchorPosition } };

interface Anchor {
  anchor: AnchorPosition;
  x: number;
  y: number;
}

function newId(): string {
  return Math.random().toString(36).substring(2, 10) + Date.now().toString(36).slice(-3);
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Recomputes the bounding box fields that other code reads from a line-like element. */
function syncLineBox<T extends ArrowElement | LineElement>(el: T): T {
  return {
    ...el,
    x: Math.min(el.startX, el.endX),
    y: Math.min(el.startY, el.endY),
    width: Math.abs(el.endX - el.startX),
    height: Math.abs(el.endY - el.startY),
  };
}

function translateElement(snap: CanvasElement, dx: number, dy: number, movedIds: Set<string>): CanvasElement {
  if (snap.type === "arrow" || snap.type === "line") {
    const moveStart = !snap.startBinding || movedIds.has(snap.startBinding.elementId);
    const moveEnd = !snap.endBinding || movedIds.has(snap.endBinding.elementId);
    const next = {
      ...snap,
      startX: snap.startX + (moveStart ? dx : 0),
      startY: snap.startY + (moveStart ? dy : 0),
      endX: snap.endX + (moveEnd ? dx : 0),
      endY: snap.endY + (moveEnd ? dy : 0),
    } as ArrowElement | LineElement;
    return syncLineBox(next);
  }
  if (snap.type === "pencil") {
    const points = snap.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
    return { ...snap, points, x: snap.x + dx, y: snap.y + dy };
  }
  return { ...snap, x: snap.x + dx, y: snap.y + dy };
}

/** Moves connector endpoints onto the current ports of any bound element that changed. */
function resolveBindings(list: CanvasElement[], changed: Set<string>): CanvasElement[] {
  if (changed.size === 0) return list;
  changed = new Set(changed);
  let byId = new Map(list.map((el) => [el.id, el]));
  list = list.map(el => {
    if (el.type !== "text" || !el.containerId || !el.containerOffset) return el;
    const parent = byId.get(el.containerId);
    if (!parent) { const detached = { ...el }; delete detached.containerId; delete detached.containerOffset; return detached; }
    const box = normalizeRect(parent);
    if (changed.has(parent.id) && !changed.has(el.id)) {
      changed.add(el.id);
      return { ...el, x: box.x + el.containerOffset.x * box.w, y: box.y + el.containerOffset.y * box.h };
    }
    if (changed.has(el.id)) {
      if (el.x < box.x || el.x > box.x + box.w || el.y < box.y || el.y > box.y + box.h) { const detached = { ...el }; delete detached.containerId; delete detached.containerOffset; return detached; }
      return { ...el, containerOffset: { x: (el.x - box.x) / Math.max(1, box.w), y: (el.y - box.y) / Math.max(1, box.h) } };
    }
    return el;
  });
  byId = new Map(list.map(el => [el.id, el]));
  const portOf = (elementId: string, anchor: AnchorPosition): Point | null => {
    const target = byId.get(elementId);
    if (!target) return null;
    const port = getElementAnchors(target).find((a) => a.anchor === anchor);
    return port ? { x: port.x, y: port.y } : null;
  };
  return list.map((el) => {
    if (el.type !== "arrow" && el.type !== "line") return el;
    let next: ArrowElement | LineElement = el;
    let touched = false;
    if (next.startBinding && changed.has(next.startBinding.elementId)) {
      const p = portOf(next.startBinding.elementId, next.startBinding.anchor);
      if (p) {
        next = { ...next, startX: p.x, startY: p.y };
        touched = true;
      }
    }
    if (next.endBinding && changed.has(next.endBinding.elementId)) {
      const p = portOf(next.endBinding.elementId, next.endBinding.anchor);
      if (p) {
        next = { ...next, endX: p.x, endY: p.y };
        touched = true;
      }
    }
    return touched ? syncLineBox({ ...next, bendOffset: (next.routing || (next as ArrowElement).elbow) === "straight" ? 0 : (next.type === "line" || (next.routing || (next as ArrowElement).elbow) === "curved" ? next.bendOffset : undefined) }) : el;
  });
}

/** Reconcile older text bindings with the outside ports without moving content. */
function alignTextPorts(elements: CanvasElement[]): CanvasElement[] {
  const texts = new Map(elements.filter(el => el.type === "text").map(el => [el.id, getElementAnchors(el)]));
  return elements.map(el => {
    if (el.type !== "arrow" && el.type !== "line") return el;
    const start = el.startBinding && texts.get(el.startBinding.elementId)?.find(port => port.anchor === el.startBinding!.anchor);
    const end = el.endBinding && texts.get(el.endBinding.elementId)?.find(port => port.anchor === el.endBinding!.anchor);
    if ((!start || start.x === el.startX && start.y === el.startY) && (!end || end.x === el.endX && end.y === el.endY)) return el;
    return syncLineBox({ ...el, ...(start ? { startX: start.x, startY: start.y } : {}), ...(end ? { endX: end.x, endY: end.y } : {}) });
  });
}

/** Drops bindings that point at elements which no longer exist. */
function pruneBindings(list: CanvasElement[]): CanvasElement[] {
  const ids = new Set(list.map((el) => el.id));
  return list.map((el) => {
    if (el.type === "text" && el.containerId && !ids.has(el.containerId)) { const detached = { ...el }; delete detached.containerId; delete detached.containerOffset; return detached; }
    if (el.type !== "arrow" && el.type !== "line") return el;
    const startGone = !!el.startBinding && !ids.has(el.startBinding.elementId);
    const endGone = !!el.endBinding && !ids.has(el.endBinding.elementId);
    if (!startGone && !endGone) return el;
    return {
      ...el,
      startBinding: startGone ? undefined : el.startBinding,
      endBinding: endGone ? undefined : el.endBinding,
    };
  });
}


/** Freehand tools where double taps are ink, not commands. */
const WRITING_TOOLS: ReadonlySet<string> = new Set(["pencil", "highlighter", "eraser"]);
export class CanvasEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cssWidth = 0;
  private cssHeight = 0;
  private pixelRatioQuery?: MediaQueryList;
  private destroyed = false;
  private readOnly = false;
  private keyboardEnabled = true;
  public setKeyboardEnabled(value: boolean) { this.keyboardEnabled = value; }
  private pencilDotsEnabled = false;
  public setPencilDotsEnabled(value: boolean) { this.pencilDotsEnabled = value; }
  private presentationFrameId: string | null = null;

  private elements: CanvasElement[] = [];
  private committedElements: CanvasElement[] = [];
  private collaborators: { name: string; color: string; cursor?: Point }[] = [];
  private highlights: HighlightPoint[] = [];
  private remoteHighlights = new Map<number, HighlightPoint[]>();
  private highlightTimer?: ReturnType<typeof setTimeout>;
  public onHighlightChange?: (points: HighlightPoint[]) => void;
  public setHighlights(id: number, points: HighlightPoint[]) {
    this.remoteHighlights.set(id, points); this.requestRender();
  }
  private addHighlight(point: Point, start = false) {
    const now = Date.now(), last = this.highlights.at(-1);
    if (!start && last && now - last.at < 8) return;
    this.highlights = liveHighlights(this.highlights, now);
    this.highlights.push({ ...point, at: now, start });
    this.highlights = this.highlights.slice(-HIGHLIGHTER_LIMIT);
    this.onHighlightChange?.(this.highlights); this.requestRender();
  }
  private drawHighlights(ctx: CanvasRenderingContext2D) {
    const now = Date.now(); this.highlights = liveHighlights(this.highlights, now);
    for (const [id, points] of this.remoteHighlights) {
      const live = liveHighlights(points, now);
      if (live.length) this.remoteHighlights.set(id, live); else this.remoteHighlights.delete(id);
    }
    ctx.save(); ctx.strokeStyle = "#ef4444"; ctx.fillStyle = "#ef4444";
    ctx.lineWidth = 4 / this.zoom; ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const points of [this.highlights, ...this.remoteHighlights.values()]) {
      for (let i = 0; i < points.length; i++) {
        const p = points[i], previous = points[i - 1];
        ctx.globalAlpha = Math.min(1, (HIGHLIGHTER_LIFETIME - now + p.at) / 50);
        ctx.beginPath();
        if (previous && !p.start) { ctx.moveTo(previous.x, previous.y); ctx.lineTo(p.x, p.y); ctx.stroke(); }
        else { ctx.arc(p.x, p.y, 2 / this.zoom, 0, Math.PI * 2); ctx.fill(); }
      }
    }
    ctx.restore();
    if ((this.highlights.length || this.remoteHighlights.size) && !this.highlightTimer) {
      this.highlightTimer = setTimeout(() => { this.highlightTimer = undefined; this.requestRender(); }, 33);
    }
  }
  private eraserSize = 24;
  private eraserMode: "all" | "drawings" | "objects" = "all";
  private eraserPointer: Point | null = null;
  public collaborativeLocalHistory?: { state: () => { undo: number; redo: number }; stop: () => void; clearRedo: () => void };
  private localAssetUndo: { before: string; after: string; depth: number; shared: boolean }[] = [];
  private localAssetRedo: { before: string; after: string; depth: number; shared: boolean }[] = [];
  public hasLocalAssetUndo() { return this.localAssetUndo.length > 0; }
  public hasLocalAssetRedo() { return this.localAssetRedo.length > 0; }
  public setEraserOptions(size: number, mode: "all" | "drawings" | "objects") {
    if (!Number.isFinite(size) || size <= 0) return;
    this.eraserSize = size; this.eraserMode = mode; this.requestRender();
  }
  public collaborativeUndo?: () => void;
  public collaborativeRedo?: () => void;
  public onCursorChange?: (point: Point) => void;
  private selectedIds = new Set<string>();
  private tool: Tool = "select";
  private theme: Theme = "dark";
  private gridType: GridType = "dot";
  private snapToGrid = false;
  private editingId: string | null = null;
  private editingCardHeight = 0;

  /** Grow the painted background with the draft without persisting intermediate edits. */
  public setEditingCardHeight(height: number) {
    if (height === this.editingCardHeight) return;
    this.editingCardHeight = height;
    this.requestRender();
  }

  // Viewport
  private zoom = 1;
  private pan: Point = { x: 0, y: 0 };

  // Interaction
  private gesture: Gesture | null = null;
  private activePointerId: number | null = null;
  private pinchScale: number | null = null;
  private lastPointerClient: Point | null = null;
  private edgePanFrame: number | null = null;
  private edgePanPointer: PointerEvent | null = null;
  private edgePanTime: number | null = null;
  private lastPointerPt: Point | null = null;
  private draft: CanvasElement | null = null;
  /** Last freehand sample used to infer pressure from pointer speed. */
  private inkTip: { x: number; y: number; time: number; pressure: number } | null = null;
  private marqueeRect: Bounds | null = null;
  private hoveredAnchors: Anchor[] = [];
  private snapTarget: { anchor: AnchorPosition } | null = null;
  private spaceDown = false;
  private shiftDown = false;
  private altDown = false;
  private background = { ...DEFAULT_BACKGROUND };
  private guides: Guide[] = [];

  // Animation & render scheduling
  private flowOffset = 0;
  private animFrameId: number | null = null;
  private renderingActive = true;
  private renderQueued = false;
  private requestedFonts = new Set<FontFamily>();

  // History & clipboard
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private clipboard: CanvasElement[] = [];
  private pasteCount = 0;

  /** Style applied to newly created elements. */
  public currentStyle: ElementStyleProps = { ...DEFAULT_STYLE };

  public setStyle(style: Partial<ElementStyleProps>) {
    this.currentStyle = { ...this.currentStyle, ...style };
    this.onStyleChange?.({ ...this.currentStyle });
  }

  // Callbacks
  public onChange?: (elements: CanvasElement[]) => void;
  public onSelectionChange?: (selected: CanvasElement[]) => void;
  public onOpenIconPicker?: () => void;
  public onViewportChange?: (view: { zoom: number; pan: Point }) => void;
  public onEditCode?: (id: string) => void;
  public onBeforeCreate?: () => void;
  public onStartInlineText?: (state: InlineTextState) => void;
  public onPickColor?: (color: string) => void;
  public onZoomChange?: (zoom: number) => void;
  public onStyleChange?: (style: ElementStyleProps) => void;
  public onToolChange?: (tool: Tool) => void;
  public onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;

  constructor(
    canvas: HTMLCanvasElement,
    initialElements: CanvasElement[] = [],
    initialTheme: Theme = "dark",
    initialGrid: GridType = "dot",
    initialBackground?: unknown
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context is not available");
    this.ctx = ctx;
    this.elements = alignTextPorts([...initialElements]);
    this.committedElements = [...this.elements];
    this.theme = initialTheme;
    this.gridType = initialGrid;
    if (initialBackground) this.background = normalizeBackground(initialBackground);
    this.undoStack = [JSON.stringify(this.elements)];

    this.attachEventListeners();
    this.resize(canvas.clientWidth, canvas.clientHeight);
    this.watchPixelRatio();

    this.prepareFonts();
  }

  // --- Configuration -----------------------------------------------------------

  public setTool(tool: Tool) {
    if (this.gesture) this.cancelGesture();
    this.tool = tool;
    this.inkTip = null;
    if (tool !== "select") {
      this.selectedIds.clear();
      this.emitSelection();
    }
    this.updateCursor();
    this.emitTool();
    this.requestRender();
  }

  public setBackground(value: unknown) { this.background = normalizeBackground(value); this.requestRender(); }

  public setRenderingActive(active: boolean) {
    this.renderingActive = active;
    if (!active) this.stopEdgePan();
    if (!active && this.animFrameId !== null) { cancelAnimationFrame(this.animFrameId); this.animFrameId = null; }
    if (active) this.requestRender();
  }

  public getTool(): Tool {
    return this.tool;
  }

  public setTheme(theme: Theme) {
    this.theme = theme;
    this.requestRender();
  }

  /** Outline and handle colours follow the active workspace theme, not plain black or white. */
  public setUiPalette(palette: CanvasUiPalette) {
    setCanvasUiPalette(palette);
    this.requestRender();
  }

  public setGridType(grid: GridType) {
    this.gridType = grid;
    this.requestRender();
  }

  public setSnapToGrid(snap: boolean) {
    this.snapToGrid = snap;
  }

  /** Sizes the canvas to its CSS box, backed by device pixels so it stays sharp on HiDPI screens. */
  public resize(width: number, height: number) {
    this.cssWidth = Math.max(1, Math.floor(width));
    this.cssHeight = Math.max(1, Math.floor(height));
    this.render();
  }

  private syncViewportBitmap() {
    // Keep the visible CSS area intact on displays that would exceed the bitmap budget.
    const density = Math.min(window.devicePixelRatio || 1, MAX_VIEWPORT_BITMAP_SIDE / Math.max(this.cssWidth, this.cssHeight));
    const bitmapWidth = Math.max(1, Math.round(this.cssWidth * density));
    const bitmapHeight = Math.max(1, Math.round(this.cssHeight * density));
    if (this.canvas.width !== bitmapWidth) this.canvas.width = bitmapWidth;
    if (this.canvas.height !== bitmapHeight) this.canvas.height = bitmapHeight;
  }

  private watchPixelRatio() {
    this.pixelRatioQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.pixelRatioQuery?.addEventListener?.("change", this.onPixelRatioChange, { once: true });
  }

  private onPixelRatioChange = () => {
    this.render();
    this.watchPixelRatio();
  };

  // --- Viewport -----------------------------------------------------------------

  public setZoom(zoom: number, center?: Point) {
    const next = Math.max(0.1, Math.min(zoom, 4));
    const c = center ?? { x: this.cssWidth / 2, y: this.cssHeight / 2 };
    const ratio = next / this.zoom;
    this.pan = {
      x: c.x - (c.x - this.pan.x) * ratio,
      y: c.y - (c.y - this.pan.y) * ratio,
    };
    this.zoom = next;
    this.onZoomChange?.(this.zoom);
    this.requestRender();
  }

  public getViewport() { return { zoom: this.zoom, pan: { ...this.pan } }; }
  public panByScreen(dx: number, dy: number) {
    if (!dx && !dy) return;
    this.pan = { x: this.pan.x + dx, y: this.pan.y + dy };
    this.requestRender();
  }
  /** Centre the viewport on a canvas-space point, used by the minimap and quick navigation. */
  public centerOn(point: Point) {
    this.pan = { x: this.cssWidth / 2 - point.x * this.zoom, y: this.cssHeight / 2 - point.y * this.zoom };
    this.onViewportChange?.(this.getViewport());
    this.requestRender();
  }
  public restoreViewport(view: { zoom: number; pan: Point }) {
    this.zoom = Math.max(0.1, Math.min(4, view.zoom)); this.pan = { ...view.pan };
    this.onZoomChange?.(this.zoom); this.requestRender();
  }
  public setReadOnly(value: boolean) { this.cancelGesture(); this.readOnly = value; this.selectedIds.clear(); this.emitSelection(); this.updateCursor(); }
  public setPresentationFrame(id: string | null) {
    const frame = this.elements.find(el => el.id === id && el.type === "frame");
    this.presentationFrameId = frame?.id ?? null;
    if (frame) this.focusElements([frame.id], false, { left: 24, right: 24, top: 24, bottom: 88 });
    else this.requestRender();
  }
  public focusElements(ids: string[], select = true, insets = { left: 48, right: 48, top: 60, bottom: 60 }) {
    const elements = this.elements.filter(el => ids.includes(el.id));
    const bounds = unionBounds(elements.map(el => getElementBounds(el, this.elements))); if (!bounds) return;
    const width = Math.max(1, bounds.maxX - bounds.minX), height = Math.max(1, bounds.maxY - bounds.minY);
    const availableWidth = Math.max(1, this.cssWidth - insets.left - insets.right), availableHeight = Math.max(1, this.cssHeight - insets.top - insets.bottom);
    this.zoom = Math.max(this.presentationFrameId ? Number.EPSILON : 0.1, Math.min(this.presentationFrameId ? 4 : 2, availableWidth / width, availableHeight / height));
    this.pan = { x: insets.left + availableWidth / 2 - (bounds.minX + bounds.maxX) / 2 * this.zoom, y: insets.top + availableHeight / 2 - (bounds.minY + bounds.maxY) / 2 * this.zoom };
    if (select) { this.cancelGesture(); this.tool = "select"; this.emitTool(); this.selectedIds = new Set(elements.map(el => el.id)); this.emitSelection(); this.updateCursor(); }
    this.onZoomChange?.(this.zoom); this.requestRender();
  }

  public fitToSelection() {
    if (this.selectedIds.size) this.focusElements([...this.withContainedText(this.selectedIds)], false);
  }

  public getZoom(): number {
    return this.zoom;
  }

  public zoomIn() {
    this.setZoom(this.zoom * 1.2);
  }

  public zoomOut() {
    this.setZoom(this.zoom / 1.2);
  }

  public resetZoom() {
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.onZoomChange?.(this.zoom);
    this.requestRender();
  }

  public fitToContent() {
    const bounds = unionBounds(this.elements.map(el => getElementBounds(el, this.elements)));
    if (!bounds) {
      this.resetZoom();
      return;
    }
    const padding = 80;
    const contentW = Math.max(1, bounds.maxX - bounds.minX);
    const contentH = Math.max(1, bounds.maxY - bounds.minY);
    const fit = Math.min(
      (this.cssWidth - padding * 2) / contentW,
      (this.cssHeight - padding * 2) / contentH,
      1.5
    );
    this.zoom = Math.max(0.1, Math.min(4, fit));
    this.pan = {
      x: this.cssWidth / 2 - ((bounds.minX + bounds.maxX) / 2) * this.zoom,
      y: this.cssHeight / 2 - ((bounds.minY + bounds.maxY) / 2) * this.zoom,
    };
    this.onZoomChange?.(this.zoom);
    this.requestRender();
  }

  public screenToCanvas(sx: number, sy: number): Point {
    return { x: (sx - this.pan.x) / this.zoom, y: (sy - this.pan.y) / this.zoom };
  }

  public canvasToScreen(cx: number, cy: number): Point {
    return { x: cx * this.zoom + this.pan.x, y: cy * this.zoom + this.pan.y };
  }

  // --- Elements & selection ------------------------------------------------------

  /**
   * Replaces the board content. `recordHistory` true is a user edit (undoable and
   * persisted). False is a board load, which clears the undo history.
   */
  public setElements(elements: CanvasElement[], recordHistory = true) {
    this.elements = alignTextPorts([...elements]);
    this.selectedIds = new Set([...this.selectedIds].filter((id) => elements.some((e) => e.id === id)));
    if (recordHistory) {
      this.commit();
    } else {
      this.editingId = null;
      this.localAssetUndo = [];
      this.localAssetRedo = [];
      this.committedElements = [...this.elements];
      this.undoStack = [JSON.stringify(this.elements)];
      this.redoStack = [];
      this.emitHistory();
      this.emitSelection();
      this.requestRender();
    }
  }

  public applyRemoteElements(elements: CanvasElement[]) {
    elements = alignTextPorts(elements);
    // Preserve unfinished local gestures (especially erasing) while accepting
    // remote additions/deletions. Replacing the scene here used to undo an erase
    // before pointer-up could publish it.
    const previous = new Map(this.committedElements.map(el => [el.id, el]));
    const local = new Map(this.elements.map(el => [el.id, el]));
    const merged = new Map(elements.map(el => [el.id, el]));
    const changed = new Set<string>();
    for (const id of previous.keys()) if (!local.has(id)) { merged.delete(id); changed.add(id); }
    for (const el of this.elements) {
      const old = previous.get(el.id);
      if (JSON.stringify(old) === JSON.stringify(el)) continue;
      if (old && !merged.has(el.id)) continue;
      merged.set(el.id, el); changed.add(el.id);
    }
    this.committedElements = [...elements];
    this.elements = resolveBindings(pruneBindings([...merged.values()]), changed);
    this.selectedIds = new Set([...this.selectedIds].filter(id => merged.has(id)));
    if (this.editingId && !merged.has(this.editingId)) this.editingId = null;
    this.emitSelection(); this.requestRender();
  }
  public setCollaborators(people: { name: string; color: string; cursor?: Point }[]) { this.collaborators = people; this.requestRender(); }

  public getElements(): CanvasElement[] {
    return this.elements;
  }

  public getSelectedElements(): CanvasElement[] {
    if (this.selectedIds.size === 0) return [];
    return this.elements.filter((el) => this.selectedIds.has(el.id));
  }

  public getSelectedElement(): CanvasElement | null {
    const selected = this.getSelectedElements();
    return selected.length === 1 ? selected[0] : null;
  }

  public selectAll() {
    this.selectedIds = new Set(this.elements.map((el) => el.id));
    this.emitSelection();
    this.requestRender();
  }

  /** Applies style or property changes to every selected element. */
  public updateSelectedElement(props: Partial<CanvasElement>) {
    const ids = this.selectedIds;
    if (ids.size === 0) return;
    this.elements = this.elements.map((el) => {
      if (!ids.has(el.id)) return el;
      const next = { ...el, ...props, ...(el.type === "icon" && props.stroke && !("iconColor" in props) ? { iconColor: props.stroke } : {}) } as CanvasElement;
      if((next.type==="text"||next.type==="sticky")&&!("textRanges" in props)){
        if("text" in el && next.text!==el.text)next.textRanges=editRanges(el.text,next.text,next.textRanges);
        const patch=Object.fromEntries(Object.entries(props).filter(([key])=>["fontSize","fontFamily","stroke","bold","italic","underline","strikethrough"].includes(key)).map(([key,value])=>[key==="stroke"?"color":key,value]));
        next.textRanges=clearRangeOverrides(next.textRanges,patch);
      }
      return next.type === "text" && el.type === "text" ? next.isCodeCard && "codeAutoSize" in props && props.codeAutoSize === true ? this.remeasureText(next) : this.remeasureChangedText(el, next) : next.type === "sticky" ? this.fitSticky(next) : next;
    });
    this.elements = resolveBindings(this.elements, new Set(ids));
    this.commit();
  }

  /** Connect selected shapes in selection order without requiring a drag gesture. */
  public connectSelected() {
    const selected = [...this.selectedIds].map(id => this.elements.find(e => e.id === id))
      .filter((e): e is CanvasElement => !!e && !["arrow", "line", "pencil", "frame"].includes(e.type));
    if (selected.length < 2) return;
    const arrows: ArrowElement[] = [];
    for (let i = 1; i < selected.length; i++) {
      const source = selected[i - 1], target = selected[i];
      const dx = target.x + target.width / 2 - source.x - source.width / 2;
      const dy = target.y + target.height / 2 - source.y - source.height / 2;
      const startAnchor: AnchorPosition = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left") : (dy >= 0 ? "bottom" : "top");
      const opposite: Record<AnchorPosition, AnchorPosition> = { top: "bottom", bottom: "top", left: "right", right: "left" };
      const endAnchor = opposite[startAnchor];
      const start = getElementAnchors(source).find(p => p.anchor === startAnchor)!;
      const end = getElementAnchors(target).find(p => p.anchor === endAnchor)!;
      const arrow = this.createDraft(start, "arrow") as ArrowElement;
      arrows.push(syncLineBox({ ...arrow, endX: end.x, endY: end.y,
        startBinding: { elementId: source.id, anchor: startAnchor }, endBinding: { elementId: target.id, anchor: endAnchor } }));
    }
    this.elements = [...this.elements, ...arrows];
    this.commit();
  }

  public arrangeSelected(mode: Arrangement) {
    if (this.readOnly) return;
    const deltas = arrangementDeltas(this.getSelectedElements(), mode);
    if (!deltas.size) return;
    const movedIds = new Set(deltas.keys());
    this.elements = resolveBindings(this.elements.map(el => {
      const delta = deltas.get(el.id);
      return delta ? translateElement(el, delta.x, delta.y, movedIds) : el;
    }), movedIds);
    this.commit();
  }

  public toggleTextFormatting(key: "bold" | "italic" | "underline" | "strikethrough") {
    const selected = this.getSelectedElements().filter(el => el.type === "text" || el.type === "sticky");
    if (!selected.length) { this.currentStyle[key] = !this.currentStyle[key]; return; }
    const enabled = !selected.every(el => !!el[key]);
    const ids = new Set(selected.map(el => el.id));
    this.elements = this.elements.map(el => ids.has(el.id) ? el.type === "text" ? this.remeasureText({ ...el, textRanges:clearRangeOverrides(el.textRanges,{[key]:enabled}), [key]: enabled }) : el.type === "sticky" ? this.fitSticky({ ...el,textRanges:clearRangeOverrides(el.textRanges,{[key]:enabled}), [key]: enabled }) : el : el);
    this.elements = resolveBindings(this.elements, ids); this.commit();
  }

  private fitSticky(el: StickyElement): StickyElement {
    const width = Math.max(100, el.width);
    const layout = layoutDocument(this.ctx, el.text, el.fontSize, el.fontFamily || "sans", {
      ...el, textBox: true, literal: true, width: width - 24,
    });
    const height = Math.max(80, el.height, layout.totalHeight + 28);
    return { ...el, width, height };
  }

  private remeasureChangedText(before: TextElement, next: TextElement): TextElement {
    const layout = (el: TextElement) => [JSON.stringify(el.textRanges), el.text, el.fontSize, el.fontFamily, el.textAlign || "left", !!el.bold, !!el.italic, !!el.underline, !!el.strikethrough, el.width, el.height, !!el.textBox, !!el.isDocCard, !!el.isCodeCard, el.codeAutoSize];
    const previous = layout(before);
    return layout(next).some((value, index) => value !== previous[index]) ? this.remeasureText(next) : next;
  }

  private remeasureText(el: TextElement): TextElement {
    if (el.attachment) return el;
    if (el.isCodeCard) {
      if (el.codeAutoSize === false) return { ...el, width: Math.max(MIN_CODE_WIDTH, el.width), height: Math.max(MIN_CODE_HEIGHT, el.height) };
      this.ctx.save();const layout=layoutCodeText(this.ctx,el,setFont);this.ctx.restore();
      return {...el,width:Math.max(120,layout.width)+8,height:Math.max(40,layout.height+8)};
    }
    if (el.textBox || el.isDocCard) { const width=Math.max(32,el.width); const layout=layoutDocument(this.ctx,el.text,el.fontSize,el.fontFamily||"sans",{...el,width}); return {...el,width,height:Math.max(el.height,layout.totalHeight)}; }
    const size = measureTextBlock(this.ctx, el.text, el.fontSize, el.fontFamily, el);
    return { ...el, width: el.isDocCard ? Math.max(240,size.width) : size.width, height: el.isDocCard ? Math.max(100,size.height) : size.height };
  }

  private codeScroll = new Map<string, Point>();
  public setCodeScroll(id: string, point: Point) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    const next = {x:Math.max(0,point.x),y:Math.max(0,point.y)};
    const previous = this.codeScroll.get(id);
    if(previous?.x === next.x && previous?.y === next.y)return;
    this.codeScroll.set(id, next);
    if(this.codeScroll.size>256)this.codeScroll.delete(this.codeScroll.keys().next().value!);
    this.requestRender();
  }
  public finishCode() { this.editingId = null; this.requestRender(); }

  public updateCode(id: string, text: string, language = "auto") {
    if (this.readOnly) return;
    this.elements = this.elements.map(el => el.id === id && el.type === "text" && el.isCodeCard ? this.remeasureText({ ...el, text: text.slice(0, 100_000), textRanges:editRanges(el.text,text.slice(0,100_000),el.textRanges), codeLanguage: language }) : el);
    this.elements = resolveBindings(this.elements, new Set([id]));
    this.commit();
  }

  /** Steps selected text size and the saved default (Cmd/Ctrl+Shift+Period / Comma). */
  public changeFontSize(delta: number) {
    const clamp = (v: number) => stepCanvasFontSize(v, 0);
    const ids = new Set(this.getSelectedElements().filter((e) => e.type === "text" || e.type === "sticky").map((e) => e.id));
    const first = this.getSelectedElements().find(el => el.type === "text" || el.type === "sticky");
    this.currentStyle.fontSize = clamp((first && (first.type === "text" || first.type === "sticky") ? first.fontSize : this.currentStyle.fontSize) + delta);
    this.onStyleChange?.({ ...this.currentStyle });
    if (ids.size === 0) {
      this.requestRender();
      return;
    }
    this.elements = this.elements.map((el) => {
      if (!ids.has(el.id)) return el;
      if (el.type === "text") return this.remeasureText({ ...el, textRanges:clearRangeOverrides(el.textRanges,{fontSize:0}), fontSize: clamp(el.fontSize + delta) });
      if (el.type === "sticky") return this.fitSticky({ ...el,textRanges:clearRangeOverrides(el.textRanges,{fontSize:0}), fontSize: clamp(el.fontSize + delta) });
      return el;
    });
    this.commit();
  }

  /** Stage validated assets together so upload is one undo step. */
  public addAssets(assets: PreparedAsset[], position?: Point, beforeCommit?: (elements: CanvasElement[]) => void) {
    if (this.readOnly) throw new Error("Exit presentation before uploading files.");
    if (!assets.length) return [];
    for (const asset of assets) {
      if (asset.kind === "image" ? !isEmbeddedImage(asset.source,Infinity) || ![asset.width,asset.height].every(n=>Number.isFinite(n)&&n>0) : !isValidAttachment(asset.attachment)) throw new Error("One of these files is invalid. Upload the original file again.");
    }
    this.cancelGesture();this.onBeforeCreate?.();
    const center=position||this.screenToCanvas(this.cssWidth/2,this.cssHeight/2);
    const sizes=assets.map(asset=>{
      if(asset.kind==="attachment")return {width:312,height:120,pad:16};
      const scale=Math.min(1,(assets.length===1?700:500)/asset.width,(assets.length===1?500:360)/asset.height);
      return {width:asset.width*scale,height:asset.height*scale,pad:0};
    });
    const columns=Math.ceil(Math.sqrt(assets.length)),rows=Math.ceil(assets.length/columns),cellW=Math.max(...sizes.map(s=>s.width)),cellH=Math.max(...sizes.map(s=>s.height));
    const totalW=columns*cellW+(columns-1)*48,totalH=rows*cellH+(rows-1)*48;
    const copies:CanvasElement[]=assets.map((asset,index)=>{
      const box=sizes[index],x=center.x-totalW/2+(index%columns)*(cellW+48)+(cellW-box.width)/2+box.pad,y=center.y-totalH/2+Math.floor(index/columns)*(cellH+48)+(cellH-box.height)/2+box.pad;
      if(asset.kind==="image")return {...DEFAULT_STYLE,id:newId(),type:"image",localOnly:true,source:asset.source,imageName:asset.name,x,y,width:box.width,height:box.height,stroke:"transparent",fill:"transparent",fillStyle:"none",opacity:1,zIndex:this.elements.length+index};
      return {...DEFAULT_STYLE,id:newId(),type:"text",localOnly:true,isDocCard:true,attachment:structuredClone(asset.attachment),text:asset.attachment.name,fontSize:14,fontFamily:"sans",textAlign:"left",x,y,width:280,height:88,stroke:"#E4E4E7",fill:"#18181B",fillStyle:"solid",opacity:1,zIndex:this.elements.length+index};
    });
    const next=[...this.elements,...copies];beforeCommit?.(next);
    this.elements=next;this.tool="select";this.emitTool();this.selectedIds=new Set(copies.map(el=>el.id));this.commit();
    return copies.map(el=>el.id);
  }

  public addImage(source: string, width: number, height: number, imageName = "Paint image") {
    if (!isEmbeddedImage(source) || ![width, height].every(n => Number.isFinite(n) && n > 0 && n <= 4096)) throw new Error("Use a PNG, JPEG or WebP image up to 4096 px and 3 MB.");
    this.onBeforeCreate?.();
    const center = this.screenToCanvas(this.cssWidth / 2, this.cssHeight / 2);
    const scale = Math.min(1, 700 / width, 500 / height);
    const el: CanvasElement = { id: newId(), type: "image", source, imageName, x: center.x - width * scale / 2, y: center.y - height * scale / 2, width: width * scale, height: height * scale, stroke: "transparent", strokeWidth: 0, strokeStyle: "solid", fill: "transparent", fillStyle: "none", roundness: "sharp", opacity: 1, zIndex: this.elements.length };
    this.elements = [...this.elements, el]; this.selectCreatedElement(el.id); this.commit();
  }

  /** Adds an icon imported from the internet. Its SVG is stored on the element so it works offline. */
  public addOnlineIcon(name: string, id: string, svgMarkup: string, viewBox: string) {
    this.onBeforeCreate?.();
    const center = this.screenToCanvas(this.cssWidth / 2, this.cssHeight / 2);
    const el: CanvasElement = {
      id: newId(),
      type: "icon",
      iconId: `online:${id}`,
      iconName: name,
      category: "online",
      iconColor: this.theme === "dark" ? "#E2E8F0" : "#1E293B",
      badgeBg: this.theme === "dark" ? "rgba(30, 41, 59, 0.7)" : "rgba(248, 250, 252, 0.95)",
      svgMarkup,
      viewBox,
      x: center.x - 24,
      y: center.y - 24,
      width: 48,
      height: 48,
      stroke: "#CBD5E1",
      strokeWidth: 1.5,
      strokeStyle: "solid",
      fill: "transparent",
      fillStyle: "none",
      roundness: "rounded",
      opacity: 1,
      zIndex: this.elements.length,
    };
    this.elements = [...this.elements, el];
    this.selectCreatedElement(el.id);
    this.commit();
  }

  /** Reverses the selected arrows while preserving the start/end cap styles. */
  public swapSelectedArrows() {
    const ids = this.selectedIds;
    this.elements = this.elements.map((el) => {
      if (el.type !== "arrow" || !ids.has(el.id)) return el;
      return syncLineBox({
        ...el,
        startX: el.endX,
        startY: el.endY,
        endX: el.startX,
        endY: el.startY,
        bendOffset: undefined,
        startBinding: el.endBinding,
        endBinding: el.startBinding,
        arrowHeadStart: el.arrowHeadStart ?? "none",
        arrowHeadEnd: el.arrowHeadEnd ?? "arrow",
      });
    });
    this.commit();
  }

  public addIconElement(iconId: string) {
    const def = getIconById(iconId);
    if (!def) return;
    this.onBeforeCreate?.();
    const center = this.screenToCanvas(this.cssWidth / 2, this.cssHeight / 2);
    const el: CanvasElement = {
      id: newId(),
      type: "icon",
      iconId: def.id,
      iconName: def.name,
      category: def.category,
      iconColor: def.color,
      badgeBg: def.badgeBg,
      x: center.x - 24,
      y: center.y - 24,
      width: 48,
      height: 48,
      stroke: def.color,
      strokeWidth: 1.5,
      strokeStyle: "solid",
      fill: "transparent",
      fillStyle: "none",
      roundness: "rounded",
      opacity: 1,
      zIndex: this.elements.length,
    };
    this.elements = [...this.elements, el];
    this.selectCreatedElement(el.id);
    this.commit();
  }

  public getSelectionForExport(): CanvasElement[] {
    const ids = this.withContainedText(this.selectedIds);
    return this.elements.filter(el => ids.has(el.id));
  }

  private withContainedText(ids: Set<string>): Set<string> {
    const expanded = new Set(ids);
    for (const el of this.elements) if (el.type === "text" && el.containerId && ids.has(el.containerId)) expanded.add(el.id);
    return expanded;
  }

  public deleteSelected() {
    if (this.selectedIds.size === 0) return;
    const ids = this.withContainedText(this.selectedIds);
    this.elements = pruneBindings(this.elements.filter((el) => !ids.has(el.id)));
    this.selectedIds.clear();
    this.commit();
  }

  public duplicateSelected() {
    const ids = this.withContainedText(this.selectedIds);
    const selected = this.elements.filter(el => ids.has(el.id));
    if (selected.length === 0) return;
    const copies = this.cloneElements(selected, 24);
    this.elements = [...this.elements, ...copies];
    this.selectedIds = new Set(copies.map((c) => c.id));
    this.commit();
  }

  /** Insert a reusable diagram as one undoable operation with fresh internal IDs. */
  public insertTemplate(source: CanvasElement[], replace = false): string[] {
    if (this.readOnly) throw new Error("Exit presentation before inserting a template.");
    if (!source.length) throw new Error("This template has no diagram elements.");
    this.cancelGesture();
    let copies = this.cloneElements(source, 0);
    const parents = new Map(copies.map(el => [el.id, el]));
    copies = copies.map(el => {
      if (el.type === "sticky") return this.fitSticky(el);
      if (el.type !== "text") return el;
      const parent = el.containerId ? parents.get(el.containerId) : undefined;
      if (!parent) return this.remeasureText(el);
      setFont(this.ctx, el.fontSize, el.fontFamily, el.bold ? 700 : 500, el.italic);
      const width = Math.max(24, parent.width * (parent.type === "diamond" ? 0.6 : 1) - 32);
      const text = el.text.split("\n").map(line => wrapText(this.ctx, line, width).join("\n")).join("\n");
      const measured = this.remeasureText({ ...el, text, fill: "transparent", fillStyle: "none" });
      const x = parent.x + (parent.width - measured.width) / 2, y = parent.y + (parent.height - measured.height) / 2;
      return { ...measured, x, y, containerOffset: { x: (x - parent.x) / Math.max(1,parent.width), y: (y - parent.y) / Math.max(1,parent.height) } };
    });
    const bounds = unionBounds(copies.map(el => getElementBounds(el, copies)))!;
    const existing = !replace ? unionBounds(this.elements.map(el => getElementBounds(el, this.elements))) : null;
    const center = this.screenToCanvas(this.cssWidth / 2, this.cssHeight / 2);
    const dx = existing ? existing.maxX + 96 - bounds.minX : center.x - (bounds.minX + bounds.maxX) / 2;
    const dy = existing ? existing.minY - bounds.minY : center.y - (bounds.minY + bounds.maxY) / 2;
    const ids = new Set(copies.map(el => el.id));
    copies = copies.map(el => translateElement(el, dx, dy, ids));
    this.elements = replace ? copies : [...this.elements, ...copies];
    this.tool = "select"; this.emitTool(); this.selectedIds = ids;
    this.commit(); this.focusElements([...ids], false, { left: 48, right: 48, top: 80, bottom: 80 });
    return [...ids];
  }

  public copySelection() {
    const ids = this.withContainedText(this.selectedIds);
    this.clipboard = JSON.parse(JSON.stringify(this.elements.filter(el => ids.has(el.id))));
    this.pasteCount = 0;
  }

  public cutSelection() {
    this.copySelection();
    this.deleteSelected();
  }

  public paste() {
    if (this.clipboard.length === 0) return;
    this.pasteCount++;
    const copies = this.cloneElements(this.clipboard, 24 * this.pasteCount);
    this.elements = [...this.elements, ...copies];
    this.selectedIds = new Set(copies.map((c) => c.id));
    this.commit();
  }

  public bringToFront() {
    const ids = this.withContainedText(this.selectedIds);
    if (ids.size === 0) return;
    this.elements = [
      ...this.elements.filter((el) => !ids.has(el.id)),
      ...this.elements.filter((el) => ids.has(el.id)),
    ].map((el, zIndex) => ({ ...el, zIndex }));
    this.commit();
  }

  public sendToBack() {
    const ids = this.withContainedText(this.selectedIds);
    if (ids.size === 0) return;
    this.elements = [
      ...this.elements.filter((el) => ids.has(el.id)),
      ...this.elements.filter((el) => !ids.has(el.id)),
    ].map((el, zIndex) => ({ ...el, zIndex }));
    this.commit();
  }

  /** Clones elements with fresh ids. Connectors keep bindings only to clones that were also copied. */
  private cloneElements(source: CanvasElement[], offset: number): CanvasElement[] {
    const idMap = new Map<string, string>();
    source.forEach((el) => idMap.set(el.id, newId()));
    return source.map((el, index) => {
      const copy = JSON.parse(JSON.stringify(el)) as CanvasElement;
      copy.id = idMap.get(el.id)!;
      copy.zIndex = this.elements.length + index;
      if (copy.type === "arrow" || copy.type === "line") {
        copy.startX += offset;
        copy.startY += offset;
        copy.endX += offset;
        copy.endY += offset;
        if (copy.type === "arrow" || copy.type === "line") {
          const rebind = (b?: { elementId: string; anchor: AnchorPosition }) =>
            b && idMap.has(b.elementId) ? { elementId: idMap.get(b.elementId)!, anchor: b.anchor } : undefined;
          copy.startBinding = rebind(copy.startBinding);
          copy.endBinding = rebind(copy.endBinding);
        }
        return syncLineBox(copy);
      }
      if (copy.type === "pencil") {
        copy.points = copy.points.map((p) => ({ ...p, x: p.x + offset, y: p.y + offset }));
      }
      if (copy.type === "text" && copy.containerId) {
        if (idMap.has(copy.containerId)) copy.containerId = idMap.get(copy.containerId)!;
        else { delete copy.containerId; delete copy.containerOffset; }
      }
      copy.x += offset;
      copy.y += offset;
      return copy;
    });
  }

  // --- Inline text --------------------------------------------------------------

  public commitInlineText(info: InlineTextState, preview = false) {
    let text = info.text;
    // Strip a dangling empty auto-generated list marker on the final line when committing after blur.
    if (!preview && (info.kind === "new-text" || info.kind === "text")) {
      const lines = text.split("\n");
      if (lines.length > 1 && /^[ \t]*(?:(?:[-*+]\s+)?\[\s*[xX]?\s*\]|\d+[.)]|--|->|[•○▪■◆◇–→▸*\-+])[ \t]+$/.test(lines[lines.length - 1])) {
        text = lines.slice(0, -1).join("\n");
      }
    }
    const trimmed = text.trim();
    const textRanges = text === info.text ? info.textRanges : editRanges(info.text, text, info.textRanges);
    this.editingId = null;

    if (info.kind === "new-text") {
      if (info.replaceLabelId) this.elements = this.elements.map(el => el.id === info.replaceLabelId ? { ...el, label: undefined } : el);
      if (trimmed) {
        const el = this.makeTextElement(text, info.canvasX, info.canvasY, info.fontSize, info.fontFamily, info.color, info.align, false, { ...info, textRanges });
        const sized = info.boxWidth ? this.remeasureText({...el,textBox:true,width:info.boxWidth,height:info.boxHeight||el.height}) : el;
        this.elements = [...this.elements, { ...sized, ...(info.containerId && info.containerOffset ? { containerId: info.containerId, containerOffset: info.containerOffset } : {}) }];
        this.selectedIds = new Set([el.id]);
      }
    } else if (info.elementId) {
      const id = info.elementId;
      const next: CanvasElement[] = [];
      for (const el of this.elements) {
        if (el.id !== id) {
          next.push(el);
          continue;
        }
        if (info.kind === "text" && el.type === "text") {
          if (!trimmed && !el.isDocCard && !preview) continue;
          next.push(
            this.remeasureChangedText(el, {
              ...el,
              text,
              fontSize: info.fontSize,
              fontFamily: info.fontFamily,
              textAlign: info.align,
              stroke: info.color,
              textRanges, bold: !!info.bold, italic: !!info.italic, underline: !!info.underline, strikethrough: !!info.strikethrough,
            })
          );
        } else if (info.kind === "sticky" && el.type === "sticky") {
          next.push(this.fitSticky({ ...el, text, fontSize: info.fontSize, fontFamily: info.fontFamily, textAlign: info.align, stroke: info.color, textRanges: info.textRanges, bold: !!info.bold, italic: !!info.italic, underline: !!info.underline, strikethrough: !!info.strikethrough }));
        } else if (info.kind === "frame-title" && el.type === "frame") {
          next.push({ ...el, title: trimmed || "Frame" });
        } else if (info.kind === "label") {
          next.push({ ...el, label: trimmed || undefined } as CanvasElement);
        } else {
          next.push(el);
        }
      }
      this.elements = resolveBindings(pruneBindings(next), new Set([id]));
      this.selectedIds = new Set([...this.selectedIds].filter((sid) => this.elements.some((e) => e.id === sid)));
      if (this.elements.some(el => el.id === id)) this.selectedIds.add(id);
    }
    this.commit();
  }

  /** Publish room text while retaining the inline editor and its active tool. */
  public previewInlineText(info: InlineTextState): InlineTextState {
    if (!info.text.trim() && info.kind === "new-text") return info;
    this.commitInlineText(info,true);
    const id=info.kind === "new-text" ? [...this.selectedIds][0] : info.elementId;
    this.editingId=id||null;
    return id && info.kind === "new-text" ? {...info,kind:"text",elementId:id} : info;
  }

  public cancelInlineText() {
    const id = this.editingId;
    this.editingId = null;
    if (id) {
      // Discard a text or sticky that was just created and never filled in.
      const el = this.elements.find((e) => e.id === id);
      if (el && el.type === "text" && !el.isCodeCard && !el.text.trim()) {
        this.elements = this.elements.filter((e) => e.id !== id);
        this.selectedIds.delete(id);
        this.commit();
        return;
      }
    }
    this.requestRender();
  }

  private makeTextElement(
    text: string,
    x: number,
    y: number,
    fontSize: number,
    fontFamily: FontFamily,
    color: string,
    align: TextElement["textAlign"],
    isDocCard: boolean = false,
    formatting: TextFormatting = {}
  ): TextElement {
    const size = measureTextBlock(this.ctx, text, fontSize, fontFamily, formatting);
    return {
      id: newId(),
      type: "text",
      x,
      y,
      width: size.width,
      height: size.height,
      text,
      fontSize,
      fontFamily,
      textRanges: formatting.textRanges, bold: !!formatting.bold, italic: !!formatting.italic, underline: !!formatting.underline, strikethrough: !!formatting.strikethrough,
      textAlign: align,
      stroke: color || "#FFFFFF",
      strokeWidth: 1,
      strokeStyle: "solid",
      fill: isDocCard ? this.currentStyle.fill === "transparent" ? DOCUMENT_CARD_FILL : this.currentStyle.fill : "transparent",
      fillStyle: isDocCard ? this.currentStyle.fillStyle === "none" ? "solid" : this.currentStyle.fillStyle : "none",
      fillOpacity: this.currentStyle.fillOpacity ?? 1,
      roundness: isDocCard ? "rounded" : "sharp",
      opacity: 1,
      zIndex: this.elements.length,
      isDocCard,
      ...(isDocCard ? {cardFillCustom:this.currentStyle.fill !== "transparent"} : {}),
      title: isDocCard ? "Document Note" : undefined,
    };
  }

  /** Opens the in-place editor for the element under a double-click. */
  private openEditorFor(el: CanvasElement, click?: Point) {
    if (el.type === "text" && el.attachment) return;
    if (el.type === "text" && el.isCodeCard) { this.editingId = el.id; this.requestRender(); this.onEditCode?.(el.id); return; }
    let state: InlineTextState | null = null;
    switch (el.type) {
      case "text": {
        const bounded = el.textBox || el.isDocCard;
        const p = this.canvasToScreen(el.x, el.y);
        state = {
          kind: "text", elementId: el.id, canvasX: el.x, canvasY: el.y,
          screenX: p.x, screenY: p.y,
          screenWidth: bounded ? el.width*this.zoom : Math.max(80, el.width * this.zoom + 24),
          ...(bounded?{boxWidth:el.width,boxHeight:el.height,screenHeight:el.height*this.zoom}:{}),
          bold: el.bold, italic: el.italic, underline: el.underline, strikethrough: el.strikethrough,
          textRanges: el.textRanges, text: el.text, fontSize: el.fontSize, fontFamily: el.fontFamily,
          color: el.stroke, align: el.textAlign,
        };
        break;
      }
      case "sticky": {
        const p = this.canvasToScreen(el.x + 12, el.y + 12);
        state = {
          kind: "sticky", elementId: el.id, canvasX: el.x, canvasY: el.y,
          screenX: p.x, screenY: p.y,
          boxWidth: el.width - 24, boxHeight: el.height - 24,
          screenWidth: (el.width - 24) * this.zoom,
          screenHeight: (el.height - 24) * this.zoom,
          bold: el.bold, italic: el.italic, underline: el.underline, strikethrough: el.strikethrough,
          textRanges: el.textRanges, text: el.text, fontSize: el.fontSize, fontFamily: el.fontFamily || "sans",
          color: el.stroke || "#1E293B", align: el.textAlign || "left",
        };
        break;
      }
      case "frame": {
        const p = this.canvasToScreen(el.x + 12, el.y - 11);
        state = {
          kind: "frame-title", elementId: el.id, canvasX: el.x, canvasY: el.y,
          screenX: p.x, screenY: p.y, screenWidth: 180,
          text: el.title, fontSize: 12, fontFamily: "sans",
          color: el.stroke, align: "left",
        };
        break;
      }
      case "arrow": {
        const label = computeArrowPath(el, this.elements).labelPt;
        const layout = arrowLabelLayout(el.label || "Add a label…", label, this.ctx);
        const p = this.canvasToScreen(layout.bounds.minX + 12, layout.bounds.minY + 6);
        state = {
          kind: "label", elementId: el.id, canvasX: label.x, canvasY: label.y,
          screenX: p.x, screenY: p.y, screenWidth: layout.contentWidth * this.zoom,
          screenHeight: layout.lines.length * ARROW_LABEL_LINE_HEIGHT * this.zoom,
          text: el.label ?? "", fontSize: ARROW_LABEL_FONT_SIZE, fontFamily: "sans",
          color: arrowLabelColors(isLightBackground(canvasBackground(this.background, this.theme)) ? "light" : "dark").ink, align: "center",
        };
        break;
      }
      case "rectangle":
      case "diamond":
      case "circle": {
        const p = this.canvasToScreen(el.x, el.y);
        state = {
          kind: "label", elementId: el.id, canvasX: el.x, canvasY: el.y,
          screenX: p.x, screenY: p.y,
          screenWidth: el.width * this.zoom, screenHeight: el.height * this.zoom,
          text: el.label ?? "", fontSize: 14, fontFamily: "sans",
          color: el.stroke, align: "center",
        };
        break;
      }
      default:
        return;
    }
    if (click && state && (el.type === "text" || el.type === "sticky")) {
      const originX = el.x + (el.type === "sticky" ? 12 : 0), originY = el.y + (el.type === "sticky" ? 12 : 0);
      const available = el.width - (el.type === "sticky" ? 24 : 0);
      const layout = layoutDocument(this.ctx, el.text, state.fontSize, state.fontFamily,
        el.type === "sticky" ? {...el, textBox: true, literal: true, width: available} : el);
      const relY = click.y - originY;
      const row = Math.max(0, Math.min(layout.lines.length - 1, layout.lines.findIndex((l, idx) => relY < l.yOffset + l.lineHeight || idx === layout.lines.length - 1)));
      const docLine = layout.lines[row];
      if (docLine) {
        setFont(this.ctx, docLine.fontSize, state.fontFamily, docLine.fontWeight, docLine.isItalic);
        const line = docLine.content;
        const width = this.ctx.measureText(line).width;
        const isList = docLine.listTextOffset !== undefined;
        const align = isList || docLine.type === "quote" ? "left" : state.align || "left";
        const left = originX + (isList ? docLine.indentLevel * LIST_INDENT + (docLine.listTextOffset ?? 0) : docLine.type === "quote" ? 14 : align === "center" ? (available - width) / 2 : align === "right" ? available - width : docLine.indentLevel * LIST_INDENT);
        const x = click.x - left;
        let column = 0;
        const segments = typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)].map(part => ({ start: part.index, end: part.index + part.segment.length })) : Array.from(line).reduce<{ start: number; end: number }[]>((parts, char) => { const start = parts.at(-1)?.end || 0; parts.push({ start, end: start + char.length }); return parts; }, []);
        for (const segment of segments) {
          const before = this.ctx.measureText(line.slice(0, segment.start)).width, after = this.ctx.measureText(line.slice(0, segment.end)).width;
          if (x < (before + after) / 2) break;
          column = segment.end;
        }
        state.caret = Math.min(state.text.length, (docLine.sourceOffset ?? 0) + column);
      }
    }
    this.editingId = el.id;
    this.selectedIds = new Set([el.id]);
    this.emitSelection();
    this.onStartInlineText?.(state);
    this.requestRender();
  }

  // --- Rendering -------------------------------------------------------------------

  /** Immediate draw. Prefer requestRender() from event handlers. */
  public render() {
    this.draw();
  }

  private onResourceLoad = () => {
    if (this.destroyed) return;
    this.elements = resolveBindings(this.elements, new Set(this.elements.filter(el=>el.type==="icon").map(el=>el.id)));
    this.requestRender();
  };

  private requestRender() {
    this.onViewportChange?.(this.getViewport());
    if (this.renderQueued || this.destroyed || !this.renderingActive) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.draw();
    });
  }

  private prepareFonts() {
    if (typeof document === "undefined" || !document.fonts) return;
    const needed=[...sceneFontFamilies(this.elements),this.currentStyle.fontFamily].filter(font=>!this.requestedFonts.has(font));
    if (!needed.length) return;
    needed.forEach(font=>this.requestedFonts.add(font));
    void loadCanvasFonts(needed).then(()=>{
      if (!this.destroyed) { this.elements=alignTextPorts(this.elements);this.requestRender(); }
    }).catch(()=>{ /* Export retries failed loads and reports a recoverable error. */ });
  }

  /** True only when nothing of the element, including overflow outside its bounds, can reach the viewport. */
  private isOffscreen(el: CanvasElement): boolean {
    const bounds = getElementBounds(el, this.elements);
    const text = el.type === "text" || el.type === "sticky" ? el.text : el.type === "frame" ? el.title : "label" in el ? el.label : undefined;
    // Shadows are a fixed screen size; strokes and arrowheads scale with the board.
    // Text can spill out of a small shape, by at most one line per character.
    const size = "fontSize" in el && typeof el.fontSize === "number" ? el.fontSize : 24;
    const margin = 64 / this.zoom + 32 + (el.strokeWidth || 0) * 8 + (text ? (text.length + 1) * size * 1.5 : 0);
    const left = -this.pan.x / this.zoom, top = -this.pan.y / this.zoom;
    return bounds.maxX + margin < left || bounds.minX - margin > left + this.cssWidth / this.zoom
      || bounds.maxY + margin < top || bounds.minY - margin > top + this.cssHeight / this.zoom;
  }

  private draw() {
    if (this.destroyed || !this.renderingActive) return;
    this.syncViewportBitmap();
    this.prepareFonts();
    const ctx = this.ctx;
    const w = this.cssWidth;
    const h = this.cssHeight;

    ctx.setTransform(this.canvas.width / w, 0, 0, this.canvas.height / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const background = canvasBackground(this.background, this.theme);
    const lightUi = isLightBackground(background);
    drawCanvasBackground(ctx, background, () => ctx.rect(0, 0, w, h), { x: 0, y: 0, width: w, height: h });
    const slide = this.elements.find(el => el.id === this.presentationFrameId && el.type === "frame");
    if (!slide) drawGrid(ctx, w, h, this.pan, this.zoom, this.gridType, isLightBackground(background));

    ctx.save();
    ctx.translate(this.pan.x, this.pan.y);
    ctx.scale(this.zoom, this.zoom);

    if (slide) {
      ctx.beginPath(); ctx.rect(slide.x, slide.y, slide.width, slide.height); ctx.clip();
      drawBackgroundFill(ctx, slide, () => ctx.rect(slide.x, slide.y, slide.width, slide.height), { x:slide.x, y:slide.y, width:slide.width, height:slide.height });
    }
    const selected = this.getSelectedElements();
    const single = selected.length === 1 ? selected[0] : null;

    for (const el of this.elements) {
      if (slide && el.type === "frame") continue;
      if (el.id === this.editingId) {
        // Text and sticky content is being typed into the overlay, so skip it.
        // Shapes keep their outline and only lose the label being edited.
        if (el.type === "text" || el.type === "sticky") {
          if (el.type === "sticky" || (!el.isCodeCard && (el.isDocCard || el.fill && el.fill !== "transparent"))) {
            const height = Math.max(el.height, this.editingCardHeight);
            drawElement(ctx, { ...el, text: "", height }, { theme: this.theme, lightCanvas: lightUi, scene: this.elements });
          }
          continue;
        }
        drawElement(ctx, { ...el, label: undefined, ...(el.type === "frame" ? { title: "" } : {}) } as CanvasElement, {
          theme: this.theme, lightCanvas: lightUi,
          scene: this.elements,
          zoom: this.zoom,
        });
        continue;
      }
      if (single?.id !== el.id && this.isOffscreen(el)) continue;
      drawElement(ctx, el, {
        theme: this.theme, lightCanvas: lightUi,
          scene: this.elements,
        flowOffset: this.flowOffset,
        codeScroll: this.codeScroll.get(el.id),
        selected: single?.id === el.id,
        onResourceLoad: this.onResourceLoad,
        zoom: this.zoom,
      });
    }

    if (selected.length > 1) {
      for (const el of selected) drawBoundsOutline(ctx, getElementBounds(el, this.elements), this.zoom, getSelectionPadding(el, this.zoom), true, lightUi, selectionCornerRadius(el, this.zoom));
      const group = unionBounds(selected.map(el => getElementBounds(el, this.elements)));
      if (group) drawBoundsOutline(ctx, group, this.zoom, SELECTION_PADDING / this.zoom, true, lightUi);
    }

    if (this.gesture?.kind === "text-box") {
      const {origin,current}=this.gesture;ctx.save();ctx.strokeStyle=uiAccent(lightUi);ctx.lineWidth=1/this.zoom;ctx.setLineDash([4/this.zoom,3/this.zoom]);ctx.strokeRect(Math.min(origin.x,current.x),Math.min(origin.y,current.y),Math.abs(current.x-origin.x),Math.abs(current.y-origin.y));ctx.restore();
    }
    if (this.draft) {
      drawElement(ctx, this.draft, { theme: this.theme, lightCanvas: lightUi, zoom: this.zoom, scene: this.elements });
    }

    const activeConnectable = this.tool === "select" && !this.gesture && !this.editingId && !this.readOnly
      ? this.getActiveConnectable(this.lastPointerPt)
      : null;
    if (activeConnectable) {
      drawConnectorHandles(ctx, activeConnectable, this.zoom, this.snapTarget?.anchor, lightUi);
    }

    if (this.hoveredAnchors.length > 0) {
      drawElementAnchors(ctx, this.hoveredAnchors, this.snapTarget?.anchor, this.zoom, lightUi);
    }

    if (this.guides.length && this.gesture) drawSmartGuides(ctx, this.guides, this.zoom);

    if (this.marqueeRect) {
      drawMarquee(ctx, this.marqueeRect, this.zoom, lightUi);
    }

    for (const person of slide ? [] : this.collaborators) {
      if (!person.cursor) continue;
      const { x, y } = person.cursor;
      ctx.save(); ctx.translate(x, y); ctx.scale(1 / this.zoom, 1 / this.zoom);
      ctx.fillStyle = person.color; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(4, 17); ctx.lineTo(9, 11); ctx.lineTo(17, 9); ctx.closePath(); ctx.fill();
      setFont(ctx, 11, "sans", 600); ctx.textAlign = "left"; ctx.textBaseline = "top";
      ctx.fillRect(10, 18, ctx.measureText(person.name).width + 12, 22); ctx.fillStyle = "#121212"; ctx.fillText(person.name, 16, 23); ctx.restore();
    }
    this.drawHighlights(ctx);
    ctx.restore();
    if(this.tool==="eraser"&&this.eraserPointer&&!this.readOnly&&!this.spaceDown){
      const p=this.eraserPointer,r=this.eraserSize/2;ctx.save();ctx.fillStyle=lightUi?"rgba(0,0,0,0.07)":"rgba(255,255,255,0.07)";ctx.strokeStyle=uiAccent(lightUi);ctx.lineWidth=1;
      if(r>Math.hypot(w,h)*2)ctx.fillRect(0,0,w,h);else{ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);ctx.fill();ctx.stroke();}ctx.restore();
    }
    this.syncAnimation();
  }

  private syncAnimation() {
    const hasFlow = this.elements.some((el) => el.type === "arrow" && el.animated);
    if (hasFlow && this.animFrameId === null) {
      this.animFrameId = requestAnimationFrame(this.tickAnimation);
    } else if (!hasFlow && this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  private tickAnimation = () => {
    this.animFrameId = null;
    this.flowOffset = (this.flowOffset + 0.6) % 28;
    this.draw();
  };

  // --- Geometry & hit testing ----------------------------------------------------------

  private snapPoint(pt: Point): Point {
    if (!this.snapToGrid) return pt;
    return {
      x: Math.round(pt.x / SNAP_GRID) * SNAP_GRID,
      y: Math.round(pt.y / SNAP_GRID) * SNAP_GRID,
    };
  }

  /** Nearest port on a non-connector element within snapping distance of pt. */
  private findNearestAnchor(pt: Point, excludeId?: string, onlyId?: string): { elementId: string; anchor: AnchorPosition; x: number; y: number; all: Anchor[] } | null {
    const reach = 24 / this.zoom;
    let best: { elementId: string; anchor: AnchorPosition; x: number; y: number; all: Anchor[] } | null = null;
    let bestDist = reach;
    for (let i=this.elements.length-1;i>=0;i--) {
      const el=this.elements[i];
      if (el.id === excludeId || el.type === "frame" || (onlyId && el.id !== onlyId)) continue;
      const anchors = getElementAnchors(el);
      for (const a of anchors) {
        const d = Math.hypot(pt.x - a.x, pt.y - a.y);
        if (d < bestDist) {
          bestDist = d;
          best = { elementId: el.id, anchor: a.anchor, x: a.x, y: a.y, all: anchors };
        }
      }
    }
    return best;
  }

  /** Topmost shape an arrow end can attach to, ignoring connectors, freehand and frames. */
  private bindableShapeAt(pt: Point, excludeId?: string): CanvasElement | null {
    const tol = 16 / this.zoom;
    for (let i = this.elements.length - 1; i >= 0; i--) {
      const el = this.elements[i];
      if (el.id === excludeId || !getElementAnchors(el).length) continue;
      if (this.hitElement(el, pt, tol)) return el;
    }
    return null;
  }

  /** Precise ports win; otherwise the whole shape is a forgiving attachment target. */
  private findAttachment(pt: Point, toward: Point, excludeId?: string) {
    const port = this.findNearestAnchor(pt, excludeId);
    if (port) return port;
    const shape = this.bindableShapeAt(pt, excludeId);
    const anchor = shape && this.facingAnchor(shape, toward);
    return shape && anchor ? { elementId: shape.id, ...anchor, all: getElementAnchors(shape) } : null;
  }

  private boundsCenter(el: CanvasElement): Point {
    const b = getElementBounds(el);
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  }

  /** Anchor of a shape closest to a point, used to attach an arrow on the facing side. */
  private facingAnchor(shape: CanvasElement, toward: Point): Anchor | null {
    let best: Anchor | null = null;
    for (const a of getElementAnchors(shape)) if (!best || Math.hypot(toward.x - a.x, toward.y - a.y) < Math.hypot(toward.x - best.x, toward.y - best.y)) best = a;
    return best;
  }

  /** Checks if a point is hovering near the border line or connection controls of a shape. */
  private isNearBorder(el: CanvasElement, pt: Point): boolean {
    if (getElementAnchors(el).length === 0) return false;
    const b = getElementBounds(el, this.elements);
    const tol = 30 / this.zoom;
    const handles = getConnectorHandles(el, this.zoom);
    for (const h of handles) {
      if (Math.hypot(pt.x - h.x, pt.y - h.y) <= 18 / this.zoom) return true;
    }
    if (pt.x < b.minX - tol || pt.x > b.maxX + tol || pt.y < b.minY - tol || pt.y > b.maxY + tol) {
      return false;
    }
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    if (w <= tol * 2.5 || h <= tol * 2.5) return true;
    const distToLeft = Math.abs(pt.x - b.minX);
    const distToRight = Math.abs(pt.x - b.maxX);
    const distToTop = Math.abs(pt.y - b.minY);
    const distToBottom = Math.abs(pt.y - b.maxY);
    return Math.min(distToLeft, distToRight, distToTop, distToBottom) <= tol;
  }

  /** Connectable shape that currently exposes outside + controls. */
  private getActiveConnectable(pt?: Point | null): CanvasElement | null {
    const selected = this.getSelectedElements();
    if (selected.length === 1 && getElementAnchors(selected[0]).length > 0) {
      if (!pt || this.isNearBorder(selected[0], pt)) return selected[0];
    }
    if (selected.length === 0 && pt) {
      for (let i = this.elements.length - 1; i >= 0; i--) {
        const el = this.elements[i];
        if (getElementAnchors(el).length > 0 && this.isNearBorder(el, pt)) {
          return el;
        }
      }
    }
    return null;
  }

  /**
   * Generates a new exact same shape in the given direction (top, right, bottom, left)
   * connected using the chosen arrow routing.
   */
  public generateConnectedShape(source: CanvasElement, direction: AnchorPosition) {
    const bounds = getElementBounds(source, this.elements);
    const width = bounds.maxX - bounds.minX;
    const height = bounds.maxY - bounds.minY;
    const gap = 80;

    let dx = 0;
    let dy = 0;
    switch (direction) {
      case "right":
        dx = width + gap;
        break;
      case "left":
        dx = -(width + gap);
        break;
      case "bottom":
        dy = height + gap;
        break;
      case "top":
        dy = -(height + gap);
        break;
    }

    const clonedId = newId();
    const cloned: CanvasElement = {
      ...JSON.parse(JSON.stringify(source)),
      id: clonedId,
      x: source.x + dx,
      y: source.y + dy,
      zIndex: this.elements.length,
    };
    delete (cloned as unknown as { boundElements?: unknown }).boundElements;
    delete (cloned as unknown as { startBinding?: unknown }).startBinding;
    delete (cloned as unknown as { endBinding?: unknown }).endBinding;

    const opposite: Record<AnchorPosition, AnchorPosition> = {
      top: "bottom",
      bottom: "top",
      left: "right",
      right: "left",
    };
    const targetAnchor = opposite[direction];

    const sourceAnchors = getElementAnchors(source);
    const sourcePort = sourceAnchors.find(a => a.anchor === direction) || {
      x: direction === "right" ? source.x + source.width : direction === "left" ? source.x : source.x + source.width / 2,
      y: direction === "bottom" ? source.y + source.height : direction === "top" ? source.y : source.y + source.height / 2,
    };

    const targetAnchors = getElementAnchors(cloned);
    const targetPort = targetAnchors.find(a => a.anchor === targetAnchor) || {
      x: targetAnchor === "right" ? cloned.x + cloned.width : targetAnchor === "left" ? cloned.x : cloned.x + cloned.width / 2,
      y: targetAnchor === "bottom" ? cloned.y + cloned.height : targetAnchor === "top" ? cloned.y : cloned.y + cloned.height / 2,
    };

    const strokeColor = source.stroke && source.stroke !== "transparent"
      ? source.stroke
      : (this.currentStyle.stroke || "#3B82F6");

    const arrowId = newId();
    const arrow: ArrowElement = {
      id: arrowId,
      type: "arrow",
      startX: sourcePort.x,
      startY: sourcePort.y,
      endX: targetPort.x,
      endY: targetPort.y,
      x: Math.min(sourcePort.x, targetPort.x),
      y: Math.min(sourcePort.y, targetPort.y),
      width: Math.abs(targetPort.x - sourcePort.x),
      height: Math.abs(targetPort.y - sourcePort.y),
      stroke: strokeColor,
      strokeWidth: source.strokeWidth || 2,
      strokeStyle: "solid",
      fill: "transparent",
      fillStyle: "none",
      roundness: "rounded",
      opacity: 1,
      zIndex: this.elements.length + 1,
      routing: this.currentStyle.arrowRouting || "straight",
      startBinding: { elementId: source.id, anchor: direction },
      endBinding: { elementId: cloned.id, anchor: targetAnchor },
    };

    this.elements = [...this.elements, cloned, arrow];
    this.selectedIds = new Set([cloned.id]);
    this.commit();
    this.emitSelection();
    this.requestRender();
  }

  private hitTest(pt: Point): CanvasElement | null {
    const tol = 7 / this.zoom;
    for (let i = this.elements.length - 1; i >= 0; i--) {
      const el = this.elements[i];
      if (this.hitElement(el, pt, tol)) return el;
    }
    return null;
  }

  private hitElement(el: CanvasElement, pt: Point, tol: number): boolean {
    switch (el.type) {
      case "arrow":
      case "line": {
        const info = el.type === "arrow" ? computeArrowPath(el, this.elements) : computeLinePath(el);
        if (el.type === "arrow" && el.label) {
          const {bounds} = arrowLabelLayout(el.label, info.labelPt, this.ctx);
          if (pt.x >= bounds.minX - tol && pt.x <= bounds.maxX + tol && pt.y >= bounds.minY - tol && pt.y <= bounds.maxY + tol) return true;
        }
        if (info.routing === "curved" && info.cpx !== undefined && info.cpy !== undefined) {
          let prev: Point = { x: el.startX, y: el.startY };
          for (let t = 0.05; t <= 1.0001; t += 0.05) {
            const cur = {
              x: (1 - t) * (1 - t) * el.startX + 2 * (1 - t) * t * info.cpx + t * t * el.endX,
              y: (1 - t) * (1 - t) * el.startY + 2 * (1 - t) * t * info.cpy + t * t * el.endY,
            };
            if (distToSegment(pt, prev, cur) <= tol) return true;
            prev = cur;
          }
          return false;
        }
        for (let i = 0; i < info.points.length - 1; i++) {
          if (distToSegment(pt, info.points[i], info.points[i + 1]) <= tol) return true;
        }
        return false;
      }
      case "pencil": {
        const pts = el.points;
        if ((this.tool === "fill" || el.fillStyle !== "none") && pts.length >= 3) {
          let inside = false;
          for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            if ((pts[i].y > pt.y) !== (pts[j].y > pt.y) && pt.x < (pts[j].x - pts[i].x) * (pt.y - pts[i].y) / (pts[j].y - pts[i].y) + pts[i].x) inside = !inside;
          }
          if (inside) return true;
        }
        if (pts.length === 1) return Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y) <= tol;
        for (let i = 0; i < pts.length - 1; i++) {
          if (distToSegment(pt, pts[i], pts[i + 1]) <= tol) return true;
        }
        return false;
      }
      case "circle": {
        const r = normalizeRect(el);
        const rx = r.w / 2;
        const ry = r.h / 2;
        if (rx <= 0 || ry <= 0) return false;
        const cx = r.x + rx;
        const cy = r.y + ry;
        const nx = (pt.x - cx) / (rx + tol);
        const ny = (pt.y - cy) / (ry + tol);
        return nx * nx + ny * ny <= 1;
      }
      case "diamond": {
        const r = normalizeRect(el);
        const rx = r.w / 2;
        const ry = r.h / 2;
        if (rx <= 0 || ry <= 0) return false;
        const cx = r.x + rx;
        const cy = r.y + ry;
        return Math.abs(pt.x - cx) / (rx + tol) + Math.abs(pt.y - cy) / (ry + tol) <= 1;
      }
      case "frame": {
        // Frames only respond on their border or title tag, so elements inside stay clickable.
        const r = normalizeRect(el);
        const inside = pt.x >= r.x - tol && pt.x <= r.x + r.w + tol && pt.y >= r.y - tol && pt.y <= r.y + r.h + tol;
        const deep = pt.x > r.x + tol && pt.x < r.x + r.w - tol && pt.y > r.y + tol && pt.y < r.y + r.h - tol;
        const tagW = (el.title.length * 7 + 16) / this.zoom;
        const onTag = pt.x >= r.x + 12 && pt.x <= r.x + 12 + tagW && Math.abs(pt.y - r.y) <= 12 / this.zoom;
        return (inside && !deep) || onTag;
      }
      case "icon":
      case "text": {
        const b = getElementBounds(el);
        return pt.x >= b.minX - tol && pt.x <= b.maxX + tol && pt.y >= b.minY - tol && pt.y <= b.maxY + tol;
      }
      default: {
        const r = normalizeRect(el);
        return pt.x >= r.x - tol && pt.x <= r.x + r.w + tol && pt.y >= r.y - tol && pt.y <= r.y + r.h + tol;
      }
    }
  }

  /** Resize / endpoint handle under pt, for the single selected element. */
  private handleAt(el: CanvasElement, pt: Point): Handle | null {
    const tol = 9 / this.zoom;
    const near = (x: number, y: number) => Math.hypot(pt.x - x, pt.y - y) <= tol;

    if (el.type === "arrow" || el.type === "line") {
      if (near(el.startX, el.startY)) return "start";
      if (near(el.endX, el.endY)) return "end";
      const mid = getBendHandle(el, this.zoom, this.elements, this.ctx);
      if (near(mid.x, mid.y)) return "mid";
      return null;
    }

    const bounds = getElementBounds(el);
    const handles = getResizeHandles(bounds, this.zoom, hasSideResizeHandles(el), getSelectionPadding(el, this.zoom));
    for (const { handle, x, y } of handles) {
      if (near(x, y)) return handle;
    }

    // The outline is draggable for one-axis resizing. Leave the circular
    // connector hit areas free so the same gesture cannot start both actions.
    if (!hasSideResizeHandles(el) && getElementAnchors(el).some(port => Math.hypot(pt.x - port.x, pt.y - port.y) < 10 / this.zoom)) return null;
    const pad = getSelectionPadding(el, this.zoom);
    const codeCard = el.type === "text" && el.isCodeCard;
    const edgeTolerance = (codeCard ? 8 : el.type === "text" || el.type === "icon" ? 2 : 6) / this.zoom;
    const x0 = bounds.minX - pad, x1 = bounds.maxX + pad;
    const y0 = bounds.minY - pad, y1 = bounds.maxY + pad;
    if (pt.x >= x0 && pt.x <= x1) {
      if (Math.abs(pt.y - y0) <= edgeTolerance) return "n";
      if (Math.abs(pt.y - y1) <= edgeTolerance) return "s";
    }
    if (pt.y >= y0 && pt.y <= y1) {
      if (Math.abs(pt.x - x0) <= edgeTolerance) return "w";
      if (Math.abs(pt.x - x1) <= edgeTolerance) return "e";
    }
    return null;
  }

  // --- Pointer events ----------------------------------------------------------------

  private screenPoint(e: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onPointerDown = (e: PointerEvent) => {
    if (this.gesture?.kind === "draft" && this.gesture.clickMode && e.button === 0 && !isContextPointer(e) && e.isPrimary !== false) {
      e.preventDefault();
      this.shiftDown = e.shiftKey; this.altDown = !!e.altKey;
      const sp = this.screenPoint(e);
      this.updateDraft(this.screenToCanvas(sp.x, sp.y));
      this.finishClickDraft();
      return;
    }
    if (![0, 1].includes(e.button) || isContextPointer(e) || e.isPrimary === false || this.gesture) return;
    // Own the gesture immediately, including Safari compatibility mouse events.
    e.preventDefault();
    this.activePointerId = e.pointerId;
    if (!this.readOnly && e.button === 0 && !this.spaceDown && !["select", "hand", "eraser", "fill", "eyedropper", "highlighter"].includes(this.tool)) this.onBeforeCreate?.();
    const opensEditor = e.button === 0 && !this.spaceDown && ["doc", "sticky", "code"].includes(this.tool);
    if (opensEditor) {
      // The editor takes focus during this event. A compatibility mousedown on
      // the canvas would blur it and immediately commit/discard an empty draft.
      e.preventDefault();
    } else {
      this.canvas.focus?.({ preventScroll: true });
      capturePointer(this.canvas, e.pointerId);
    }
    this.lastPointerClient = { x: e.clientX, y: e.clientY };
    this.shiftDown = e.shiftKey;
    this.altDown = !!e.altKey;
    const sp = this.screenPoint(e);
    const pt = this.screenToCanvas(sp.x, sp.y);
    this.lastPointerPt = pt;

    if (this.tool === "highlighter" && e.button === 0 && !this.spaceDown) {
      e.preventDefault(); this.gesture = { kind: "highlight" }; this.addHighlight(pt, true); return;
    }

    if (this.readOnly || e.button === 1 || this.spaceDown || this.tool === "hand") {
      this.gesture = { kind: "pan", last: sp };
      this.updateCursor();
      return;
    }

    if (this.tool === "fill" || this.tool === "eyedropper") {
      const hit = this.hitTest(pt);
      if (!hit) return;
      if (this.tool === "eyedropper") {
        let color = hit.type === "icon" ? hit.iconColor || hit.stroke : hit.fillStyle !== "none" && hit.fill !== "transparent" ? hit.fill : hit.stroke;
        if (hit.type === "image") {
          try { const pixel = this.ctx.getImageData(Math.floor(sp.x * this.canvas.width / this.cssWidth), Math.floor(sp.y * this.canvas.height / this.cssHeight), 1, 1).data; color = `#${[...pixel.slice(0, 3)].map(n => n.toString(16).padStart(2, "0")).join("")}`; } catch { return; }
        }
        this.currentStyle = { ...this.currentStyle, stroke: color }; this.onPickColor?.(color); this.setTool("select"); return;
      }
      if (hit.type === "image") return;
      const color = this.currentStyle.fill === "transparent" ? this.currentStyle.stroke : this.currentStyle.fill;
      this.elements = this.elements.map(el => el.id !== hit.id ? el : el.type === "icon" ? { ...el, iconColor: color } : ["line", "arrow"].includes(el.type) || el.type === "text" && !el.isDocCard ? { ...el, stroke: color } : el.type === "sticky" ? { ...el, fill: color, color, fillStyle: this.currentStyle.fillStyle === "none" ? "solid" : this.currentStyle.fillStyle, fillOpacity: this.currentStyle.fillOpacity ?? 1 } : { ...el, fill: color, fillStyle: this.currentStyle.fillStyle === "none" ? "solid" : this.currentStyle.fillStyle, fillOpacity: this.currentStyle.fillOpacity ?? 1 });
      this.selectCreatedElement(hit.id); this.commit(); return;
    }

    if (this.tool === "eraser") {
      this.gesture = { kind: "erase", erased: false, last: pt };
      this.eraseAt(pt);
      return;
    }

    const selected = this.getSelectedElements();
    const selectedHandle = selected.length === 1 ? this.handleAt(selected[0], pt) : null;
    // Connectable shapes expose outside + controls when hovering near their border.
    if (this.tool === "select" && !e.shiftKey && !selectedHandle) {
      const activeConnectable = this.getActiveConnectable(pt);
      const handle = activeConnectable
        ? getConnectorHandles(activeConnectable, this.zoom).find(h => Math.hypot(pt.x - h.x, pt.y - h.y) <= 12 / this.zoom)
        : null;
      const snap = handle
        ? { ...handle, elementId: activeConnectable!.id, x: handle.portX, y: handle.portY }
        : (selected.length === 1 ? this.findNearestAnchor(pt, undefined, selected[0].id) : null);
      if (snap && (handle || Math.hypot(pt.x - snap.x, pt.y - snap.y) < 7 / this.zoom)) {
        const arrow = this.createDraft({ x: snap.x, y: snap.y }, "arrow") as ArrowElement;
        this.draft = { ...arrow, startBinding: { elementId: snap.elementId, anchor: snap.anchor } };
        // Outside + handles support click to clone as well as immediate dragging to connect.
        this.gesture = {
          kind: "draft",
          origin: { x: snap.x, y: snap.y },
          ...(handle ? { downClient: { x: e.clientX, y: e.clientY } } : {}),
          connectorHandle: handle && activeConnectable ? { elementId: activeConnectable.id, anchor: handle.anchor } : undefined,
        };
        this.requestRender();
        return;
      }
    }
    if (this.tool === "select") {
      if (selected.length === 1) {
        const handle = selectedHandle;
        if (handle) {
          this.gesture = handle === "start" || handle === "end" || handle === "mid"
            ? { kind: "endpoint", handle, origin: pt, snapshot: selected[0] as ArrowElement | LineElement }
            : { kind: "resize", handle, origin: pt, snapshot: selected[0] };
          this.canvas.style.cursor = HANDLE_CURSOR[handle];
          return;
        }
      }

      const hit = this.hitTest(pt);
      if (hit) {
        if (hit.type === "text") {
          const cb = getCheckboxAtPoint(hit, pt, this.ctx);
          if (cb && !e.altKey) {
            this.elements = this.elements.map((el) => (el.id === hit.id && el.type === "text" ? { ...el, text: cb.newText, textRanges: editRanges(el.text, cb.newText, el.textRanges) } : el));
            this.selectedIds = new Set([hit.id]);
            this.commit();
            return;
          }
        }

        if (e.shiftKey) {
          if (this.selectedIds.has(hit.id)) {
            this.selectedIds.delete(hit.id);
            this.emitSelection();
            this.requestRender();
            return;
          }
          this.selectedIds.add(hit.id);
        } else if (!this.selectedIds.has(hit.id)) {
          this.selectedIds = new Set([hit.id]);
        }
        const soloId = !e.shiftKey && this.selectedIds.size > 1 ? hit.id : null;
        const snapshots = new Map<string, CanvasElement>();
        const movingIds = this.withContainedText(this.selectedIds);
        for (const el of this.elements) if (movingIds.has(el.id)) snapshots.set(el.id, el);
        this.gesture = { kind: "move", origin: pt, snapshots, moved: false, soloId, duplicate: !!e.altKey, duplicated: false, originalSelection: new Set(this.selectedIds) };
        this.emitSelection();
        this.requestRender();
        return;
      }

      if (!e.shiftKey) this.selectedIds.clear();
      this.gesture = { kind: "marquee", start: pt, base: new Set(this.selectedIds) };
      this.emitSelection();
      this.requestRender();
      return;
    }

    if (this.tool === "text") {
      e.preventDefault();
      this.selectedIds.clear(); this.emitSelection();
      this.gesture = { kind: "text-box", origin: this.snapPoint(pt), current: this.snapPoint(pt) };
      this.requestRender(); return;
    }

    if (this.tool === "code") {
      const el = this.remeasureText({ ...this.makeTextElement("", pt.x, pt.y, 14, this.currentStyle.fontFamily, "#eeffff", "left", true), isCodeCard: true, fill:this.currentStyle.fill === "transparent" ? CODE_CARD_FILL : this.currentStyle.fill, codeLanguage: "auto", title: "Code" });
      this.elements = [...this.elements, el]; this.selectCreatedElement(el.id);
      this.commit(); this.editingId = el.id; this.onEditCode?.(el.id); return;
    }
    if (this.tool === "doc") {
      this.updateCursor();
      const docEl = this.remeasureText({...this.makeTextElement("", pt.x, pt.y, 15, this.currentStyle.fontFamily, "#FFFFFF", "left", true), textBox:true, width:240, height:100});
      this.elements = [...this.elements, docEl];
      this.selectCreatedElement(docEl.id);
      this.commit();
      this.openEditorFor(docEl);
      return;
    }

    if (this.tool === "sticky") {
      const start = this.snapPoint(pt);
      const sticky: StickyElement = {
        id: newId(),
        type: "sticky",
        x: start.x,
        y: start.y,
        width: 180,
        height: 140,
        text: "",
        color: this.currentStyle.fill === "transparent" ? "#FEF08A" : this.currentStyle.fill,
        fontFamily: this.currentStyle.fontFamily,
        fontSize: this.currentStyle.fontSize,
        stroke: "#1E293B",
        strokeWidth: 1,
        strokeStyle: "solid",
        fill: this.currentStyle.fill === "transparent" ? "#FEF08A" : this.currentStyle.fill,
        fillStyle: this.currentStyle.fillStyle === "none" ? "solid" : this.currentStyle.fillStyle,
        fillOpacity: this.currentStyle.fillOpacity ?? 1,
        roundness: "rounded",
        opacity: 1,
        zIndex: this.elements.length,
      };
      this.elements = [...this.elements, sticky];
      this.selectCreatedElement(sticky.id);
      this.commit();
      this.openEditorFor(sticky);
      return;
    }

    this.gesture = { kind: "draft", origin: this.snapPoint(pt), downClient: { x: e.clientX, y: e.clientY } };
    this.draft = this.createDraft(pt, this.tool, this.tool === "pencil" ? this.beginInk(e, pt) : undefined);
    if (this.draft.type === "arrow" || this.draft.type === "line") {
      const snap = this.findNearestAnchor(pt);
      const shape = snap ? null : this.bindableShapeAt(pt);
      if (snap) {
        this.draft = { ...this.draft, startX: snap.x, startY: snap.y, startBinding: { elementId: snap.elementId, anchor: snap.anchor } } as ArrowElement;
        this.hoveredAnchors = snap.all;
        this.snapTarget = { anchor: snap.anchor };
      } else if (shape) {
        // Like Excalidraw, starting inside a shape attaches to it on the side facing the arrow's end.
        this.gesture = { ...this.gesture, startShapeId: shape.id } as Gesture;
        this.hoveredAnchors = getElementAnchors(shape);
      }
    }
    this.requestRender();
  };

  private inkTime() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  /** Start a stroke with a sensible pressure seed before the pointer has moved. */
  private beginInk(e: PointerEvent, pt: Point): number {
    this.inkTip = null;
    const pressure = e.pointerType === "pen" && typeof e.pressure === "number" && e.pressure > 0
      ? Math.max(0.08, Math.min(1, e.pressure))
      : 0.58;
    this.inkTip = { x: pt.x, y: pt.y, time: this.inkTime(), pressure };
    return pressure;
  }

  /** Pen pressure when available; otherwise a soft speed-to-pressure estimate. */
  private pressureForPointer(e: PointerEvent, pt: Point): number {
    const now = this.inkTime();
    const previous = this.inkTip;
    const reported = e.pointerType === "pen" && typeof e.pressure === "number" && e.pressure > 0
      ? Math.max(0.08, Math.min(1, e.pressure))
      : undefined;
    const next = reported ?? (previous
      ? velocityPressure(Math.hypot(pt.x - previous.x, pt.y - previous.y), now - previous.time)
      : 0.58);
    const pressure = previous ? smoothPressure(previous.pressure, next) : next;
    this.inkTip = { x: pt.x, y: pt.y, time: now, pressure };
    return pressure;
  }

  private onPointerLeave = () => { this.eraserPointer=null;this.requestRender(); };

  private edgePanVelocity({ x, y }: Point): Point {
    const axis = (at: number, length: number) => {
      const inset = Math.min(EDGE_PAN_INSET, length / 2);
      const factor = at < inset ? (inset - at) / inset : (length - inset - at) / inset;
      return (at >= inset && at <= length - inset ? 0 : Math.max(-1, Math.min(1, factor))) * EDGE_PAN_SPEED;
    };
    return { x: axis(x, this.cssWidth), y: axis(y, this.cssHeight) };
  }

  private updateEdgePan(e: PointerEvent, sp: Point) {
    const g = this.gesture;
    const dragging = g?.kind === "draft" ? g.dragged && !g.clickMode
      : g?.kind === "text-box" ? Math.hypot(g.current.x - g.origin.x, g.current.y - g.origin.y) * this.zoom > 4
      : (g?.kind === "move" || g?.kind === "resize" || g?.kind === "endpoint") && g.moved;
    const velocity = this.edgePanVelocity(sp);
    if (!dragging || this.activePointerId === null || !this.renderingActive || (!velocity.x && !velocity.y)) {
      this.stopEdgePan();
      return;
    }
    this.edgePanPointer = e;
    this.edgePanFrame ??= requestAnimationFrame(this.tickEdgePan);
  }

  private tickEdgePan = (now: number) => {
    this.edgePanFrame = null;
    const e = this.edgePanPointer;
    if (!e || !this.gesture || this.activePointerId !== e.pointerId || !this.renderingActive) {
      this.stopEdgePan();
      return;
    }
    const sp = this.screenPoint(e);
    const velocity = this.edgePanVelocity(sp);
    if (!velocity.x && !velocity.y) {
      this.stopEdgePan();
      return;
    }
    const elapsed = Math.min(32, now - (this.edgePanTime ?? now)) / 1000;
    this.edgePanTime = now;
    if (elapsed > 0) {
      this.pan.x += velocity.x * elapsed;
      this.pan.y += velocity.y * elapsed;
      this.applyPointerMove(e, sp, false);
    }
    this.edgePanFrame = requestAnimationFrame(this.tickEdgePan);
  };

  private stopEdgePan() {
    if (this.edgePanFrame !== null) cancelAnimationFrame(this.edgePanFrame);
    this.edgePanFrame = null;
    this.edgePanPointer = null;
    this.edgePanTime = null;
  }

  private onPointerMove = (e: PointerEvent) => {
    // A mouse returning with no buttons missed its release. While capture is held the real
    // pointerup still arrives, and some Mac trackpad drags report buttons 0 mid-drag.
    if (e.type === "pointermove" && e.pointerType === "mouse" && e.buttons === 0 && e.pointerId === this.activePointerId && !this.canvas.hasPointerCapture?.(e.pointerId)) { this.onPointerUp(); return; }
    if (e.isPrimary === false || (this.activePointerId !== null && e.pointerId !== this.activePointerId)) return;
    this.lastPointerClient = { x: e.clientX, y: e.clientY };
    this.shiftDown = e.shiftKey;
    this.altDown = !!e.altKey;
    const sp = this.screenPoint(e);
    this.applyPointerMove(e, sp, true);
    if (e.type !== "pointerup") this.updateEdgePan(e, sp);
  };

  private applyPointerMove(e: PointerEvent, sp: Point, includeSamples: boolean) {
    this.eraserPointer=sp;
    const pt = this.screenToCanvas(sp.x, sp.y);
    this.lastPointerPt = pt;
    const g = this.gesture;
    this.onCursorChange?.(pt);

    if (!g) {
      this.updateHoverCursor(pt);
      return;
    }

    switch (g.kind) {
      case "text-box": {
        let target = this.snapPoint(pt);
        if(this.shiftDown){const side=Math.max(Math.abs(target.x-g.origin.x),Math.abs(target.y-g.origin.y));target={x:g.origin.x+Math.sign(target.x-g.origin.x||1)*side,y:g.origin.y+Math.sign(target.y-g.origin.y||1)*side};}
        g.current=target; break;
      }
      case "highlight":
        this.addHighlight(pt);
        break;
      case "pan":
        this.pan = { x: this.pan.x + sp.x - g.last.x, y: this.pan.y + sp.y - g.last.y };
        g.last = sp;
        break;
      case "erase":
        this.eraseAt(pt);
        break;
      case "move":
        this.moveSelection(pt);
        break;
      case "resize":
        this.resizeSelection(pt);
        break;
      case "endpoint":
        this.moveEndpoint(pt);
        break;
      case "marquee":
        this.updateMarquee(pt);
        break;
      case "draft":
        if (g.downClient && Math.hypot(e.clientX - g.downClient.x, e.clientY - g.downClient.y) >= 4) g.dragged = true;
        if (includeSamples && this.draft?.type === "pencil" && typeof e.getCoalescedEvents === "function") {
          let samples: PointerEvent[] = [];
          try { samples = e.getCoalescedEvents(); } catch { /* Use the dispatched event below. */ }
          for (const sample of samples) {
            // Reuse this event's canvas offset; avoid an extra layout read for every sample.
            const samplePoint = this.screenToCanvas(sp.x + sample.clientX - e.clientX, sp.y + sample.clientY - e.clientY);
            this.updateDraft(samplePoint, this.pressureForPointer(sample, samplePoint));
          }
        }
        this.updateDraft(pt, this.draft?.type === "pencil" ? this.pressureForPointer(e, pt) : undefined);
        break;
    }
    this.requestRender();
  }

  private releasePointer() {
    this.stopEdgePan();
    const id = this.activePointerId;
    this.activePointerId = null;
    this.lastPointerClient = null;
    if (id !== null) releasePointer(this.canvas, id);
  }

  private cancelGesture = () => {
    if (this.gesture) {
      // This baseline includes remote updates received during the drag.
      this.elements = pruneBindings([...this.committedElements]);
      const selection = this.gesture.kind === "move" && this.gesture.duplicated ? this.gesture.originalSelection : this.selectedIds;
      this.selectedIds = new Set([...selection].filter(id => this.elements.some(el => el.id === id)));
    }
    this.gesture = null;
    this.draft = null;
    this.inkTip = null;
    this.marqueeRect = null;
    this.guides = [];
    this.hoveredAnchors = [];
    this.snapTarget = null;
    this.releasePointer();
    this.emitSelection(); this.updateCursor(); this.requestRender();
  };

  private onPointerCancel = (e: PointerEvent) => {
    if (e.pointerId === this.activePointerId) this.cancelGesture();
  };

  private onLostPointerCapture = (e: PointerEvent) => {
    // Capture loss is not cancellation. Keep the draft and let the window
    // listeners finish it; reclaim capture if the button is still held.
    if (e.pointerId === this.activePointerId && e.buttons > 0) capturePointer(this.canvas, e.pointerId);
  };

  private onWindowPointerMove = (e: PointerEvent) => {
    if (e.target !== this.canvas && this.activePointerId === e.pointerId) this.onPointerMove(e);
  };

  private onWindowPointerUp = (e: PointerEvent) => {
    if (e.target !== this.canvas && this.activePointerId === e.pointerId) this.onPointerUp(e);
  };

  private onContextMenu = () => { this.cancelGesture(); };

  private onWindowBlur = () => {
    this.spaceDown = false;
    this.shiftDown = false;
    this.altDown = false;
    this.pinchScale = null;
    this.cancelGesture();
  };

  private onPointerUp = (e?: PointerEvent) => {
    if (e && this.activePointerId !== null && e.pointerId !== this.activePointerId) return;
    if (e && this.gesture?.kind === "highlight") { const sp = this.screenPoint(e); this.addHighlight(this.screenToCanvas(sp.x, sp.y)); }
    // Trackpads may coalesce the last movement into pointerup. Apply it before commit.
    if (e && this.gesture && this.gesture.kind !== "highlight" && (!this.lastPointerClient || e.clientX !== this.lastPointerClient.x || e.clientY !== this.lastPointerClient.y)) this.onPointerMove(e);
    const g = this.gesture;
    this.gesture = null;
    this.guides = [];
    this.releasePointer();
    if (!g) return;
    this.snapTarget = null;
    this.hoveredAnchors = [];

    switch (g.kind) {
      case "text-box": {
        const width=Math.abs(g.current.x-g.origin.x),height=Math.abs(g.current.y-g.origin.y);
        const sized=width*this.zoom>6&&height*this.zoom>6;
        const x=sized?Math.min(g.origin.x,g.current.x):g.origin.x,y=sized?Math.min(g.origin.y,g.current.y):g.origin.y;
        const screen=this.canvasToScreen(x,y);this.setTool("select");
        this.onStartInlineText?.({kind:"new-text",canvasX:x,canvasY:y,screenX:screen.x,screenY:screen.y,text:"",fontSize:this.currentStyle.fontSize,fontFamily:this.currentStyle.fontFamily,color:this.currentStyle.stroke||"#FFFFFF",align:this.currentStyle.textAlign,bold:this.currentStyle.bold,italic:this.currentStyle.italic,underline:this.currentStyle.underline,strikethrough:this.currentStyle.strikethrough,...(sized?{boxWidth:Math.max(32,width),boxHeight:Math.max(height,this.currentStyle.fontSize*1.35),screenWidth:Math.max(32,width)*this.zoom,screenHeight:Math.max(height,this.currentStyle.fontSize*1.35)*this.zoom}:{})});
        break;
      }
      case "move":
        if (g.moved) {
          this.commit();
        } else if (g.soloId) {
          this.selectedIds = new Set([g.soloId]);
          this.emitSelection();
        }
        break;
      case "resize":
      case "endpoint":
        this.commit();
        break;
      case "erase":
        if (g.erased) this.commit();
        break;
      case "marquee":
        this.marqueeRect = null;
        this.emitSelection();
        break;
      case "draft":
        // Clicking an outside + connector control generates an identical connected shape in that direction
        if (g.connectorHandle && !g.dragged) {
          const sourceEl = this.elements.find(el => el.id === g.connectorHandle!.elementId);
          if (sourceEl) {
            this.draft = null;
            this.gesture = null;
            this.generateConnectedShape(sourceEl, g.connectorHandle.anchor);
            this.updateCursor();
            this.requestRender();
            break;
          }
        }
        // Excalidraw-style click-to-draw: a trackpad click without dragging keeps drawing
        // until the next click, so the button need not be held down.
        if (e && !g.dragged && !g.clickMode && g.downClient && this.draft && this.draft.type !== "pencil" && Math.hypot(e.clientX - g.downClient.x, e.clientY - g.downClient.y) < 4) {
          this.gesture = { ...g, clickMode: true };
          break;
        }
        this.finishDraft();
        break;
      case "pan":
        break;
    }
    this.updateCursor();
    this.requestRender();
  };

  /** A screen-sized border band keeps selection/resize separate from writing. */
  private isShapeInterior(el: CanvasElement, pt: Point): boolean {
    if (!["rectangle", "diamond", "circle"].includes(el.type)) return false;
    const r = normalizeRect(el), inset = Math.max(8 / this.zoom, el.strokeWidth / 2 + 2 / this.zoom);
    if (r.w <= inset * 2 || r.h <= inset * 2) return false;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    if (el.type === "circle") return ((pt.x - cx) / (r.w / 2 - inset)) ** 2 + ((pt.y - cy) / (r.h / 2 - inset)) ** 2 < 1;
    if (el.type === "diamond") {
      if (Math.abs(pt.x - cx) / (r.w / 2) + Math.abs(pt.y - cy) / (r.h / 2) >= 1) return false;
      const corners = [{ x: cx, y: r.y }, { x: r.x + r.w, y: cy }, { x: cx, y: r.y + r.h }, { x: r.x, y: cy }];
      return corners.every((corner, index) => distToSegment(pt, corner, corners[(index + 1) % 4]) > inset);
    }
    return pt.x > r.x + inset && pt.x < r.x + r.w - inset && pt.y > r.y + inset && pt.y < r.y + r.h - inset;
  }

  private onDoubleClick = (e: MouseEvent) => {
    // Writing tools stay in writing mode: a quick pen double tap (dotting an
    // "i", a colon, a period) must never select content or switch tools.
    if (WRITING_TOOLS.has(this.tool)) return;
    if (this.readOnly || this.spaceDown || e.button !== 0 || isContextPointer(e)) return;
    e.preventDefault();
    this.cancelGesture();
    const sp = this.screenPoint(e), pt = this.screenToCanvas(sp.x, sp.y);
    const hit = this.hitTest(pt);
    const wasSelect = this.tool === "select";
    const shapeInterior = !!hit && this.isShapeInterior(hit, pt);
    const attachedText = hit?.type === "text" && !!hit.containerId;
    if (hit && !e.altKey) {
      this.onBeforeCreate?.();
      this.setTool("select");
      this.selectedIds = new Set([hit.id]);
      this.emitSelection();
      this.requestRender();
      if (!shapeInterior && !attachedText && (!wasSelect || !["text", "sticky", "arrow", "frame"].includes(hit.type))) return;
    } else if (!wasSelect) return;
    if (hit?.type === "arrow") { this.openEditorFor(hit); return; }
    if (hit?.type === "frame" && pt.y < hit.y + 8 / this.zoom) { this.openEditorFor(hit); return; }
    if (hit?.type === "text" || hit?.type === "sticky") { this.openEditorFor(hit, pt); return; }
    if (hit && !e.altKey && !shapeInterior) return;
    this.tool = "select"; this.emitTool();
    const frame = !hit ? [...this.elements].reverse().find(el => el.type === "frame" && pt.x >= el.x && pt.x <= el.x + el.width && pt.y >= el.y && pt.y <= el.y + el.height) : null;
    const container = hit && ["rectangle", "diamond", "circle", "frame"].includes(hit.type) ? hit : frame;
    const box = container ? normalizeRect(container) : null;
    const legacyLabel = container && container.type !== "frame" ? container.label : undefined;
    this.selectedIds = container ? new Set([container.id]) : new Set(); this.emitSelection();
    if (container && container.type !== "frame") this.editingId = container.id;
    this.onStartInlineText?.({ kind: "new-text", canvasX: pt.x, canvasY: pt.y, screenX: sp.x, screenY: sp.y,
      text: legacyLabel || "", fontSize: this.currentStyle.fontSize, fontFamily: this.currentStyle.fontFamily, color: this.currentStyle.stroke || "#FFFFFF", align: "left",
      ...(legacyLabel && container ? { replaceLabelId: container.id } : {}),
      bold: this.currentStyle.bold, italic: this.currentStyle.italic, underline: this.currentStyle.underline, strikethrough: this.currentStyle.strikethrough,
      ...(container && box ? { containerId: container.id, containerOffset: { x: (pt.x - box.x) / Math.max(1, box.w), y: (pt.y - box.y) / Math.max(1, box.h) } } : {}),
    });
    this.requestRender();
  };

  // Safari emits GestureEvents for trackpad pinch instead of Chromium's ctrl+wheel.
  private onGestureStart = (event: Event) => {
    event.preventDefault();
    // Safari reports a second trackpad finger as a gesture. While one finger holds the
    // click and another drags, keep drawing/moving instead of discarding the shape.
    if (this.gesture) return;
    this.pinchScale = 1;
  };

  private onGestureChange = (event: Event) => {
    event.preventDefault();
    if (this.pinchScale === null) return;
    const { scale, clientX, clientY } = event as Event & { scale?: number; clientX?: number; clientY?: number };
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const point = { x: typeof clientX === "number" ? clientX - rect.left : this.canvas.clientWidth / 2, y: typeof clientY === "number" ? clientY - rect.top : this.canvas.clientHeight / 2 };
    this.setZoom(this.zoom * scale / this.pinchScale, point);
    this.pinchScale = scale;
  };

  private onGestureEnd = (event: Event) => {
    event.preventDefault();
    this.pinchScale = null;
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // Momentum scroll must not move the viewport underneath a pointer drag.
    if (this.gesture || this.pinchScale !== null) return;
    const sp = this.screenPoint(e);
    if (e.ctrlKey || e.metaKey) {
      // Trackpad pinch or ctrl+wheel zooms around the pointer.
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0025), sp);
      return;
    }
    if (e.shiftKey && e.deltaX === 0) {
      this.pan = { x: this.pan.x - e.deltaY, y: this.pan.y };
    } else {
      this.pan = { x: this.pan.x - e.deltaX, y: this.pan.y - e.deltaY };
    }
    this.requestRender();
  };

  // --- Gesture helpers -----------------------------------------------------------------

  private createDraft(pt: Point, tool: Tool = this.tool, pressure?: number): CanvasElement {
    const id = newId();
    const style = this.currentStyle;
    const base = {
      id,
      x: pt.x,
      y: pt.y,
      width: 0,
      height: 0,
      stroke: style.stroke,
      strokeWidth: style.strokeWidth,
      strokeStyle: style.strokeStyle,
      fill: style.fill,
      fillStyle: style.fill === "transparent" ? ("none" as const) : style.fillStyle === "none" ? "solid" : style.fillStyle,
      fillOpacity: style.fillOpacity ?? 1,
      roundness: style.roundness,
      opacity: style.opacity,
      zIndex: this.elements.length,
    };
    const start = this.snapPoint(pt);
    switch (tool) {
      case "rectangle":
        return { ...base, type: "rectangle", x: start.x, y: start.y };
      case "diamond":
        return { ...base, type: "diamond", x: start.x, y: start.y };
      case "circle":
        return { ...base, type: "circle", x: start.x, y: start.y };
      case "frame":
        return { ...base, type: "frame", x: start.x, y: start.y, title: "Frame" };
      case "arrow":
        return {
          ...base,
          type: "arrow",
          startX: pt.x,
          startY: pt.y,
          endX: pt.x,
          endY: pt.y,
          routing: style.arrowRouting || "straight",
          arrowHeadStart: style.arrowHeadStart || "none",
          arrowHeadEnd: style.arrowHeadEnd || "arrow",
          animated: style.arrowAnimated || false,
        } as ArrowElement;
      case "line":
        const lineRouting = style.lineRouting || "straight";
        return {
          ...base,
          type: "line",
          startX: start.x,
          startY: start.y,
          endX: start.x,
          endY: start.y,
          routing: lineRouting,
          bendOffset: lineRouting === "curved" ? undefined : 0,
        } as LineElement;
      case "pencil":
      default:
        return {
          ...base,
          type: "pencil",
          points: [{ ...pt, ...(pressure === undefined ? {} : { pressure }) }],
          inkStyle: style.inkStyle || "fountain",
        };
    }
  }

  private updateDraft(pt: Point, pressure?: number) {
    const d = this.draft;
    if (!d) return;
    const origin = d.type === "arrow" || d.type === "line"
      ? { x: d.startX, y: d.startY }
      : this.gesture?.kind === "draft" ? this.gesture.origin : { x: d.x, y: d.y };
    const target = this.snapPoint(pt);

    if (d.type === "pencil") {
      // Draft points are transient and unshared until pointerup commits this stroke.
      // Append in place so a long fast stroke does not copy its entire path on every move.
      const last = d.points[d.points.length - 1];
      const distance = last ? Math.hypot(pt.x - last.x, pt.y - last.y) : 0;
      // Sub-pixel samples add weight without improving the visible line.
      if (!last || distance >= 0.35) {
        const nextPressure = pressure ?? last?.pressure;
        d.points.push({ x: pt.x, y: pt.y, ...(nextPressure === undefined ? {} : { pressure: nextPressure }) });
      }
      return;
    }

    if (d.type === "arrow" || d.type === "line") {
      const startShapeId = this.gesture?.kind === "draft" ? this.gesture.startShapeId : undefined;
      const startShape = startShapeId ? this.elements.find(el => el.id === startShapeId) : undefined;
      // Exclude the source so leaving its connection control cannot snap back to itself.
      const snap = this.findAttachment(pt, startShape ? this.boundsCenter(startShape) : origin, startShapeId || d.startBinding?.elementId);
      let next: ArrowElement | LineElement;
      if (snap) {
        this.hoveredAnchors = snap.all;
        this.snapTarget = { anchor: snap.anchor };
        next = { ...d, endX: snap.x, endY: snap.y, endBinding: { elementId: snap.elementId, anchor: snap.anchor } };
      } else {
        this.hoveredAnchors = startShape ? getElementAnchors(startShape) : [];
        this.snapTarget = null;
        const end = this.shiftDown ? this.constrainAngle(origin, pt) : pt;
        next = { ...d, endX: end.x, endY: end.y, endBinding: undefined } as ArrowElement | LineElement;
      }
      if (startShape && this.hitElement(startShape, pt, 7 / this.zoom)) {
        // Still inside the starting shape: stay unattached so a click there draws nothing.
        const from = this.gesture?.kind === "draft" ? this.gesture.origin : origin;
        next = { ...next, startX: from.x, startY: from.y, startBinding: undefined };
      } else if (startShape) {
        const start = this.facingAnchor(startShape, { x: next.endX, y: next.endY });
        if (start) next = { ...next, startX: start.x, startY: start.y, startBinding: { elementId: startShape.id, anchor: start.anchor } };
      }
      this.draft = next;
      return;
    }

    // Shapes: drag from origin to pointer, optionally forcing a square / circle.
    let dx = target.x - origin.x;
    let dy = target.y - origin.y;
    if (this.shiftDown) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      dx = Math.sign(dx || 1) * side;
      dy = Math.sign(dy || 1) * side;
    }
    const x = dx >= 0 ? origin.x : origin.x + dx;
    const y = dy >= 0 ? origin.y : origin.y + dy;
    this.draft = { ...d, x, y, width: Math.abs(dx), height: Math.abs(dy) } as CanvasElement;
    this.guides = smartGuides(getElementBounds(this.draft), this.elements.filter(el => el.type !== "arrow" && el.type !== "line" && el.type !== "frame").map(el => getElementBounds(el)), this.zoom, false).guides;
  }

  private constrainAngle(origin: Point, pt: Point): Point {
    const dx = pt.x - origin.x;
    const dy = pt.y - origin.y;
    const dist = Math.hypot(dx, dy);
    const step = Math.PI / 4;
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    return { x: origin.x + Math.cos(angle) * dist, y: origin.y + Math.sin(angle) * dist };
  }

  private selectCreatedElement(id: string) {
    this.tool = "select";
    this.selectedIds = new Set([id]);
    this.updateCursor();
    this.emitTool();
  }

  private finishClickDraft() {
    this.gesture = null;
    this.guides = [];
    this.snapTarget = null;
    this.hoveredAnchors = [];
    this.finishDraft();
    this.updateCursor();
    this.requestRender();
  }

  private finishDraft() {
    const d = this.draft;
    this.draft = null;
    this.inkTip = null;
    if (!d) return;

    let keep: boolean;
    let finalEl: CanvasElement = d;
    if (d.type === "pencil") {
      keep = d.points.length >= (this.pencilDotsEnabled ? 1 : 2);
      const b = getElementBounds(d);
      finalEl = { ...d, x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY };
    } else if (d.type === "arrow" || d.type === "line") {
      keep = Math.hypot(d.endX - d.startX, d.endY - d.startY) > MIN_SIZE;
      if (keep) {
        let final = syncLineBox(d);
        if (final.type === "line" && final.routing === "curved" && final.bendOffset === undefined) {
          final = {
            ...final,
            bendOffset: Math.round(Math.max(22, Math.min(65, Math.hypot(final.endX - final.startX, final.endY - final.startY) * 0.22))),
          };
        }
        finalEl = final;
      }
    } else {
      keep = d.width > MIN_SIZE && d.height > MIN_SIZE;
    }

    if (keep) {
      this.elements = [...this.elements, finalEl];
      // Freehand remains ready for the next stroke, without selection chrome.
      if (finalEl.type === "pencil" && this.tool === "pencil") this.selectedIds.clear();
      else this.selectCreatedElement(finalEl.id);
    }
    this.commit();
  }

  private moveSelection(pt: Point) {
    const g = this.gesture;
    if (!g || g.kind !== "move") return;
    const rawDx = pt.x - g.origin.x;
    const rawDy = pt.y - g.origin.y;
    const dx = this.snapToGrid ? Math.round(rawDx / SNAP_GRID) * SNAP_GRID : rawDx;
    const dy = this.snapToGrid ? Math.round(rawDy / SNAP_GRID) * SNAP_GRID : rawDy;
    if (!g.moved && Math.hypot(rawDx, rawDy) * this.zoom < 3) return;
    if (g.duplicate && !g.duplicated && !g.moved) {
      if (!this.altDown) g.duplicate = false;
      else {
        if (Math.hypot(rawDx, rawDy) * this.zoom < 4) return;
        const originals = [...g.snapshots.values()];
        const copies = this.cloneElements(originals, 0);
        this.elements = [...this.elements, ...copies];
        this.selectedIds = new Set(copies.filter((_, index) => g.originalSelection.has(originals[index].id)).map(el => el.id));
        g.snapshots = new Map(copies.map(el => [el.id, el])); this.canvas.style.cursor = "copy"; g.duplicated = true; g.soloId = null;
        this.emitSelection();
      }
    }
    g.moved = true;

    const movedIds = new Set(g.snapshots.keys());
    let moved = this.elements.map((el) => {
      const snap = g.snapshots.get(el.id);
      return snap ? translateElement(snap, dx, dy, movedIds) : el;
    });
    const shapes = moved.filter(el => this.selectedIds.has(el.id) && el.type !== "arrow" && el.type !== "line");
    const bounds = unionBounds(shapes.map(el => getElementBounds(el)));
    if (bounds) {
      const others = moved.filter(el => !movedIds.has(el.id) && el.type !== "arrow" && el.type !== "line" && el.type !== "frame").map(el => getElementBounds(el));
      const result = smartGuides(bounds, others, this.zoom, !this.altDown && !this.snapToGrid);
      this.guides = result.guides;
      if (result.dx || result.dy) moved = moved.map(el => movedIds.has(el.id) ? translateElement(el, result.dx, result.dy, movedIds) : el);
    } else this.guides = [];
    this.elements = resolveBindings(moved, movedIds);
  }

  private resizeSelection(pt: Point) {
    const g = this.gesture;
    if (!g || g.kind !== "resize") return;
    if (!g.moved && Math.hypot(pt.x - g.origin.x, pt.y - g.origin.y) * this.zoom < 3) return;
    g.moved = true;
    const snapshot = g.snapshot;
    const bounds = getElementBounds(snapshot);
    const tightText = snapshot.type === "text" && !snapshot.textBox && !snapshot.isDocCard && !snapshot.isCodeCard && snapshot.fill === "transparent";
    const r = snapshot.type === "pencil" || snapshot.type === "icon" || tightText ? { x: bounds.minX, y: bounds.minY, w: bounds.maxX - bounds.minX, h: bounds.maxY - bounds.minY } : normalizeRect(snapshot);
    const dx = pt.x - g.origin.x, dy = pt.y - g.origin.y;
    let x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
    if (g.handle.includes("w")) x0 = Math.min(this.snapPoint({ x: r.x + dx, y: r.y }).x, x1 - MIN_SIZE);
    if (g.handle.includes("e")) x1 = Math.max(this.snapPoint({ x: r.x + r.w + dx, y: r.y }).x, x0 + MIN_SIZE);
    if (g.handle.includes("n")) y0 = Math.min(this.snapPoint({ x: r.x, y: r.y + dy }).y, y1 - MIN_SIZE);
    if (g.handle.includes("s")) y1 = Math.max(this.snapPoint({ x: r.x, y: r.y + r.h + dy }).y, y0 + MIN_SIZE);

    const id = snapshot.id;
    // Content and minimum dimensions can force a larger box than the pointer requested.
    const anchorBox = (box: TextElement | StickyElement) => ({
      ...box,
      x: g.handle.includes("w") ? x1 - box.width : x0,
      y: g.handle.includes("n") ? y1 - box.height : y0,
    });
    const resized = this.elements.map(el => {
      if (el.id !== id) return el;
      if (dx === 0 && dy === 0) return snapshot;
      const rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      if (snapshot.type === "pencil") return { ...snapshot, ...rect, points: snapshot.points.map(p => ({ ...p, x: x0 + (p.x - r.x) * rect.width / Math.max(r.w, 1), y: y0 + (p.y - r.y) * rect.height / Math.max(r.h, 1) })) };
      if (snapshot.type === "text") {
        if (snapshot.isCodeCard) {
          const width = Math.max(MIN_CODE_WIDTH, rect.width), height = Math.max(MIN_CODE_HEIGHT, rect.height);
          return { ...snapshot, codeAutoSize: false, width, height,
            x: g.handle.includes("w") ? r.x+r.w-width : r.x,
            y: g.handle.includes("n") ? r.y+r.h-height : r.y };
        }
        if (snapshot.textBox || snapshot.isDocCard) return anchorBox(this.remeasureText({...snapshot, ...rect}));
        const horizontal = g.handle.includes("w") || g.handle.includes("e");
        const vertical = g.handle.includes("n") || g.handle.includes("s");
        const scale = horizontal && vertical ? Math.max(rect.width / Math.max(r.w, 1), rect.height / Math.max(r.h, 1)) : horizontal ? rect.width / Math.max(r.w, 1) : rect.height / Math.max(r.h, 1);
        const text = this.remeasureText({ ...snapshot, fontSize: Math.max(8, Math.min(512, snapshot.fontSize * scale)) });
        if (tightText) {
          const ink = getElementBounds(text);
          const x = g.handle.includes("w") ? r.x + r.w - (ink.maxX - ink.minX) : r.x;
          const y = g.handle.includes("n") ? r.y + r.h - (ink.maxY - ink.minY) : r.y;
          return { ...text, x: text.x + x - ink.minX, y: text.y + y - ink.minY };
        }
        return { ...text, x: g.handle.includes("w") ? r.x + r.w - text.width : r.x, y: g.handle.includes("n") ? r.y + r.h - text.height : r.y };
      }
      if (snapshot.type === "icon") {
        const horizontal=g.handle.includes("w")||g.handle.includes("e"),vertical=g.handle.includes("n")||g.handle.includes("s");
        const scale=horizontal&&vertical?Math.max(rect.width/Math.max(r.w,1),rect.height/Math.max(r.h,1)):horizontal?rect.width/Math.max(r.w,1):rect.height/Math.max(r.h,1);
        const left=g.handle.includes("w")?r.x+r.w-r.w*scale:r.x,top=g.handle.includes("n")?r.y+r.h-r.h*scale:r.y;
        return {...snapshot,width:snapshot.width*scale,height:snapshot.height*scale,x:left-(bounds.minX-snapshot.x)*scale,y:top-(bounds.minY-snapshot.y)*scale};
      }
      if (snapshot.type === "image" && !this.shiftDown) {
        const horizontal=g.handle.includes("w")||g.handle.includes("e"),vertical=g.handle.includes("n")||g.handle.includes("s");
        const scale=horizontal&&vertical?Math.max(rect.width/Math.max(r.w,1),rect.height/Math.max(r.h,1)):horizontal?rect.width/Math.max(r.w,1):rect.height/Math.max(r.h,1),width=r.w*scale,height=r.h*scale;
        return {...snapshot,width,height,x:g.handle.includes("w")?r.x+r.w-width:r.x,y:g.handle.includes("n")?r.y+r.h-height:r.y};
      }
      if (snapshot.type === "sticky") return anchorBox(this.fitSticky({ ...snapshot, ...rect }));
      return { ...snapshot, ...rect };
    });
    this.elements = resolveBindings(resized, new Set([id]));
    const current = this.elements.find(el => el.id === id);
    this.guides = current ? smartGuides(getElementBounds(current), this.elements.filter(el => el.id !== id && !(el.type === "text" && el.containerId === id) && el.type !== "arrow" && el.type !== "line" && el.type !== "frame").map(el => getElementBounds(el)), this.zoom, false).guides : [];
  }

  private moveEndpoint(pt: Point) {
    const g = this.gesture;
    if (!g || g.kind !== "endpoint") return;
    if (!g.moved && Math.hypot(pt.x - g.origin.x, pt.y - g.origin.y) * this.zoom < 3) return;
    g.moved = true;
    const el = g.snapshot;
    const id = el.id;

    if (g.handle === "mid") {
      if (el.type === "arrow" && el.label) {
        const mid = computeArrowPath(el, this.elements).midPt;
        pt = {x:mid.x + pt.x - g.origin.x,y:mid.y + pt.y - g.origin.y};
      }
      const routing = el.type === "arrow" ? el.routing || el.elbow || "straight" : (el.bendOffset === 0 ? "straight" : (el.routing || (el.bendOffset ? "curved" : "straight")));
      let bendOffset = el.bendOffset;
      if (routing === "curved" || routing === "straight") {
        const mx = (el.startX + el.endX) / 2;
        const my = (el.startY + el.endY) / 2;
        const dx = el.endX - el.startX;
        const dy = el.endY - el.startY;
        const dist = Math.hypot(dx, dy) || 1;
        // The quadratic midpoint sits halfway between the chord and control point.
        // Double the pointer displacement so the visible handle follows the drag.
        bendOffset = 2 * ((pt.x - mx) * (-dy / dist) + (pt.y - my) * (dx / dist));
      } else if (routing === "elbow") {
        const horizontal = Math.abs(el.endX - el.startX) >= Math.abs(el.endY - el.startY);
        bendOffset = horizontal ? pt.x - el.startX : pt.y - el.startY;
      }
      const nextRouting = routing === "straight" ? "curved" : routing;
      this.elements = this.elements.map((e) => (e.id === id ? (e.type === "line" ? { ...e, routing: nextRouting, bendOffset } : { ...e, routing: nextRouting, elbow: nextRouting, bendOffset } as CanvasElement) : e));
      return;
    }

    const isStart = g.handle === "start";
    const opposite = isStart ? { x: el.endX, y: el.endY } : { x: el.startX, y: el.startY };
    const snap = this.findAttachment(pt, opposite, id);
    let x: number;
    let y: number;
    let binding: { elementId: string; anchor: AnchorPosition } | undefined;
    if (snap) {
      x = snap.x;
      y = snap.y;
      binding = { elementId: snap.elementId, anchor: snap.anchor };
      this.hoveredAnchors = snap.all;
      this.snapTarget = { anchor: snap.anchor };
    } else {
      const p = this.snapPoint(pt);
      x = p.x;
      y = p.y;
      this.hoveredAnchors = [];
      this.snapTarget = null;
    }

    this.elements = this.elements.map((e) => {
      if (e.id !== id) return e;
      if (e.type === "arrow" || e.type === "line") {
        const next = isStart
          ? { ...e, startX: x, startY: y, startBinding: binding }
          : { ...e, endX: x, endY: y, endBinding: binding };
        return syncLineBox(next as ArrowElement);
      }
      return e;
    });
  }

  private updateMarquee(pt: Point) {
    const g = this.gesture;
    if (!g || g.kind !== "marquee") return;
    const rect: Bounds = {
      minX: Math.min(g.start.x, pt.x),
      minY: Math.min(g.start.y, pt.y),
      maxX: Math.max(g.start.x, pt.x),
      maxY: Math.max(g.start.y, pt.y),
    };
    this.marqueeRect = rect;
    const next = new Set(g.base);
    for (const el of this.elements) {
      const b = getElementBounds(el);
      const hit = b.maxX >= rect.minX && b.minX <= rect.maxX && b.maxY >= rect.minY && b.minY <= rect.maxY;
      // Dragging out a box inside a frame or large shape selects what the box touches, not its surroundings.
      const encloses = b.minX < rect.minX && b.maxX > rect.maxX && b.minY < rect.minY && b.maxY > rect.maxY;
      if (hit && !encloses) next.add(el.id);
    }
    // Trackpads report moves at display rate; only re-render React when the selection changes.
    const changed = next.size !== this.selectedIds.size || [...next].some(id => !this.selectedIds.has(id));
    this.selectedIds = next;
    if (changed) this.emitSelection();
  }

  private eraseAt(pt: Point) {
    const g = this.gesture;
    if(!g||g.kind!=="erase")return;
    const radius=Math.min(Number.MAX_VALUE/4,this.eraserSize/(2*this.zoom)),distance=Math.hypot(pt.x-g.last.x,pt.y-g.last.y);
    const steps=Math.max(1,Math.ceil(distance/Math.max(2/this.zoom,Math.min(radius/2,16/this.zoom))));
    const ids=new Set<string>();
    for(const el of this.elements){
      if(el.isLocked)continue;
      const drawing=["pencil","line","arrow"].includes(el.type);
      if(this.eraserMode==="drawings"&&!drawing||this.eraserMode==="objects"&&drawing)continue;
      for(let i=0;i<=steps;i++){
        const p={x:g.last.x+(pt.x-g.last.x)*i/steps,y:g.last.y+(pt.y-g.last.y)*i/steps};
        if(this.hitElement(el,p,radius)){ids.add(el.id);break;}
      }
    }
    g.last=pt;if(!ids.size)return;
    const removing=this.withContainedText(ids);
    this.elements=pruneBindings(this.elements.filter(el=>!removing.has(el.id)||el.isLocked));
    for(const id of removing)this.selectedIds.delete(id);
    g.erased=true;
    this.emitSelection();
    this.requestRender();
  }

  // --- Cursor ----------------------------------------------------------------------

  private updateHoverCursor(pt: Point) {
    this.hoveredAnchors = [];
    this.snapTarget = null;
    if (this.readOnly || this.spaceDown || this.tool === "hand") {
      this.updateCursor(); this.requestRender(); return;
    }
    const selected = this.getSelectedElements();
    const handle = this.tool === "select" && selected.length === 1 ? this.handleAt(selected[0], pt) : null;
    if (handle) {
      this.canvas.style.cursor = HANDLE_CURSOR[handle];
    } else if (this.tool === "arrow" || this.tool === "line") {
      const snap = this.findAttachment(pt, pt);
      this.hoveredAnchors = snap?.all ?? [];
      this.snapTarget = snap ? { anchor: snap.anchor } : null;
      this.updateCursor();
    } else if (this.tool === "select") {
      const activeConnectable = this.getActiveConnectable(pt);
      const connHandle = activeConnectable
        ? getConnectorHandles(activeConnectable, this.zoom).find(h => Math.hypot(pt.x - h.x, pt.y - h.y) <= 12 / this.zoom)
        : null;
      const snap = selected.length === 1 ? this.findNearestAnchor(pt, undefined, selected[0].id) : null;
      this.snapTarget = connHandle ? { anchor: connHandle.anchor } : snap && Math.hypot(pt.x - snap.x, pt.y - snap.y) < 7 / this.zoom ? { anchor: snap.anchor } : null;
      this.canvas.style.cursor = this.snapTarget ? "crosshair" : this.hitTest(pt) ? "move" : "default";
    } else this.updateCursor();
    this.requestRender();
  }

  private updateCursor() {
    if ((this.readOnly && this.tool !== "highlighter") || this.gesture?.kind === "pan" || this.spaceDown) {
      this.canvas.style.cursor = this.gesture?.kind === "pan" ? "grabbing" : "grab";
      return;
    }
    switch (this.tool) {
      case "select":
        this.canvas.style.cursor = "default";
        break;
      case "hand":
        this.canvas.style.cursor = "grab";
        break;
      case "eraser":
        this.canvas.style.cursor = "none";
        break;
      case "text":
        this.canvas.style.cursor = "text";
        break;
      default:
        this.canvas.style.cursor = "crosshair";
    }
  }

  // --- Keyboard ---------------------------------------------------------------------

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return !!target.closest("input, textarea, select, button, a[href], [contenteditable]:not([contenteditable='false']), [role='button'], [role='separator']");
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.keyboardEnabled) return;
    if (e.isComposing || this.isTypingTarget(e.target) || document.querySelector("dialog[open]")) return;
    this.shiftDown = e.shiftKey;
    this.altDown = !!e.altKey;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const sizeDelta = textSizeShortcut(e);
    if (sizeDelta && !this.readOnly) {
      e.preventDefault();
      this.changeFontSize(sizeDelta);
      return;
    }

    if (e.code === "Space" && !e.repeat) {
      this.spaceDown = true;
      this.updateCursor();
      e.preventDefault();
      return;
    }

    if (this.readOnly) {
      if (key === "j" && !mod && !e.altKey) this.setTool("highlighter");
      else if (key === "v" && !mod && !e.altKey) this.setTool("hand");
      else if (key === "+" || key === "=") { e.preventDefault(); this.zoomIn(); }
      else if (key === "-") { e.preventDefault(); this.zoomOut(); }
      return;
    }
    if (e.shiftKey && !mod && !e.altKey && !this.gesture) {
      if (e.code === "Digit1" || key === "1" || key === "!") { e.preventDefault(); this.fitToContent(); return; }
      if (e.code === "Digit2" || key === "2" || key === "@") { e.preventDefault(); this.fitToSelection(); return; }
    }
    if (mod) {
      switch (key) {
        case "b": case "i": case "u":
          e.preventDefault(); this.toggleTextFormatting(key === "b" ? "bold" : key === "i" ? "italic" : "underline"); return;
        case "x":
          if (e.shiftKey) { e.preventDefault(); this.toggleTextFormatting("strikethrough"); return; }
          e.preventDefault(); this.cutSelection(); return;
        case "z":
          e.preventDefault();
          if (e.shiftKey) this.redo();
          else this.undo();
          return;
        case "y":
          e.preventDefault();
          this.redo();
          return;
        case "a":
          e.preventDefault();
          this.selectAll();
          return;
        case "d":
          e.preventDefault();
          this.duplicateSelected();
          return;
        case "c":
          e.preventDefault();
          this.copySelection();
          return;
        case "v":
          e.preventDefault();
          this.paste();
          return;
        case "=":
        case "+":
          e.preventDefault();
          this.zoomIn();
          return;
        case "-":
          e.preventDefault();
          this.zoomOut();
          return;
        case "0":
          e.preventDefault();
          this.resetZoom();
          return;
        case "]":
          e.preventDefault();
          this.bringToFront();
          return;
        case "[":
          e.preventDefault();
          this.sendToBack();
          return;
      }
      return;
    }

    switch (e.key) {
      case "Delete":
      case "Backspace":
        if (this.selectedIds.size > 0) {
          e.preventDefault();
          this.deleteSelected();
        }
        return;
      case "Escape":
        if (this.gesture?.kind === "draft" && this.gesture.clickMode) { e.preventDefault(); this.finishClickDraft(); return; }
        this.cancelGesture();
        this.selectedIds.clear();
        this.emitSelection();
        this.setTool("select");
        return;
      case "ArrowUp":
      case "ArrowDown":
      case "ArrowLeft":
      case "ArrowRight":
        if (this.selectedIds.size > 0) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          const ids = this.selectedIds;
          const moved = this.elements.map((el) => (ids.has(el.id) ? translateElement(el, dx, dy, ids) : el));
          this.elements = resolveBindings(moved, ids);
          this.commit();
        }
        return;
      case "1":
        if (e.shiftKey) this.fitToContent();
        return;
    }

    if (e.altKey) return;
    switch (key) {
      case "v":
        this.setTool("select");
        break;
      case "h":
        this.setTool("hand");
        break;
      case "r":
        this.setTool("rectangle");
        break;
      case "d":
        this.setTool("diamond");
        break;
      case "o":
        this.setTool("circle");
        break;
      case "a":
        this.setTool("arrow");
        break;
      case "l":
        this.setTool("line");
        break;
      case "j":
        this.setTool("highlighter");
        break;
      case "p":
        this.setTool("pencil");
        break;
      case "c":
        this.setTool("code");
        break;
      case "t":
        this.setTool("text");
        break;
      case "n":
        this.setTool("doc");
        break;
      case "s":
        this.setTool("sticky");
        break;
      case "f":
        this.setTool("frame");
        break;
      case "k":
        this.setTool("eyedropper");
        break;
      case "e":
        this.setTool("eraser");
        break;
      case "i":
        this.onOpenIconPicker?.();
        break;
      case "+":
      case "=":
        this.zoomIn();
        break;
      case "-":
        this.zoomOut();
        break;
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.shiftDown = e.shiftKey;
    this.altDown = !!e.altKey;
    if (e.code === "Space") {
      this.spaceDown = false;
      this.updateCursor();
    }
  };

  // --- History ------------------------------------------------------------------------

  /** Records the current elements as an undo step. Returns true if they changed. */
  private pushHistory(): boolean {
    const snapshot = JSON.stringify(this.elements);
    if (this.undoStack[this.undoStack.length - 1] === snapshot) return false;
    this.undoStack.push(snapshot);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    return true;
  }

  /** Finishes a user edit: records history, persists, and refreshes the UI. */
  private commit() {
    const trackingLocal=!!this.collaborativeLocalHistory;
    const localBefore=trackingLocal?JSON.stringify(this.committedElements.filter(isLocalAsset)):"",localAfter=trackingLocal?JSON.stringify(this.elements.filter(isLocalAsset)):"";
    const localChanged=!!this.collaborativeLocalHistory&&localBefore!==localAfter;
    const sharedChanged=trackingLocal&&JSON.stringify(this.committedElements.filter(el=>!isLocalAsset(el)))!==JSON.stringify(this.elements.filter(el=>!isLocalAsset(el)));
    if(localChanged){this.collaborativeLocalHistory?.stop();this.collaborativeLocalHistory?.clearRedo();}
    this.committedElements = [...this.elements];
    const changed = this.pushHistory();
    if (changed) this.onChange?.(this.elements);
    if(changed&&localChanged){this.localAssetUndo.push({before:localBefore,after:localAfter,depth:this.collaborativeLocalHistory!.state().undo,shared:sharedChanged});if(this.localAssetUndo.length>HISTORY_LIMIT)this.localAssetUndo.shift();this.localAssetRedo=[];this.collaborativeLocalHistory?.stop();}
    else if(changed)this.localAssetRedo=[];
    this.emitSelection();
    this.emitHistory();
    this.requestRender();
  }

  public undo() {
    if (this.gesture) this.cancelGesture();
    if (this.collaborativeUndo) {
      const action=this.localAssetUndo.at(-1);
      if(action&&this.collaborativeLocalHistory&&this.collaborativeLocalHistory.state().undo<=action.depth){this.localAssetUndo.pop();this.localAssetRedo.push(action);this.restoreLocalAssets(action.before);if(action.shared)this.collaborativeUndo();}
      else this.collaborativeUndo();return;
    }
    if (this.undoStack.length <= 1) return;
    this.redoStack.push(this.undoStack.pop()!);
    this.restoreSnapshot(this.undoStack[this.undoStack.length - 1]);
  }

  public redo() {
    if (this.gesture) this.cancelGesture();
    if (this.collaborativeRedo) {
      const action=this.localAssetRedo.at(-1),priorDepth=action? action.depth-(action.shared?1:0):0;
      if(action&&this.collaborativeLocalHistory&&this.collaborativeLocalHistory.state().undo>=priorDepth){this.localAssetRedo.pop();this.localAssetUndo.push(action);this.restoreLocalAssets(action.after);if(action.shared)this.collaborativeRedo();}
      else this.collaborativeRedo();return;
    }
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(next);
    this.restoreSnapshot(next);
  }

  private restoreLocalAssets(snapshot: string) {
    this.collaborativeLocalHistory?.stop();this.elements=[...this.elements.filter(el=>!isLocalAsset(el)),...JSON.parse(snapshot)].sort((a,b)=>a.zIndex-b.zIndex||a.id.localeCompare(b.id));this.committedElements=[...this.elements];this.selectedIds.clear();this.onChange?.(this.elements);this.emitSelection();this.emitHistory();this.requestRender();
  }

  private restoreSnapshot(snapshot: string) {
    this.elements = JSON.parse(snapshot) as CanvasElement[];
    this.committedElements = [...this.elements];
    this.selectedIds = new Set([...this.selectedIds].filter((id) => this.elements.some((e) => e.id === id)));
    this.onChange?.(this.elements);
    this.emitSelection();
    this.emitHistory();
    this.requestRender();
  }

  public canUndo(): boolean {
    return this.undoStack.length > 1;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // --- Emitters -------------------------------------------------------------------

  private emitSelection() {
    this.onSelectionChange?.(this.getSelectedElements());
  }

  private emitTool() {
    this.onToolChange?.(this.tool);
  }

  private emitHistory() {
    this.onHistoryChange?.(this.canUndo(), this.canRedo());
  }

  // --- Lifecycle ----------------------------------------------------------------------

  private attachEventListeners() {
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerCancel);
    this.canvas.addEventListener("lostpointercapture", this.onLostPointerCapture);
    window.addEventListener("blur", this.onWindowBlur);
    window.addEventListener("pointermove", this.onWindowPointerMove, true);
    window.addEventListener("pointerup", this.onWindowPointerUp, true);
    window.addEventListener("pointercancel", this.onPointerCancel, true);
    this.canvas.addEventListener("contextmenu", this.onContextMenu);
    this.canvas.addEventListener("dblclick", this.onDoubleClick);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("gesturestart", this.onGestureStart, { passive: false });
    this.canvas.addEventListener("gesturechange", this.onGestureChange, { passive: false });
    this.canvas.addEventListener("gestureend", this.onGestureEnd, { passive: false });
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
  }

  public destroy() {
    this.destroyed = true;
    this.pixelRatioQuery?.removeEventListener?.("change", this.onPixelRatioChange);
    clearTimeout(this.highlightTimer); this.highlights = []; this.remoteHighlights.clear(); this.onHighlightChange = undefined;
    this.gesture = null;
    this.releasePointer();
    if (this.animFrameId !== null) cancelAnimationFrame(this.animFrameId);
    this.animFrameId = null;
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerCancel);
    this.canvas.removeEventListener("lostpointercapture", this.onLostPointerCapture);
    window.removeEventListener("blur", this.onWindowBlur);
    window.removeEventListener("pointermove", this.onWindowPointerMove, true);
    window.removeEventListener("pointerup", this.onWindowPointerUp, true);
    window.removeEventListener("pointercancel", this.onPointerCancel, true);
    this.canvas.removeEventListener("contextmenu", this.onContextMenu);
    this.canvas.removeEventListener("dblclick", this.onDoubleClick);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("gesturestart", this.onGestureStart);
    this.canvas.removeEventListener("gesturechange", this.onGestureChange);
    this.canvas.removeEventListener("gestureend", this.onGestureEnd);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
  }
}

// Re-exported so callers that build labels or viewport text can use the same font helper.
export { setFont, ACCENT };
