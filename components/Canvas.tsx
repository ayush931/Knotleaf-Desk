"use client";
import { RangeTextEditor } from "./RangeTextEditor";
import { editableCaretBounds, type TextChange } from "@/lib/editableText";
import { clearRangeOverrides, editRanges, formatRange, rangeStyleAt, rangeFormattingState, FORMAT_KEYS, type FormattingState } from "@/draw/textRanges";
import { canvasBackground, canvasElementAppearance, neutralInk } from "@/draw/canvasAppearance";
import { stepCanvasFontSize, textSizeShortcut } from "@/lib/textShortcuts";
import { usePointerDrag } from "@/lib/usePointerDrag";
import { sceneFontFamilies } from "@/draw/fonts";

import {
  Heading1, List, ListOrdered, CheckSquare, Quote, Check, PanelsTopLeft, Bug, Download, X,
  Circle, Columns2, FileText, Grid3X3,
  LayoutTemplate, Magnet, Maximize2, Minus, Moon, MousePointer2, NotebookPen,
  Palette, Play, Redo2, Scan, Shapes, Sparkles, Square, Sun,
  Undo2, Workflow,
} from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import type { RoomMessage, RoomChatProps } from "@/lib/roomChat";
import { importLocalFile, cleanupImportedMarkdown, downloadImportedMarkdown } from "@/lib/markdownImports";
import { touchMarkdownFile, getMarkdownFile, markdownDownloadBlob, type ImportOptions, type MarkdownFileInfo } from "@/lib/markdownFiles";
import type { MarkdownView } from "@/lib/markdownWorkspace";
import { FileImportController, type FileImportHandle } from "./FileImportController";
import { MarkdownFileLibrary } from "./MarkdownFileLibrary";
import { loadPreferences, savePreferences } from "@/lib/preferences";
import { isLocalAsset } from "@/lib/localAssets.mjs";
import { prepareAssets, downloadAttachment } from "@/lib/assetUpload";
import { RoomSession, type Collaborator } from "@/lib/collaboration";
import { getRoomServerUrl, checkRoomAvailable, RoomExpiredError, roomInviteUrl } from "@/lib/roomConnection";
import { createRoomFromBoard, scheduleRoomWarmup } from "@/lib/roomCreation";
import { isLightBackground } from "@/lib/background.mjs";
import { useCanvasFocus } from "@/lib/useCanvasFocus";
import { Classroom } from "./Classroom";
import { CollaborationPanel } from "./CollaborationPanel";
import { extendRoomHostAccess } from "@/lib/roomAccess";
import { ROOM_LIFETIME_TEXT } from "@/lib/roomExpiry.mjs";
import { CanvasEngine } from "@/draw/CanvasEngine";
import { loadCanvasFonts, setFont, layoutDocument, uiAccent, arrowLabelLayout, arrowLabelColors, ARROW_LABEL_FONT_SIZE, ARROW_LABEL_LINE_HEIGHT } from "@/draw/renderer";
import { fontCssStack } from "@/draw/fonts";
import { isColorTool, colorToolForElement, rememberToolColors, type ColorTool } from "@/draw/toolColors";
import type { CodeViewState } from "@/draw/codeLayout";
import { inlineEditorLayout } from "@/draw/inlineEditorLayout";
import {
  Tool,
  ViewMode,
  CanvasElement,
  Theme,
  GridType,
  Board,
  BoardSummary,
  ElementStyleProps,
  InlineTextState,
} from "@/draw/types";
import {
  getWorkspaces,
  createWorkspace,
  moveBoardToWorkspace,
  getOrCreateDefaultBoard,
  getOrCreatePersonalBoard,
  getBoard,
  isRoomBoardId,
  saveBoard,
  getAllBoards,
  createBoard,
  clearBoard,
  duplicateBoard,
  deleteBoard,
  importBoardFile,
  setActiveBoardId,
} from "@/lib/storage";
import { exportToSvg } from "@/draw/svgExport";
import { exportToDrawio } from "@/draw/drawioExport";
import { exportToRaster, type RasterFormat, copyPngToClipboard, exportToJson, exportNotesToMarkdown, exportProjectFile } from "@/draw/export";
import { TEMPLATES, type TemplateDefinition } from "@/draw/templatesData";
import { COLOR_MOODS, PREMIUM_STROKES } from "@/lib/premiumPalette";
import { BoardHeader } from "./BoardHeader";
const TaskWorkspace = React.lazy(() => import("./TaskWorkspace").then(module => ({ default: module.TaskWorkspace })));
const WritingWorkspace = React.lazy(() => import("./WritingWorkspace").then(module => ({ default: module.WritingWorkspace })));
const PresentationWorkspace = React.lazy(() => import("./PresentationWorkspace").then(module => ({ default: module.PresentationWorkspace })));
const LargeMarkdownNotes = React.lazy(() => import("./LargeMarkdownNotes").then(module => ({ default: module.LargeMarkdownNotes })));
const DocEditor = React.lazy(() => import("./DocEditor").then(module => ({ default: module.DocEditor })));
import { EraserControls, type EraserMode } from "./EraserControls";
import { TOOL_DEFINITIONS, TopToolbar } from "./TopToolbar";
import { PropertiesPanel } from "./PropertiesPanel";
import { CommandPalette, type CommandTone, type PaletteCommand } from "./CommandPalette";
import { Minimap } from "./Minimap";
import { CanvasWelcome } from "./CanvasWelcome";
import { IconPickerModal } from "./IconPickerModal";
import { TemplatesModal } from "./TemplatesModal";
import { BoardsSidebar } from "./BoardsSidebar";
import { ZoomBar } from "./ZoomBar";
import { CodeEditor } from "./CodeEditor";
import { BoardTools } from "./BoardTools";
import { saveVersion } from "@/lib/boardLibrary";
import { PresentationMode } from "./PresentationMode";
import { NotesThemeContext } from "@/lib/notesThemeContext";
import { Reminders } from "./Reminders";
import { WorkspaceThemes } from "./WorkspaceThemes";
import { WORKSPACE_THEMES, applyWorkspaceTheme, workspacePalette, workspaceThemeStyle } from "@/lib/workspaceThemes";
import { setCanvasUiPalette } from "@/draw/canvasAppearance";
import { SelectionTools } from "./SelectionTools";
import { SelectionActionBar } from "./SelectionActionBar";
import { ShortcutsModal } from "./ShortcutsModal";

const isEditableTarget = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);

function arrowLabelEditorStyle(zoom: number, light: boolean): React.CSSProperties {
  const colors = arrowLabelColors(light ? "light" : "dark");
  return { boxSizing:"border-box", padding:`${6 * zoom}px ${12 * zoom}px`, borderRadius:`${8 * zoom}px`, background:colors.background, color:colors.ink, fontSize:`${ARROW_LABEL_FONT_SIZE * zoom}px`, fontWeight:600, lineHeight:`${ARROW_LABEL_LINE_HEIGHT * zoom}px`, boxShadow:`0 0 0 ${1.25 * zoom}px ${colors.border}` };
}

export function Canvas({ initialRoomId }: { initialRoomId?: string }) {
  const router = useRouter();
  const [preferences] = useState(loadPreferences);
  const [recentColors, setRecentColors] = useState<string[]>(preferences.recentColors);
  const [minimapOpen, setMinimapOpen] = useState(preferences.minimapOpen);
  const [commandOpen, setCommandOpen] = useState(false);
  const [welcomeDismissedFor, setWelcomeDismissedFor] = useState<string | null>(null);
  const [viewport, setViewport] = useState<{ zoom: number; pan: { x: number; y: number } }>({ zoom: 1, pan: { x: 0, y: 0 } });
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const assetInputRef = useRef<HTMLInputElement>(null);
  const assetPending = useRef(false);
  const [assetBusy,setAssetBusy] = useState(false), [assetError,setAssetError] = useState(""), [assetNotice,setAssetNotice] = useState(""), [dragFiles,setDragFiles] = useState(false);
  useEffect(() => {
    if (!assetNotice) return;
    const timer = setTimeout(() => setAssetNotice(""), 2000);
    return () => clearTimeout(timer);
  }, [assetNotice]);
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CanvasEngine | null>(null);
  const inlineTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Board state. boardRef mirrors the latest board so engine callbacks never read a stale copy.
  const [board, setBoard] = useState<Board>(() => {
    if (initialRoomId) {
      const existing = getBoard(initialRoomId);
      if (existing) return existing;
      return createBoard("Shared whiteboard", undefined, "personal", initialRoomId);
    }
    return getOrCreateDefaultBoard();
  });
  const boardRef = useRef(board);
  const sessionRef = useRef<RoomSession | null>(null);
  const [roomMessages, setRoomMessages] = useState<{ roomId?: string; selfId?:number; messages: RoomMessage[] }>({ messages: [] });
  const [roomStatus, setRoomStatus] = useState("connecting");
  const [roomReady, setRoomReady] = useState(!initialRoomId);
  const [roomError, setRoomError] = useState("");
  const [roomAttempt, setRoomAttempt] = useState(0);
  const creatingRoomRef = useRef<Promise<void> | null>(null);
  const [people, setPeople] = useState<Collaborator[]>([]);
  const [workspaces, setWorkspaces] = useState(getWorkspaces);
  const [workspaceId, setWorkspaceId] = useState(board.workspaceId || "personal");
  const viewMode = board.viewMode || "canvas";
  const drawingView = viewMode === "canvas" || viewMode === "split";
  const [notesWidth, setNotesWidth] = useState(preferences.notesWidth);
  const [notesHeight, setNotesHeight] = useState(preferences.notesHeight);
  const [splitBounds, setSplitBounds] = useState({ width: 900, height: 700 });
  const narrowSplit = splitBounds.width < 640;
  const splitRef = useRef<HTMLElement>(null);
  const clampNotesWidth = (width: number) => Math.max(220, Math.min(width, splitBounds.width - 280));
  const beginSplitDrag = usePointerDrag(event => {
    const bounds = splitRef.current?.getBoundingClientRect();
    if (!bounds) return;
    if (narrowSplit) setNotesHeight(Math.max(160, Math.min(event.clientY - bounds.top, bounds.height - 160)));
    else setNotesWidth(clampNotesWidth(event.clientX - bounds.left));
  });
  useEffect(() => {
    const element = splitRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSplitBounds({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);


  const [boardsList, setBoardsList] = useState<BoardSummary[]>(() => getAllBoards());
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [selectedTool, setSelectedTool] = useState<Tool>("select");
  const [eraserSize, setEraserSize] = useState(preferences.eraserSize);
  const [eraserMode, setEraserMode] = useState<EraserMode>(preferences.eraserMode);
  const [toolbarHeight, setToolbarHeight] = useState(44);
  const [selectedElements, setSelectedElements] = useState<CanvasElement[]>([]);
  const zoom = viewport.zoom;
  const [theme, setTheme] = useState<Theme>(preferences.theme);
  const themeRef = useRef<Theme>(preferences.theme);
  const [workspaceThemes,setWorkspaceThemes]=useState(preferences.workspaceThemes);
  const [logoStyle,setLogoStyle]=useState(preferences.logoStyle);
  const [themesOpen,setThemesOpen]=useState(false);
  const [remindersOpen,setRemindersOpen]=useState(false);
  const displayBackground = canvasBackground(board.background, theme, workspaceThemes.canvas);
  const notesMode=workspaceThemes.notesMode || theme;
  const notesPalette=workspacePalette(workspaceThemes.notes,notesMode);
  const themedBoard = () => ({...boardRef.current,theme,background:canvasBackground(boardRef.current.background,theme,workspaceThemes.canvas)});
  const lightCanvas = isLightBackground(displayBackground);
  const [gridType, setGridType] = useState<GridType>(board.gridType || "dot");
  const [snapToGrid, setSnapToGrid] = useState<boolean>(board.snapToGrid || false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isIconPickerOpen, setIsIconPickerOpen] = useState(false);
  const [isTemplatesOpen, setIsTemplatesOpen] = useState(false);
  const [isPresentationOpen, setIsPresentationOpen] = useState(false);
  const [presentationIndex, setPresentationIndex] = useState(0);
  const presentationViewport = useRef<{ zoom: number; pan: { x: number; y: number } } | null>(null);
  const importCoordinator=useRef<FileImportHandle>(null);
  const [markdownViewRequest,setMarkdownViewRequest]=useState<{id:string;mode:MarkdownView;token:number}>();
  const markdownViewToken=useRef(0);
  const [uploadedFilesOpen, setUploadedFilesOpen] = useState(false);
  const [boardToolsOpen, setBoardToolsOpen] = useState(false);
  const [boardToolsSection, setBoardToolsSection] = useState<"find" | "report">("find");
  const [historyError, setHistoryError] = useState("");
  const [noteFocus, setNoteFocus] = useState<{ start: number; end: number; token: number } | undefined>();
  const frames = useMemo(() => board.elements.filter(el => el.type === "frame"), [board.elements]);
  const presentationFrames = JSON.stringify(frames.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })));
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);

  const [saveError, setSaveError] = useState(false);
  const [codeInitialView, setCodeInitialView] = useState<CodeViewState>();
  const [codeSelection,setCodeSelection]=useState({start:0,end:0});
  const codeViews = useRef(new Map<string,CodeViewState>());
  const [codeViewport, setCodeViewport] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const [codeId, setCodeId] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const codeElement = board.elements.find(el => el.id === codeId && el.type === "text" && el.isCodeCard);
  const [textSelection,setTextSelection]=useState({start:0,end:0});
  const [inlineText, renderInlineText] = useState<InlineTextState | null>(null);
  const inlineTextStateRef = useRef<InlineTextState | null>(null);
  const inlineHistory = useRef<{past:{state:InlineTextState;start:number;end:number}[];future:{state:InlineTextState;start:number;end:number}[]}>({past:[],future:[]});
  const [inlineHistoryAvailability,setInlineHistoryAvailability]=useState({undo:false,redo:false});
  const restoringInlineHistory=useRef(false);
  const inlineEditChanges=useRef<TextChange[]|undefined>(undefined);
  const inlineEditSelection=useRef<{start:number;end:number}|null>(null);
  const setInlineText = useCallback((update: React.SetStateAction<InlineTextState | null>) => {
    const previous=inlineTextStateRef.current;
    let next = typeof update === "function" ? update(previous) : update;
    if(next && previous && next.text !== previous.text && !restoringInlineHistory.current) {
      let value=previous.text,ranges=previous.textRanges;
      if(inlineEditChanges.current?.length){
        for(const change of [...inlineEditChanges.current].sort((a,b)=>b.start-a.start)){
          const changed=value.slice(0,change.start)+change.text+value.slice(change.end);ranges=editRanges(value,changed,ranges);value=changed;
        }
      }
      next={...next,textRanges:value===next.text?ranges:editRanges(previous.text,next.text,previous.textRanges)};
    }
    if(!previous||!next)inlineHistory.current={past:[],future:[]};
    else if(!restoringInlineHistory.current&&JSON.stringify(previous)!==JSON.stringify(next)){
      const editor=inlineTextareaRef.current, history=inlineHistory.current;
      history.past.push({state:structuredClone(previous),start:inlineEditSelection.current?.start??editor?.selectionStart??0,end:inlineEditSelection.current?.end??editor?.selectionEnd??0});history.future=[];
      while(history.past.length>100 || history.past.length>1&&history.past.reduce((n,item)=>n+item.state.text.length,0)>1_000_000)history.past.shift();
    }
    inlineEditSelection.current=null;inlineEditChanges.current=undefined;
    inlineTextStateRef.current = next;
    if (next && previous && next.text !== previous.text && sessionRef.current?.synced && engineRef.current) {
      next=engineRef.current.previewInlineText(next);
      inlineTextStateRef.current=next;
    }
    setInlineHistoryAvailability({undo:inlineHistory.current.past.length>0,redo:inlineHistory.current.future.length>0});
    renderInlineText(next);
  }, []);
  const changeInlineHistory=(redo:boolean)=>{
    if(!inlineTextStateRef.current)return false;
    if(sessionRef.current?.synced){if(redo)engineRef.current?.redo();else engineRef.current?.undo();return true;}
    const history=inlineHistory.current,current=inlineTextStateRef.current,entry=(redo?history.future:history.past).pop();
    if(!entry)return true;
    const editor=inlineTextareaRef.current;(redo?history.past:history.future).push({state:structuredClone(current),start:editor?.selectionStart||0,end:editor?.selectionEnd||0});
    const {text,textRanges,fontSize,fontFamily,color,align,bold,italic,underline,strikethrough}=entry.state;
    restoringInlineHistory.current=true;
    try{setInlineText({...current,text,textRanges,fontSize,fontFamily,color,align,bold,italic,underline,strikethrough});}finally{restoringInlineHistory.current=false;}
    requestAnimationFrame(()=>{if(inlineTextStateRef.current?.text===text)editor?.setSelectionRange(Math.min(entry.start,text.length),Math.min(entry.end,text.length));});return true;
  };
  const handleInlineHistory=(event:React.KeyboardEvent)=>{
    if(event.nativeEvent.isComposing||event.altKey||!(event.metaKey||event.ctrlKey)||!inlineTextStateRef.current)return false;
    const key=event.key.toLowerCase();if(key!=="z"&&key!=="y")return false;
    event.preventDefault();event.stopPropagation();changeInlineHistory(key==="y"||event.shiftKey);return true;
  };
  const [currentStyle, setCurrentStyle] = useState<ElementStyleProps>(() => ({ ...preferences.style, ...preferences.toolColors.rectangle }));

  const toolColorsRef = useRef(preferences.toolColors);
  const colorToolRef = useRef<ColorTool>("rectangle");

  const selectedElement = selectedElements.length === 1 ? selectedElements[0] : null;
  const librarySelection = useMemo(() => { if (!selectedElements.length) return []; const ids = new Set(selectedElements.map(el => el.id)); return board.elements.filter(el => ids.has(el.id) || el.type === "text" && !!el.containerId && ids.has(el.containerId)); }, [selectedElements, board.elements]);

  const persist = useCallback((next: Board) => {
    if(next.importedMarkdownId&&next.markdownNotes!==boardRef.current.markdownNotes)void touchMarkdownFile(next.importedMarkdownId).catch(()=>undefined);
    try { if (saveVersion(boardRef.current, "Automatic checkpoint", true)) setHistoryError(""); } catch (error) { setHistoryError(error instanceof Error ? error.message : "Automatic history could not be saved."); }
    boardRef.current = next;
    setSaveError(!saveBoard(next));
    setBoard(next);
    sessionRef.current?.update(next);
  }, [setBoard, setHistoryError]);

  const updateLocalWorkspace = (patch: Pick<Board, "tasks" | "writing">) => {
    const next = { ...boardRef.current, ...patch };
    boardRef.current = next;
    setBoard(next);
  };

  const rememberColor = useCallback((color: string) => {
    const normalized = color.toUpperCase();
    const next = [normalized, ...recentColors.filter(item => item.toUpperCase() !== normalized)].slice(0, 5);
    setRecentColors(next);
    savePreferences({ recentColors: next });
  }, [recentColors]);

  const runEngine = useCallback((action: (engine: CanvasEngine) => void) => {
    const engine = engineRef.current;
    if (engine) action(engine);
  }, []);

  const roomChat: RoomChatProps = { selfId:roomMessages.roomId===initialRoomId?roomMessages.selfId:undefined, messages: roomMessages.roomId === initialRoomId ? roomMessages.messages : [], connected: roomReady && roomStatus === "connected", onSend: text => {
    if (!sessionRef.current) throw new Error("The room is not connected. Wait and try again.");
    sessionRef.current.sendChat(text);
  } };

  const refreshBoardsList = useCallback(() => setBoardsList(getAllBoards()), []);

  useEffect(() => {
    if (!initialRoomId) return scheduleRoomWarmup();
  }, [initialRoomId]);

  useEffect(() => {
    let cancelled=false;
    const prepare=async()=>{
      const id=boardRef.current.importedMarkdownId;
      try { if(id)await touchMarkdownFile(id,boardRef.current.id);const removed=await cleanupImportedMarkdown(id);if(removed&&!cancelled)refreshBoardsList(); } catch { /* File operations show storage errors when explicitly opened. */ }
    };
    const timer=window.setTimeout(()=>void prepare(),1000);
    const foreground=()=>{if(document.visibilityState==="visible")void prepare();};
    document.addEventListener("visibilitychange",foreground);
    return()=>{cancelled=true;window.clearTimeout(timer);document.removeEventListener("visibilitychange",foreground);};
  },[board.id,board.importedMarkdownId,refreshBoardsList]);

  // Multi-tab sync: reload the active board when another tab changes it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if(e.key==="knotleaf.markdown-files.changed"&&boardRef.current.importedMarkdownId&&!initialRoomId){
        const next=getBoard(boardRef.current.id)||getOrCreateDefaultBoard();
        boardRef.current=next;setBoard(next);engineRef.current?.setElements(next.elements,false);
      }
      if (e.key && e.key.startsWith("excali_eraser_board_")) {
        const current = getBoard(boardRef.current.id);
        if (!initialRoomId && current && e.key === `excali_eraser_board_${current.id}`) {
          boardRef.current = current;
          setBoard(current);
          engineRef.current?.setElements(current.elements, false);
        }
      }
      setWorkspaces(getWorkspaces());
      refreshBoardsList();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refreshBoardsList, initialRoomId]);

  // Dark mode: toggle the `dark` class on <html> so Tailwind's dark: variant follows the app toggle.
  useEffect(() => {
    themeRef.current = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("light", theme === "light");
    document.documentElement.style.colorScheme = theme;
    savePreferences({ theme });
  }, [theme]);

  // Publish chrome tokens above React portals; Notes overrides them in its own pane.
  useEffect(()=>{
    const root=document.documentElement,values=workspaceThemeStyle(workspaceThemes.canvas,theme,false,logoStyle);
    const previous=new Map(Object.keys(values).filter(key=>key.startsWith('--')).map(key=>[key,root.style.getPropertyValue(key)]));
    const attribute=root.getAttribute('data-workspace-ui');root.setAttribute('data-workspace-ui','true');
    for(const [key,value]of Object.entries(values))if(key.startsWith('--'))root.style.setProperty(key,String(value));
    // Installed and mobile browser chrome follows the header surface.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',values['--ui-surface']);
    return()=>{for(const [key,value]of previous)if(value)root.style.setProperty(key,value);else root.style.removeProperty(key);if(attribute===null)root.removeAttribute('data-workspace-ui');else root.setAttribute('data-workspace-ui',attribute);};
  },[workspaceThemes.canvas,theme,logoStyle]);

  // Retire caches from the previous installable version without touching boards.
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      const retiredWorker = new URL("/sw.js", window.location.origin).href;
      navigator.serviceWorker.getRegistrations().then(registrations => Promise.all(
        registrations.filter(registration => [registration.active, registration.waiting, registration.installing].some(worker => worker?.scriptURL === retiredWorker)).map(registration => registration.unregister())
      )).catch(() => undefined);
    }
    if ("caches" in window) caches.keys().then(keys => Promise.all(keys.filter(key => /^whiteboard-v\d+$/.test(key)).map(key => caches.delete(key)))).catch(() => undefined);
  }, []);

  // Match the drawing buffer to the pane after layout changes.
  useEffect(() => {
    if (!canvasRef.current || !containerRef.current) return;
    const container = containerRef.current;
    const engine = new CanvasEngine(canvasRef.current, boardRef.current.elements, themeRef.current, boardRef.current.gridType, canvasBackground(boardRef.current.background,themeRef.current,preferences.workspaceThemes.canvas));
    engineRef.current = engine;
    const resizeStage = () => {
      const { clientWidth: width, clientHeight: height } = container;
      if (!width || !height) return;
      engine.resize(width, height);
      setStageSize(size => size.width === width && size.height === height ? size : { width, height });
    };
    resizeStage();
    const observer = new ResizeObserver(resizeStage);
    observer.observe(container);
    window.addEventListener("resize", resizeStage);

    engine.onChange = (elements) => {
      persist({ ...boardRef.current, elements });
      refreshBoardsList();
    };
    engine.onStyleChange = style => setCurrentStyle(style);
    engine.onPickColor = color => {
      toolColorsRef.current = { ...toolColorsRef.current, [colorToolRef.current]: { ...toolColorsRef.current[colorToolRef.current], stroke: color } };
      savePreferences({ toolColors: toolColorsRef.current });
      setCurrentStyle(previous => ({ ...previous, stroke: color }));
    };
    engine.onSelectionChange = (selected) => setSelectedElements(selected);
    engine.onOpenIconPicker = () => setIsIconPickerOpen(true);
    engine.onEditCode = id => { const view=codeViews.current.get(id);setCodeInitialView(view);setCodeSelection({start:view?.selectionStart||0,end:view?.selectionEnd||0});setCodeId(id); };
    engine.onViewportChange = view => {
      setCodeViewport(previous => previous.zoom === view.zoom && previous.pan.x === view.pan.x && previous.pan.y === view.pan.y ? previous : view);
      setViewport(previous => previous.zoom === view.zoom && previous.pan.x === view.pan.x && previous.pan.y === view.pan.y ? previous : view);
    };
    engine.onBeforeCreate = () => {
      const current = inlineTextStateRef.current;
      inlineTextStateRef.current = null;
      if (current) engine.commitInlineText(current);
      setInlineText(null); engine.finishCode(); setCodeId(null);
    };
    engine.onStartInlineText = state => { setTextSelection({start:state.caret ?? 0,end:state.caret ?? state.text.length}); inlineHistory.current={past:[],future:[]}; inlineEditSelection.current=null; inlineTextStateRef.current = state; setInlineText(state); };
    engine.onToolChange = (t) => {
      if (isColorTool(t)) {
        colorToolRef.current = t;
        engine.currentStyle = { ...engine.currentStyle, ...toolColorsRef.current[t] };
        setCurrentStyle({ ...engine.currentStyle });
      }
      setSelectedTool(t);
    };
    engine.onHistoryChange = (u, r) => {
      if (!sessionRef.current) { setCanUndo(u); setCanRedo(r); } else {setCanUndo(sessionRef.current.undo.undoStack.length>0||engine.hasLocalAssetUndo());setCanRedo(sessionRef.current.undo.redoStack.length>0||engine.hasLocalAssetRedo());}
    };

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resizeStage);
      engine.destroy();
      engineRef.current = null;
    };
  }, [persist, refreshBoardsList, setInlineText, preferences.workspaceThemes.canvas]);

  useEffect(() => {
    if (!initialRoomId) return;
    const controller = new AbortController();
    let session: RoomSession | undefined;
    const engine = engineRef.current;
    const timer = setTimeout(() => setRoomError("The room has not synced yet. Check your connection or retry. Your saved local copy is preserved."), 25000);
    void getRoomServerUrl(controller.signal).then(async url => {
      await checkRoomAvailable(url, initialRoomId, controller.signal);
      if (controller.signal.aborted) return;
      session = new RoomSession(url, initialRoomId, boardRef.current);
      sessionRef.current = session;
      session.onExpired = () => {
        setRoomMessages({ roomId: initialRoomId, selfId:session!.doc.clientID, messages: [] });
        clearTimeout(timer); deleteBoard(initialRoomId); refreshBoardsList();
        setRoomStatus("expired"); setRoomReady(false); setRoomError(`This room expired and was deleted after ${ROOM_LIFETIME_TEXT}.`);
        const next = { ...boardRef.current, elements: [], markdownNotes: "" };
        boardRef.current = next; setBoard(next); engine?.applyRemoteElements([]);
      };
      session.onChat = messages => setRoomMessages({ roomId: initialRoomId, selfId:session!.doc.clientID, messages });
      session.onStatus = setRoomStatus;
      session.onRemote = (elements, markdownNotes, title, background) => {
        clearTimeout(timer); setRoomError("");
        if (session?.expiresAt && session.expiresAt !== boardRef.current.roomExpiresAt) extendRoomHostAccess(initialRoomId, session.expiresAt);
        elements = [...elements, ...boardRef.current.elements.filter(isLocalAsset)].sort((a,b)=>a.zIndex-b.zIndex||a.id.localeCompare(b.id));
        const next = { ...boardRef.current, elements, markdownNotes, title, background, roomExpiresAt: session?.expiresAt };
        boardRef.current = next; setBoard(next); setSaveError(!saveBoard(next));
        engine?.applyRemoteElements(elements);
        const editing=inlineTextStateRef.current;
        if (editing?.elementId && (editing.kind === "text" || editing.kind === "sticky")) {
          const element=elements.find(el=>el.id===editing.elementId);
          if (!element) { inlineTextStateRef.current=null; renderInlineText(null); }
          else if ("text" in element && element.text !== editing.text) {
            const textarea=inlineTextareaRef.current,start=textarea?.selectionStart||0,end=textarea?.selectionEnd||0;
            let prefix=0;while(prefix<editing.text.length&&prefix<element.text.length&&editing.text[prefix]===element.text[prefix])prefix++;
            let suffix=0;while(suffix<editing.text.length-prefix&&suffix<element.text.length-prefix&&editing.text[editing.text.length-1-suffix]===element.text[element.text.length-1-suffix])suffix++;
            const offset=(position:number)=>position<=prefix?position:position>=editing.text.length-suffix?position+element.text.length-editing.text.length:prefix+element.text.length-prefix-suffix;
            const next={...editing,text:element.text};inlineTextStateRef.current=next;renderInlineText(next);
            requestAnimationFrame(()=>{if(inlineTextareaRef.current===textarea&&inlineTextStateRef.current===next)textarea?.setSelectionRange(offset(start),offset(end));});
          }
        }
        setRoomReady(true); refreshBoardsList();
      };
      session.onHighlight = (id, points) => engine?.setHighlights(id, points);
      session.onPresence = people => { setPeople(people); engine?.setCollaborators(people); };
      session.onHistory = (undo, redo) => { setCanUndo(undo||!!engine?.hasLocalAssetUndo()); setCanRedo(redo||!!engine?.hasLocalAssetRedo()); };
      let lastCursor = 0;
      if (engine) {
        engine.collaborativeLocalHistory={state:()=>({undo:session!.undo.undoStack.length,redo:session!.undo.redoStack.length}),stop:()=>session!.undo.stopCapturing(),clearRedo:()=>session!.undo.clear(false,true)};
        engine.collaborativeUndo = () => session?.undo.undo(); engine.collaborativeRedo = () => session?.undo.redo();
        engine.onHighlightChange = points => session?.highlight(points);
        engine.onCursorChange = point => { if (Date.now() - lastCursor > 50) { lastCursor = Date.now(); session?.cursor(point); } };
      }
      session.connect();
    }).catch(error => {
      if (controller.signal.aborted) return;
      clearTimeout(timer); setRoomStatus(error instanceof RoomExpiredError ? "expired" : "disconnected");
      if (error instanceof RoomExpiredError) {
        deleteBoard(initialRoomId); refreshBoardsList();
        const next = { ...boardRef.current, elements: [], markdownNotes: "" };
        boardRef.current = next; setBoard(next); engine?.applyRemoteElements([]);
      }
      setRoomError(error instanceof Error ? error.message : "Could not connect to the room server.");
    });
    return () => {
      controller.abort(); clearTimeout(timer); session?.destroy(); sessionRef.current = null;
      if (engine) { engine.collaborativeLocalHistory=undefined; engine.collaborativeUndo = undefined; engine.collaborativeRedo = undefined; engine.onCursorChange = undefined; engine.onHighlightChange = undefined; }
    };
  }, [initialRoomId, refreshBoardsList, roomAttempt]);

  // Section changes keep the same room/session. Resume suspended sockets and
  // paint the current engine scene after the canvas regains its layout box.
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === "hidden") return;
      sessionRef.current?.resume();
      const container = containerRef.current;
      if (container && container.clientWidth && container.clientHeight) engineRef.current?.resize(container.clientWidth, container.clientHeight);
    };
    const frame = requestAnimationFrame(resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [viewMode]);

  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.currentStyle = { ...currentStyle };
      engineRef.current.setEraserOptions(eraserSize, eraserMode);
    }
    savePreferences({ style:currentStyle, eraserSize, eraserMode, notesWidth, notesHeight });
  }, [currentStyle, eraserSize, eraserMode, notesWidth, notesHeight]);

  // Keep engine settings in sync with React state.
  useEffect(() => {
    engineRef.current?.setTool(selectedTool);
  }, [selectedTool]);

  useEffect(() => { engineRef.current?.setBackground(canvasBackground(board.background,theme,workspaceThemes.canvas)); }, [board.background,theme,workspaceThemes.canvas]);

  useEffect(() => {
    engineRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const palette = workspacePalette(workspaceThemes.canvas, theme);
    const uiPalette = { accent: palette.accent, panel: palette.panel, accentInk: palette.accentInk, ink: palette.ink };
    setCanvasUiPalette(uiPalette);
    engineRef.current?.setUiPalette(uiPalette);
    return () => setCanvasUiPalette(null);
  }, [workspaceThemes.canvas, theme]);

  useEffect(() => {
    engineRef.current?.setGridType(gridType);
  }, [gridType]);

  useEffect(() => {
    engineRef.current?.setSnapToGrid(snapToGrid);
  }, [snapToGrid]);

  // App-level shortcuts. Engine shortcuts (tools, undo, shapes) live in CanvasEngine.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !document.querySelector("dialog[open]")) { e.preventDefault(); setBoardToolsSection("find"); setBoardToolsOpen(true); return; }
      if (isEditableTarget(e.target) || document.querySelector("dialog[open]") || textSizeShortcut(e)) return;
      if (e.key === "?" || (e.key === "/" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        setIsShortcutsOpen((open) => !open);
      } else if (e.key === "Escape") {
        setBoardToolsOpen(false);
        setIsShortcutsOpen(false);
        setIsIconPickerOpen(false);
        setIsTemplatesOpen(false);
        setIsSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleLeaveRoom = () => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    const engine = engineRef.current;
    if (engine) {
      engine.onCursorChange = undefined;
      engine.collaborativeLocalHistory=undefined; engine.collaborativeUndo = undefined; engine.collaborativeRedo = undefined;
      engine.setCollaborators([]);
    }
    getOrCreatePersonalBoard();
    router.push("/");
  };

  const beginPresentation = () => {
    commitInline(); engineRef.current?.finishCode(); setCodeId(null);
    presentationViewport.current = engineRef.current?.getViewport() || null;
    setPresentationIndex(0); setIsPresentationOpen(true); engineRef.current?.setReadOnly(true);
  };
  const endPresentation = () => {
    setIsPresentationOpen(false); engineRef.current?.setPresentationFrame(null); engineRef.current?.setReadOnly(false);
    const view = presentationViewport.current; presentationViewport.current = null;
    if (view) requestAnimationFrame(() => engineRef.current?.restoreViewport(view));
  };
  useEffect(() => {
    if (!isPresentationOpen || !containerRef.current) return;
    const focus = () => { const element = containerRef.current; if (element) engineRef.current?.resize(element.clientWidth, element.clientHeight); const ordered = JSON.parse(presentationFrames) as { id: string }[]; const frame = ordered[Math.min(presentationIndex, Math.max(0, ordered.length - 1))]; engineRef.current?.setPresentationFrame(frame?.id ?? null); if (!frame) engineRef.current?.fitToContent(); };
    const timer = requestAnimationFrame(focus);
    const observer = new ResizeObserver(focus); observer.observe(containerRef.current);
    return () => { cancelAnimationFrame(timer); observer.disconnect(); };
  }, [isPresentationOpen, presentationIndex, presentationFrames]);

  // Board actions
  const handleSelectBoard = (id: string) => {
    if (isRoomBoardId(id) && id !== initialRoomId) { router.push(`/canvas/${id}`); return; }
    if (initialRoomId && id !== initialRoomId) { sessionRef.current?.destroy(); sessionRef.current = null; setActiveBoardId(id); router.push("/"); return; }
    const loaded = getBoard(id);
    if (!loaded) return;
    boardRef.current = loaded;
    setNoteFocus(undefined);
    setBoard(loaded);
    setSaveError(false);
    setActiveBoardId(loaded.id);
    setGridType(loaded.gridType || "dot");
    setSnapToGrid(loaded.snapToGrid || false);
    setWorkspaceId(loaded.workspaceId || "personal");
    setInlineText(null); setCodeId(null);
    engineRef.current?.setElements(loaded.elements, false);
    engineRef.current?.resetZoom();
    refreshBoardsList();
  };

  const handleCreateBoard = (title?: string) => {
    handleSelectBoard(createBoard(title, undefined, workspaceId).id);
  };

  const handleClearBoard = () => {
    const cleared = clearBoard(boardRef.current.id);
    if (cleared) {
      boardRef.current = cleared;
      setBoard(cleared);
      engineRef.current?.setElements([], true);
      refreshBoardsList();
    }
  };

  const handleDuplicateBoard = (id: string) => {
    const dup = duplicateBoard(id);
    if (dup) handleSelectBoard(dup.id);
  };

  const handleDeleteBoard = (id: string) => {
    deleteBoard(id);
    refreshBoardsList();
    if (boardRef.current.id === id) {
      handleSelectBoard(getOrCreateDefaultBoard().id);
    }
  };

  const handleRenameTitle = (newTitle: string) => {
    persist({ ...boardRef.current, title: newTitle });
    refreshBoardsList();
  };

  const commitInline = useCallback(() => {
    const current = inlineTextStateRef.current;
    inlineTextStateRef.current = null;
    if (current && engineRef.current) engineRef.current.commitInlineText(current);
    setInlineText(null);
  }, [setInlineText]);
  useEffect(()=>{
    window.addEventListener("beforeunload",commitInline);
    window.addEventListener("pagehide",commitInline);
    return()=>{window.removeEventListener("beforeunload",commitInline);window.removeEventListener("pagehide",commitInline);};
  },[commitInline]);

  const uploadAssets = async (files: File[], point?: { x:number; y:number }) => {
    if (!files.length || assetPending.current) return;
    if (!roomReady) { setAssetError("Wait for the room to connect before uploading files."); return; }
    assetPending.current=true;setAssetBusy(true);setAssetError("");setAssetNotice("");
    const boardId=boardRef.current.id,engine=engineRef.current;
    try {
      const assets=await prepareAssets(files);
      if (!engine || engineRef.current!==engine || boardRef.current.id!==boardId) throw new Error("The board changed. Upload these files again on the current board.");
      commitInline();engine.finishCode();setCodeId(null);
      const current=boardRef.current;
      boardRef.current={...current,viewMode:current.viewMode === "split" ? "split" : "canvas"};
      let ids:string[];
      try { ids=engine.addAssets(assets,point?engine.screenToCanvas(point.x,point.y):undefined,elements=>{if(!saveBoard({...boardRef.current,elements}))throw new Error("Your browser’s local storage is full or unavailable. Free space or use another board, then upload again. No files were added.");}); }
      catch(error){boardRef.current=current;throw error;}
      setAssetNotice(`${files.length} ${files.length===1?'file':'files'} added. Saved only in this browser. Images appear on the canvas; select a file card to download it.`);
      requestAnimationFrame(()=>{const container=containerRef.current;if(container&&engineRef.current===engine){engine.resize(container.clientWidth,container.clientHeight);engine.focusElements(ids,false,{left:appearanceOpen&&container.clientWidth>=640?320:48,right:48,top:Math.max(80,toolbarHeight+24),bottom:80});}});
    } catch(error) { setAssetError(error instanceof Error?error.message:"Could not upload these files. Try again."); }
    finally {assetPending.current=false;setAssetBusy(false);}
  };
  const downloadSelectedAttachment = () => {
    if(selectedElement?.type!=="text"||!selectedElement.attachment)return;
    try{downloadAttachment(selectedElement.attachment);}catch(error){setAssetError(error instanceof Error?error.message:"Could not download this attachment.");}
  };

  const handleSelectTemplate = async (template: TemplateDefinition, replace: boolean) => {
    await loadCanvasFonts(sceneFontFamilies(template.elements)).catch(() => undefined);
    const engine = engineRef.current;
    if (!engine) throw new Error("The canvas is not ready. Please try again.");
    commitInline(); engine.finishCode(); setCodeId(null);
    const current = boardRef.current;
    const starterNotes = template.markdownNotes.trim();
    const markdownNotes = [current.markdownNotes?.trimEnd(), starterNotes].filter(Boolean).join("\n\n");
    // Template notes belong in Notes, not in an overlapping canvas document card.
    boardRef.current = { ...current, markdownNotes, viewMode: current.viewMode === "split" ? "split" : "canvas" };
    let ids: string[];
    try { ids = engine.insertTemplate(template.elements, replace); }
    catch (error) { boardRef.current = current; throw error; }
    refreshBoardsList();
    requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container || engineRef.current !== engine) return;
      engine.resize(container.clientWidth, container.clientHeight);
      const left = appearanceOpen && container.clientWidth >= 640 ? 320 : 48;
      engine.focusElements(ids, false, { left, right: 48, top: Math.max(80, toolbarHeight + 24), bottom: 80 });
    });
  };

  const startWelcomeTool = (tool: Tool, style: Partial<ElementStyleProps>) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setTool(tool);
    engine.setStyle(style);
    setSelectedTool(tool);
  };

  const insertWelcomeMindMap = () => {
    const template = TEMPLATES.find(item => item.id === "mind-map");
    if (!template) return;
    void handleSelectTemplate(template, false).catch(error => setAssetError(error instanceof Error ? error.message : "Could not insert the mind map."));
  };

  const chooseWelcomeMood = (mood: typeof COLOR_MOODS[number]) => {
    const engine = engineRef.current;
    if (!engine) return;
    const style = { stroke: mood.stroke, fill: mood.fill, fillStyle: "solid" as const, fillOpacity: 1 };
    toolColorsRef.current = rememberToolColors(toolColorsRef.current, [colorToolRef.current], style);
    engine.setStyle(style);
    rememberColor(mood.stroke);
    savePreferences({ style: engine.currentStyle, toolColors: toolColorsRef.current });
  };

  const handleChangeGridType = (g: GridType) => {
    setGridType(g);
    persist({ ...boardRef.current, gridType: g });
  };

  const handleToggleSnap = () => {
    const next = !snapToGrid;
    setSnapToGrid(next);
    persist({ ...boardRef.current, snapToGrid: next });
  };

  // Export
  const exportElements = (selection: boolean) => selection ? engineRef.current?.getSelectionForExport() || [] : engineRef.current?.getElements() || [];
  const handleExportImage = (format: RasterFormat, selection: boolean, transparent: boolean, scale: number) => exportToRaster(exportElements(selection), theme, format, transparent, scale, boardRef.current.elements, themedBoard().background, boardRef.current.gridType || "dot");
  const handleCopyClipboard = async (selection: boolean) => {
    const engine = engineRef.current;
    return engine ? await copyPngToClipboard(exportElements(selection), theme, themedBoard().background, boardRef.current.gridType || "dot", engine.getElements()) : false;
  };
  const handleExportJson = () => exportToJson(boardRef.current);
  const handleExportMarkdown = async () => {
    const current=boardRef.current;
    if(current.largeMarkdown&&current.importedMarkdownId) {
      const file=await getMarkdownFile(current.importedMarkdownId);
      if(!file)throw new Error("This uploaded file was deleted or expired.");
      await downloadImportedMarkdown(file.id,file.name,current.id,true);
    } else exportNotesToMarkdown(current);
  };

  const handleImportFile = async (file: File, options: ImportOptions) => {
    const imported=await importLocalFile(file,options,workspaceId);
    handleSelectBoard(imported.id);refreshBoardsList();
  };
  const refreshAfterFileDelete = () => {
    refreshBoardsList();
    handleSelectBoard(getBoard(boardRef.current.id)?.id || getOrCreateDefaultBoard().id);
  };
  const openUploadedFile = async (file: MarkdownFileInfo, view?:MarkdownView) => {
    const requestView=(id:string)=>{if(view){savePreferences({markdownWorkspace:{...loadPreferences().markdownWorkspace,mode:view}});setMarkdownViewRequest({id,mode:view,token:++markdownViewToken.current});}else setMarkdownViewRequest(undefined);};
    if(!await getMarkdownFile(file.id))throw new Error("This uploaded file was deleted or expired.");
    let existing=file.boardId?getBoard(file.boardId):null;
    if(!existing)for(const summary of getAllBoards()){const candidate=getBoard(summary.id);if(candidate?.importedMarkdownId===file.id){existing=candidate;break;}}
    if(existing){existing.viewMode="notes";if(!saveBoard(existing))throw new Error("Could not open notes. Check browser storage.");await touchMarkdownFile(file.id,existing.id);requestView(existing.id);handleSelectBoard(existing.id);return;}
    const content=file.large?"":(await (await markdownDownloadBlob(file.id)).text()).replace(/^\uFEFF/,"");
    const previousId=boardRef.current.id;
    const next=createBoard(file.name.replace(/\.(md|markdown)$/i,""),undefined,workspaceId);
    next.importedMarkdownId=file.id;next.largeMarkdown=file.large;next.viewMode="notes";next.markdownNotes=content;
    try {
      if(!saveBoard(next))throw new Error("Could not create the notes project. Free browser storage and retry.");
      await touchMarkdownFile(file.id,next.id);requestView(next.id);handleSelectBoard(next.id);
    } catch(error) {deleteBoard(next.id);setActiveBoardId(previousId);throw error;}
  };

  // Inline text editing
  const adjustInlineFontSize = (delta: number) => {
    const current = inlineTextStateRef.current;
    if (!current) return;
    const fontSize = stepCanvasFontSize(rangeStyleAt(current.textRanges,inlineTextareaRef.current?.selectionStart||0).fontSize ?? current.fontSize, delta);
    updateInlineStyle({fontSize});
    const style = { ...(engineRef.current?.currentStyle || currentStyle), fontSize };
    if (engineRef.current) engineRef.current.currentStyle = style;
    setCurrentStyle(style);
  };

  // Floating document quick-format action
  const handleInsertPrefix = (prefix: string) => {
    if (!inlineTextareaRef.current || !inlineText) return;
    const textarea = inlineTextareaRef.current;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const val = textarea.value;

    const lineStart = start === 0 ? 0 : val.lastIndexOf("\n", start - 1) + 1;
    const last = end > start && val[end - 1] === "\n" ? end - 1 : end;
    let lineEnd = val.indexOf("\n", last);
    if (lineEnd === -1) lineEnd = val.length;

    const block = val.slice(lineStart, lineEnd);

    if (prefix === "---") {
      const newLine = block.trim() ? `${block}\n---\n` : "---\n";
      inlineEditSelection.current ??= { start, end };
      inlineEditChanges.current = [{ start: lineStart, end: lineEnd, text: newLine }];
      const nextVal = val.slice(0, lineStart) + newLine + val.slice(lineEnd);
      setInlineText({ ...inlineText, text: nextVal });
      setTimeout(() => {
        if (textarea) {
          textarea.selectionStart = textarea.selectionEnd = lineStart + newLine.length;
          textarea.focus();
        }
      }, 0);
      return;
    }

    const lines = block.split("\n");
    const stripPattern = /^([ \t]*)(?:#+\s+|>\s*|(?:[-*+]\s*)?\[\s*[xX]?\s*\]\s+|(?:--|->|[•○▪■◆◇–→▸]|\d+[.)]|[-*+])\s+)/;
    const isOrdered = prefix === "1.";
    const allHavePrefix = isOrdered
      ? lines.every(line => /^[ \t]*\d+[.)]\s+/.test(line))
      : lines.every(line => line.trimStart().startsWith(`${prefix} `));

    const updatedLines = lines.map((line, index) => {
      const leading = line.match(/^[ \t]*/)?.[0] || "";
      const stripped = line.replace(stripPattern, "$1");
      const cleanContent = stripped.slice(leading.length);
      if (allHavePrefix) return `${leading}${cleanContent}`;
      const marker = isOrdered ? `${index + 1}.` : prefix;
      return `${leading}${marker} ${cleanContent}`;
    });

    const replacement = updatedLines.join("\n");
    inlineEditSelection.current ??= { start, end };
    inlineEditChanges.current = [{ start: lineStart, end: lineEnd, text: replacement }];
    const nextVal = val.slice(0, lineStart) + replacement + val.slice(lineEnd);
    const nextStart = start === end ? Math.max(lineStart, start + (replacement.length - block.length)) : lineStart;
    const nextEnd = start === end ? nextStart : lineStart + replacement.length;

    setInlineText({ ...inlineText, text: nextVal });
    setTimeout(() => {
      if (textarea) {
        textarea.selectionStart = nextStart;
        textarea.selectionEnd = nextEnd;
        textarea.focus();
      }
    }, 0);
  };

  useEffect(() => {
    if (!inlineText) return;
    // Wait until the pointer's default focus sequence has finished before
    // moving focus from the canvas/toolbar to the newly mounted textarea.
    const frame = requestAnimationFrame(() => {
      const editor = inlineTextareaRef.current;
      if (!editor || document.activeElement === editor) return;
      editor.focus({ preventScroll: true });
      if (inlineText.caret !== undefined) editor.setSelectionRange(inlineText.caret, inlineText.caret);
      else if (inlineText.text) editor.select();
      setTextSelection({ start: editor.selectionStart, end: editor.selectionEnd });
    });
    return () => cancelAnimationFrame(frame);
  }, [inlineText?.elementId, inlineText?.kind, inlineText?.canvasX, inlineText?.canvasY]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyCodeAppearance=(props:Partial<ElementStyleProps>)=>{
    if(!codeElement||codeElement.type!=="text")return;
    const {fontSize,fontFamily,stroke,bold,italic,underline,strikethrough,...rest}=props;
    const patch=Object.fromEntries(Object.entries({fontSize,fontFamily,color:stroke,bold,italic,underline,strikethrough}).filter(([,v])=>v!==undefined));
    if(codeSelection.end>codeSelection.start&&Object.keys(patch).length){
      engineRef.current?.updateSelectedElement({...rest,textRanges:formatRange(codeElement.text,codeElement.textRanges,codeSelection.start,codeSelection.end,patch)});
    }else engineRef.current?.updateSelectedElement({...props,...(stroke!==undefined?{codeColorCustom:true}:{})});
  };
  const resizeCodeText=(delta:number)=>{
    if(codeElement?.type!=="text")return;
    const style=codeSelection.end>codeSelection.start?rangeStyleAt(codeElement.textRanges,codeSelection.start):{};
    applyCodeAppearance({fontSize:Math.max(8,Math.min(512,(style.fontSize||codeElement.fontSize)+delta))});
  };
  const updateInlineStyle = (style: Partial<ElementStyleProps>) => {
    const editor=inlineTextareaRef.current, current=inlineTextStateRef.current;
    if(editor && current && editor.selectionEnd>editor.selectionStart){
      const {fontSize,fontFamily,stroke,bold,italic,underline,strikethrough}=style;
      const patch=Object.fromEntries(Object.entries({fontSize,fontFamily,color:stroke,bold,italic,underline,strikethrough}).filter(([,v])=>v!==undefined));
      if(Object.keys(patch).length){
        setInlineText(previous=>previous?{...previous,textRanges:formatRange(previous.text,previous.textRanges,editor.selectionStart,editor.selectionEnd,patch)}:null);
        return;
      }
    }
    const rangePatch=Object.fromEntries(Object.entries({fontSize:style.fontSize,fontFamily:style.fontFamily,color:style.stroke,bold:style.bold,italic:style.italic,underline:style.underline,strikethrough:style.strikethrough}).filter(([,v])=>v!==undefined));
    setInlineText(previous => previous ? {
      ...previous, textRanges:clearRangeOverrides(previous.textRanges,rangePatch),
      ...(style.fontSize !== undefined ? { fontSize: style.fontSize } : {}),
      ...(style.fontFamily !== undefined ? { fontFamily: style.fontFamily } : {}),
      ...(style.textAlign !== undefined ? { align: style.textAlign } : {}),
      ...(style.stroke !== undefined ? { color: style.stroke } : {}),
      ...Object.fromEntries((["bold", "italic", "underline", "strikethrough"] as const).filter(key => style[key] !== undefined).map(key => [key, style[key]])),
    } : null);
  };
  const applyQuickColor = (color: string) => {
    rememberColor(color);
    const engine = engineRef.current;
    if (!engine) return;
    const current = inlineTextStateRef.current;
    if (current && ["new-text", "text", "sticky"].includes(current.kind)) updateInlineStyle({ stroke: color });
    else if (selectedElements.length) engine.updateSelectedElement({ stroke: color, ...(selectedElement?.type === "icon" ? { iconColor: color } : {}) });
    const edited = current?.elementId ? engine.getElements().find(element => element.id === current.elementId) : undefined;
    const tools = current ? [edited ? colorToolForElement(edited) : current.kind === "sticky" ? "sticky" : "text"] : selectedElements.length ? selectedElements.map(colorToolForElement) : [colorToolRef.current];
    toolColorsRef.current = rememberToolColors(toolColorsRef.current, tools.filter((tool): tool is ColorTool => !!tool), { stroke: color });
    savePreferences({ toolColors: toolColorsRef.current });
    engine.setStyle({ stroke: color });
  };

  const selectedTextStyle=rangeStyleAt(inlineText?.textRanges,textSelection.start);
  const isInlineTextual = !!inlineText && ["new-text", "text", "sticky"].includes(inlineText.kind);
  const selectedFormatting = selectedElements.filter(element => element.type === "text" || element.type === "sticky").map(element => rangeFormattingState(element.text, element.textRanges, element));
  const formattingState: FormattingState = isInlineTextual
    ? rangeFormattingState(inlineText!.text, inlineText!.textRanges, inlineText!, textSelection.start, textSelection.end)
    : Object.fromEntries(FORMAT_KEYS.map(key => {
      const values = selectedFormatting.map(state => state[key]);
      return [key, values.length ? values.every(value => value === values[0]) ? values[0] : "mixed" : !!currentStyle[key]];
    })) as FormattingState;
  const textOptionsVisible = selectedTool === "text" || isInlineTextual || selectedElements.length > 0 && selectedElements.every(el=>el.type === "text" || el.type === "sticky");
  // Reuse one measurement context until a loaded font changes the metrics.
  const [textMetrics, setTextMetrics] = useState<CanvasRenderingContext2D | null>(null);
  useLayoutEffect(() => {
    const refresh = () => setTextMetrics(document.createElement("canvas").getContext("2d"));
    refresh();
    document.fonts?.addEventListener("loadingdone", refresh);
    return () => document.fonts?.removeEventListener("loadingdone", refresh);
  }, []);
  const inlineLayout = useMemo(() => {
    if (!inlineText || !isInlineTextual) return;
    return layoutDocument(textMetrics, inlineText.text, inlineText.fontSize, inlineText.fontFamily, {
      ...inlineText, literal: inlineText.kind === "sticky", textBox: !!inlineText.boxWidth, width: inlineText.boxWidth,
    });
  }, [inlineText, isInlineTextual, textMetrics]);
  const inlineScreenX = inlineText ? (inlineText.canvasX + (inlineText.kind === "sticky" || inlineText.kind === "frame-title" ? 12 : 0)) * viewport.zoom + viewport.pan.x : 0;
  const inlineScreenY = inlineText ? (inlineText.canvasY + (inlineText.kind === "sticky" ? 12 : inlineText.kind === "frame-title" ? -11 : 0)) * viewport.zoom + viewport.pan.y : 0;
  const inlinePlaceholder = inlineText?.kind === "sticky" ? "Write a sticky note…" : selectedElement?.type === "text" && selectedElement.isDocCard ? "Write your document notes…" : inlineText?.kind === "frame-title" ? "Name this frame…" : inlineText?.kind === "label" ? "Add a label…" : "";
  useLayoutEffect(() => {
    const editor = inlineTextareaRef.current;
    if (!editor || !inlineText) { engineRef.current?.setEditingCardHeight(0); return; }
    const resizeEditor = () => {
      const context = canvasRef.current?.getContext("2d");
      if (!context) return;
      context.save();
      const sticky = inlineText.kind === "sticky";
      const boxHeight = inlineText.boxWidth ? inlineLayout?.totalHeight ?? 0 : 0;
      engineRef.current?.setEditingCardHeight(sticky ? boxHeight + 28 : boxHeight);
      if (inlineText.kind === "label" && selectedElement?.type === "arrow") {
        const layout = arrowLabelLayout(inlineText.text || inlinePlaceholder, {x:inlineText.canvasX,y:inlineText.canvasY}, context);
        Object.assign(editor.style, {
          left:`${layout.bounds.minX * viewport.zoom + viewport.pan.x}px`, top:`${layout.bounds.minY * viewport.zoom + viewport.pan.y}px`,
          width:`${layout.width * viewport.zoom}px`, height:`${layout.height * viewport.zoom}px`, minHeight:`${layout.height * viewport.zoom}px`,
          ...arrowLabelEditorStyle(viewport.zoom, lightCanvas), overflowY:"hidden",
        });
        context.restore(); editor.scrollLeft=0; editor.scrollTop=0; return;
      }
      setFont(context, inlineText.fontSize, inlineText.fontFamily, inlineText.bold ? 700 : 500, inlineText.italic);
      const freeText = !inlineText.boxWidth && (inlineText.kind === "new-text" || inlineText.kind === "text" && selectedElement?.type === "text" && !selectedElement.isDocCard && !selectedElement.isCodeCard);
      const unchangedText = selectedElement?.type === "text" && inlineText.textRanges === selectedElement.textRanges && inlineText.text === selectedElement.text && inlineText.fontSize === selectedElement.fontSize && inlineText.fontFamily === selectedElement.fontFamily && inlineText.align === (selectedElement.textAlign || "left") && !!inlineText.bold === !!selectedElement.bold && !!inlineText.italic === !!selectedElement.italic;
      const contentWidth = freeText && inlineLayout ? (unchangedText ? selectedElement.width : Math.ceil(Math.max(1, ...inlineLayout.lines.map(line => line.width)))) * zoom : undefined;
      const layout = inlineEditorLayout({ ...inlineText, screenX: inlineScreenX, screenY: inlineScreenY, preservePosition: true, contentWidth, placeholder: inlinePlaceholder, measure: text => context.measureText(text).width, zoom,
        preferredWidth: inlineText.boxWidth ? inlineText.boxWidth * zoom : undefined,
        viewportWidth: containerRef.current?.clientWidth || 900, viewportHeight: containerRef.current?.clientHeight || 600 });
      context.restore();
      editor.style.width = `${layout.width}px`;
      editor.style.left = `${layout.left}px`; editor.style.top = `${layout.top}px`;
      const minimum = inlineText.boxWidth ? Math.max(inlineText.boxHeight || 0, boxHeight) * zoom : layout.minHeight;
      editor.style.minHeight = `${minimum}px`;
      editor.style.height = "auto";
      editor.style.height = `${Math.min(layout.maxHeight, Math.max(minimum, editor.scrollHeight))}px`;
      // Preserve alignment width while allowing italic/marker glyph overhangs.
      // Both axes must be visible: hidden on either axis creates a scroll clip.
      editor.style.overflowX = "visible";
      editor.style.overflowY = "visible";
      // Native caret scrolling must not offset the source relative to the canvas.
      editor.scrollLeft = 0; editor.scrollTop = 0;
    };
    resizeEditor();
  }, [inlineLayout, inlineText, inlinePlaceholder, selectedElement, zoom, splitBounds.width, splitBounds.height, notesWidth, notesHeight, viewMode, viewport, lightCanvas, inlineScreenX, inlineScreenY]);

  const inlineTextAlign = inlineText?.align ?? "left";
  // A cached copy can hold an older deadline; show the date only once the room has synced.
  const linkExpiresAt = initialRoomId && roomReady ? board.roomExpiresAt : undefined;
  const createSharedRoom = (openClassroom = false): Promise<void> => {
    if (boardRef.current.largeMarkdown) return Promise.reject(new Error("Large Markdown files stay on this device. Download the Markdown file to share it separately."));
    if (creatingRoomRef.current) return creatingRoomRef.current;
    const operation = (async () => {
      const { id, savedLocally } = await createRoomFromBoard(boardRef.current);
      setSaveError(!savedLocally);
      router.push(new URL(roomInviteUrl(id,openClassroom)).pathname);
    })();
    creatingRoomRef.current = operation;
    void operation.finally(() => { creatingRoomRef.current = null; }).catch(() => undefined);
    return operation;
  };

  const inlineFamily = fontCssStack(inlineText?.fontFamily || "sans");

  const prepareRefresh = async () => {
    if (recording) throw new Error("Stop and save your recording before refreshing.");
    commitInline(); engineRef.current?.finishCode(); setCodeId(null);
    if (initialRoomId && !roomReady) return;
    const session = sessionRef.current;
    if (session?.synced) {
      const deadline = Date.now() + 5000;
      while (session.provider.ws?.bufferedAmount) {
        if (Date.now() >= deadline) throw new Error("Room edits are still syncing. Wait a moment and try refreshing again.");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (!session.provider.wsconnected) throw new Error("Reconnect to your room before refreshing so your latest edits can sync.");
    }
    const saved = saveBoard(boardRef.current); setSaveError(!saved);
    if (!saved) throw new Error("Your work could not be saved. Retry saving or download a backup before refreshing.");
  };

  const focusOrigin = useRef<DOMRect | undefined>(undefined);
  const prepareFocusChange = useCallback(() => {
    focusOrigin.current = containerRef.current?.getBoundingClientRect();
    setAppearanceOpen(false);
    commitInline(); engineRef.current?.finishCode(); setCodeId(null);
    const engine = engineRef.current; if (engine) engine.setTool(engine.getTool());
  }, [commitInline, setAppearanceOpen, setCodeId]);
  const { active: focusMode, toggle: toggleFocus, exit: exitFocus } = useCanvasFocus(prepareFocusChange, isPresentationOpen);
  const editorViewportTop = focusMode ? 8 : toolbarHeight + 8;
  const editorViewportBottom = focusMode ? 8 : 56;
  const revealCanvasEditor = useCallback((card: DOMRect, caret?: DOMRect) => {
    const pane = containerRef.current?.getBoundingClientRect();
    if (!pane || !stageSize.width || !stageSize.height || !card.width || !card.height) return;
    const offset = (start: number, end: number, min: number, max: number, caretStart?: number, caretEnd?: number) => {
      const available = max - min;
      if (available <= 0) return 0;
      const withCaretStart = Math.min(start, caretStart ?? start);
      const withCaretEnd = Math.max(end, caretEnd ?? end);
      if (withCaretEnd - withCaretStart <= available) {
        start = withCaretStart;
        end = withCaretEnd;
      } else {
        start = caretStart ?? Math.max(start, Math.min(end - 1, min));
        end = caretEnd ?? start + 1;
      }
      if (start < min) return min - start;
      return Math.min(0, max - end);
    };
    engineRef.current?.panByScreen(
      offset(card.left, card.right, pane.left + 8, pane.left + stageSize.width - 8, caret?.left, caret?.right),
      offset(card.top, card.bottom, pane.top + editorViewportTop, pane.top + stageSize.height - editorViewportBottom, caret?.top, caret?.bottom),
    );
  }, [editorViewportBottom, editorViewportTop, stageSize.height, stageSize.width]);
  useLayoutEffect(() => {
    const editor = inlineTextareaRef.current;
    if (!editor || !inlineText) return;
    const caret = document.activeElement === editor ? editableCaretBounds(editor, inlineText.text) : undefined;
    revealCanvasEditor(editor.getBoundingClientRect(), caret);
  }, [inlineText, revealCanvasEditor, textSelection, viewport.zoom]);
  const previousFocusMode = useRef(false);
  useLayoutEffect(() => {
    const before = focusOrigin.current;
    const after = containerRef.current?.getBoundingClientRect();
    focusOrigin.current = undefined;
    if (before?.width && after?.width && focusMode !== previousFocusMode.current) {
      // Compensate for the header and split pane without touching board coordinates.
      engineRef.current?.panByScreen(before.left - after.left, before.top - after.top);
    }
    if (focusMode || previousFocusMode.current) {
      document.querySelector<HTMLButtonElement>(focusMode ? '[aria-label="Show controls"]' : '[aria-label="Focus canvas"]')?.focus({ preventScroll: true });
    }
    previousFocusMode.current = focusMode;
  }, [focusMode]);

  useEffect(() => {
    const update=()=>engineRef.current?.setRenderingActive(document.visibilityState!=="hidden"&&(viewMode==="canvas"||viewMode==="split"||focusMode||isPresentationOpen));
    update();document.addEventListener("visibilitychange",update);
    return()=>document.removeEventListener("visibilitychange",update);
  },[viewMode,focusMode,isPresentationOpen]);

  useEffect(() => { engineRef.current?.setKeyboardEnabled(viewMode === "canvas" || viewMode === "split" || focusMode || isPresentationOpen); }, [viewMode, focusMode, isPresentationOpen]);

  const showWelcome = !initialRoomId && welcomeDismissedFor !== board.id
    && board.elements.length === 0
    && selectedTool === "select"
    && !isPresentationOpen && !focusMode && !inlineText && !codeElement
    && (viewMode === "canvas" || viewMode === "split")
    && stageSize.width >= 640 && stageSize.height >= 480;

  const changeBoardView = useCallback((mode: ViewMode) => {
    commitInline();
    engineRef.current?.finishCode();
    setCodeId(null);
    persist({ ...boardRef.current, viewMode: mode });
  }, [commitInline, persist]);

  const commands = (() => {
    const toolTones: Record<string, CommandTone> = { navigate: "blue", shape: "iris", write: "aqua", finish: "coral" };
    const list: PaletteCommand[] = TOOL_DEFINITIONS.map(tool => ({
      id: `tool-${tool.id}`,
      label: `${tool.label} tool`,
      group: "Tools",
      description: `Shortcut ${tool.key}${tool.id === selectedTool ? " · active" : ""}`,
      shortcut: tool.key,
      icon: tool.icon,
      tone: toolTones[tool.group],
      keywords: `${tool.id} ${tool.hint || ""}`,
      run: () => { runEngine(engine => engine.setTool(tool.id)); setSelectedTool(tool.id); },
    }));

    const actions: PaletteCommand[] = [
      { id: "undo", label: "Undo", group: "Actions", icon: Undo2, tone: "iris", shortcut: "⌘Z", run: () => runEngine(engine => engine.undo()) },
      { id: "redo", label: "Redo", group: "Actions", icon: Redo2, tone: "aqua", shortcut: "⇧⌘Z", run: () => runEngine(engine => engine.redo()) },
      { id: "duplicate", label: "Duplicate selection", group: "Actions", icon: Square, tone: "jade", shortcut: "⌘D", run: () => runEngine(engine => engine.duplicateSelected()) },
      { id: "delete", label: "Delete selection", group: "Actions", icon: X, tone: "coral", shortcut: "Del", run: () => runEngine(engine => engine.deleteSelected()) },
      { id: "select-all", label: "Select all objects", group: "Actions", icon: MousePointer2, tone: "blue", shortcut: "⌘A", run: () => runEngine(engine => engine.selectAll()) },
      { id: "fit-board", label: "Fit board to view", group: "Actions", icon: Maximize2, tone: "aqua", shortcut: "⇧1", run: () => runEngine(engine => engine.fitToContent()) },
      { id: "fit-selection", label: "Fit selection to view", group: "Actions", icon: Scan, tone: "iris", shortcut: "⇧2", run: () => runEngine(engine => engine.fitToSelection()) },
      { id: "zoom-in", label: "Zoom in", group: "Actions", icon: Sparkles, tone: "amber", shortcut: "+", run: () => runEngine(engine => engine.zoomIn()) },
      { id: "zoom-out", label: "Zoom out", group: "Actions", icon: Minus, tone: "neutral", shortcut: "−", run: () => runEngine(engine => engine.zoomOut()) },
      { id: "reset-zoom", label: "Reset zoom to 100%", group: "Actions", icon: Circle, tone: "blue", shortcut: "0", run: () => runEngine(engine => engine.resetZoom()) },
      { id: "grid", label: `Grid: ${gridType === "dot" ? "Dotted" : gridType === "grid" ? "Lines" : "Plain"}`, group: "Canvas", icon: Grid3X3, tone: "aqua", run: () => handleChangeGridType(gridType === "dot" ? "grid" : gridType === "grid" ? "none" : "dot") },
      { id: "snap", label: `${snapToGrid ? "Disable" : "Enable"} snap to grid`, group: "Canvas", icon: Magnet, tone: "iris", run: handleToggleSnap },
      { id: "focus", label: focusMode ? "Show workspace controls" : "Focus the canvas", group: "Canvas", icon: focusMode ? PanelsTopLeft : Maximize2, tone: "jade", run: toggleFocus },
      { id: "templates", label: "Browse templates", group: "Canvas", icon: LayoutTemplate, tone: "amber", run: () => setIsTemplatesOpen(true) },
      { id: "themes", label: "Canvas & notes themes", group: "Canvas", icon: Palette, tone: "iris", run: () => setThemesOpen(true) },
      { id: "reminders", label: "Open reminders", group: "Canvas", icon: NotebookPen, tone: "coral", run: () => setRemindersOpen(true) },
      { id: "board-tools", label: "Open board tools", group: "Canvas", icon: Shapes, tone: "blue", run: () => { setBoardToolsSection("find"); setBoardToolsOpen(true); } },
      { id: "shortcuts", label: "Keyboard shortcuts", group: "Canvas", icon: FileText, tone: "neutral", shortcut: "?", run: () => setIsShortcutsOpen(true) },
      { id: "minimap", label: `${minimapOpen ? "Hide" : "Show"} board map`, group: "Canvas", icon: Workflow, tone: "aqua", run: () => { const next = !minimapOpen; setMinimapOpen(next); savePreferences({ minimapOpen: next }); } },
      { id: "view-canvas", label: "Canvas view", group: "Canvas", icon: Square, tone: "iris", run: () => changeBoardView("canvas") },
      { id: "view-split", label: "Split canvas & notes", group: "Canvas", icon: Columns2, tone: "jade", run: () => changeBoardView("split") },
      { id: "view-notes", label: "Notes view", group: "Canvas", icon: FileText, tone: "amber", run: () => changeBoardView("notes") },
      { id: "view-tasks", label: "Tasks view", group: "Go", icon: NotebookPen, tone: "jade", run: () => changeBoardView("tasks") },
      { id: "view-writing", label: "Writing view", group: "Go", icon: NotebookPen, tone: "iris", run: () => changeBoardView("writing") },
      { id: "present", label: "Present frames", group: "Canvas", icon: Play, tone: "coral", run: beginPresentation },
      { id: "theme-mode", label: theme === "dark" ? "Switch to light mode" : "Switch to dark mode", group: "Theme", icon: theme === "dark" ? Sun : Moon, tone: "amber", run: () => setTheme(value => value === "dark" ? "light" : "dark") },
      { id: "workspaces", label: "Open workspaces", group: "Go", icon: LayoutTemplate, tone: "blue", run: () => setIsSidebarOpen(true) },
    ];

    const colors: PaletteCommand[] = PREMIUM_STROKES.map(choice => ({ id: `color-${choice.name}`, label: `Draw with ${choice.name}`, group: "Color", description: `Stroke ${choice.value}`, icon: Palette, tone: "iris", keywords: choice.value, run: () => applyQuickColor(choice.value) }));
    const themes: PaletteCommand[] = WORKSPACE_THEMES.map(preset => ({
      id: `theme-${preset.id}`, label: `Theme: ${preset.name}`, group: "Theme", description: "Apply to canvas chrome and notes", icon: Palette, tone: "neutral",
      run: () => {
        const next = applyWorkspaceTheme(workspaceThemes, preset.id, "both");
        setWorkspaceThemes(next);
        savePreferences({ workspaceThemes: next });
      },
    }));
    return [...list, ...actions, ...colors, ...themes];
  })();

  useEffect(() => {
    const onCommandKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey || isEditableTarget(event.target) && !(event.target instanceof HTMLElement && event.target.closest("[data-command-palette]"))) return;
      if (document.querySelector("dialog[open]:not([data-command-palette])")) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      event.stopPropagation();
      setCommandOpen(open => !open);
    };
    window.addEventListener("keydown", onCommandKey, true);
    return () => window.removeEventListener("keydown", onCommandKey, true);
  }, []);

  return (
    <div
      style={workspaceThemeStyle(workspaceThemes.canvas,theme,false,logoStyle)}
      className="relative w-full h-dvh overflow-clip flex flex-col font-sans select-none bg-white dark:bg-black text-white"
    >
      {!isPresentationOpen && (
        <div hidden={focusMode}><BoardHeader
          theme={theme}
          onToggleTheme={() => setTheme(value => value === "dark" ? "light" : "dark")}
          onOpenThemes={() => setThemesOpen(true)}
          onOpenReminders={() => setRemindersOpen(true)}
          onFocusCanvas={toggleFocus}
          onBeforeRefresh={prepareRefresh}
          recording={recording}
          collaboration={<><Classroom key={`classroom:${initialRoomId || "personal"}`} roomId={initialRoomId} expiresAt={linkExpiresAt} roomChat={initialRoomId ? roomChat : undefined} onName={name => sessionRef.current?.setName(name)} onRecordingChange={setRecording} uiHidden={focusMode} onCreateRoom={() => createSharedRoom(true)} onJoinRoom={id=>router.push(`/canvas/${id}?classroom=1`)} /><CollaborationPanel key={`collaboration:${initialRoomId || "personal"}`} roomChat={roomChat} roomId={initialRoomId} expiresAt={linkExpiresAt} onLeave={handleLeaveRoom} status={roomStatus} people={people} onName={name => sessionRef.current?.setName(name)} onJoin={(id,openCall) => router.push(`/canvas/${id}${openCall?"?classroom=1":""}`)} onCreate={() => createSharedRoom()} /></>}
          title={board.title}
          saveError={saveError}
          onRetrySave={() => persist(boardRef.current)}
          viewMode={viewMode}
          onChangeViewMode={(mode: ViewMode) => { commitInline(); engineRef.current?.finishCode(); setCodeId(null); persist({ ...boardRef.current, viewMode: mode }); }}
          onRenameTitle={handleRenameTitle}
          onToggleSidebar={() => setIsSidebarOpen(true)}
          onOpenTemplates={() => setIsTemplatesOpen(true)}
          onOpenBoardTools={() => { setBoardToolsSection("find"); setBoardToolsOpen(true); }}
          onClearBoard={handleClearBoard}
          gridType={gridType}
          onChangeGridType={handleChangeGridType}
          snapToGrid={snapToGrid}
          onToggleSnap={handleToggleSnap}
          selectionCount={selectedElements.length}
          onExportSvg={(selection, transparent) => exportToSvg(themedBoard(), exportElements(selection), transparent)}
          onExportDrawio={selection => exportToDrawio(themedBoard(), exportElements(selection))}
          onExportImage={handleExportImage}
          onExportProject={scope => exportProjectFile(boardRef.current, scope)}
          onExportPdf={async scope => { if(boardRef.current.largeMarkdown&&scope!=="canvas")throw new Error("Download this large document as Markdown. Whole-document PDF rendering would use too much memory."); const snapshot = structuredClone({...themedBoard(),elements:exportElements(false)}); const { exportProjectPdf } = await import("@/draw/projectPdf"); await exportProjectPdf(snapshot, scope, {notesPalette}); }}
          onImportFile={file=>importCoordinator.current?.start(file)||Promise.resolve()}
          onOpenUploadedFiles={()=>{if(!importCoordinator.current?.isBusy())setUploadedFilesOpen(true);}}
          onExportJson={handleExportJson}
          onExportMarkdown={handleExportMarkdown}
          onCopyClipboard={handleCopyClipboard}
          onTogglePresentation={beginPresentation}
          onShowShortcuts={() => setIsShortcutsOpen(true)}
          onOpenCommandPalette={() => setCommandOpen(true)}
        /></div>
      )}

      <main inert={!roomReady} ref={splitRef} className={`relative flex min-h-0 flex-1 w-full overflow-clip ${narrowSplit ? "flex-col" : ""} ${!isPresentationOpen && !focusMode ? "workspace-main-offset" : ""}`} >
        {viewMode === "tasks" && !isPresentationOpen && !focusMode && (
          <React.Suspense fallback={<div role="status" className="flex-1 p-5 text-sm text-neutral-400">Opening tasks…</div>}>
            <TaskWorkspace key={board.id} boardId={board.id} title={board.title} initialTasks={board.tasks ?? []}
              onChange={tasks => updateLocalWorkspace({ tasks })} />
          </React.Suspense>
        )}
        {viewMode === "writing" && !isPresentationOpen && !focusMode && (
          <React.Suspense fallback={<div role="status" className="flex-1 p-5 text-sm text-neutral-400">Opening writing…</div>}>
            <WritingWorkspace key={board.id} boardId={board.id} title={board.title} theme={theme} preset={workspaceThemes.canvas} initialStrokes={board.writing ?? []}
              onChange={writing => updateLocalWorkspace({ writing })} />
          </React.Suspense>
        )}
        {viewMode === "slides" && !isPresentationOpen && !focusMode && <React.Suspense fallback={<div role="status" className="flex-1 p-5 text-sm text-neutral-400">Opening presentation…</div>}><PresentationWorkspace key={board.id} boardId={board.id} title={board.title} notes={board.markdownNotes || ""} onReportBug={() => { setBoardToolsSection("report"); setBoardToolsOpen(true); }} onCanvasSnapshot={async () => {
          const snapshot = structuredClone(boardRef.current);
          const frames = snapshot.elements.filter(el => el.type === "frame").sort((a,b) => a.y-b.y || a.x-b.x);
          const { renderToCanvas } = await import("@/draw/export");
          const groups = frames.length ? frames.map(frame => snapshot.elements.filter(el => el.id === frame.id || el.type !== "frame" && el.x >= frame.x && el.y >= frame.y && el.x + el.width <= frame.x + frame.width && el.y + el.height <= frame.y + frame.height)) : [snapshot.elements];
          const images: string[] = [];
          for (const elements of groups) { const canvas = await renderToCanvas(elements,theme,1,false,snapshot.elements,themedBoard().background,snapshot.gridType); if(canvas) { images.push(canvas.toDataURL("image/png")); canvas.width=canvas.height=1; } }
          return images;
        }} /></React.Suspense>}
        {(viewMode === "notes" || viewMode === "split") && !isPresentationOpen && <section aria-label="Board notes" data-notes-theme={workspaceThemes.notes} data-notes-mode={notesMode} style={{...workspaceThemeStyle(workspaceThemes.notes,notesMode,true,logoStyle),...(viewMode === "split" ? narrowSplit ? { width: "100%", height: Math.min(notesHeight, splitBounds.height - 160) } : { width: Math.min(notesWidth, splitBounds.width - 280) } : {})}} className={`notes-theme board-notes min-h-0 ${focusMode ? "hidden" : ""} ${viewMode === "notes" ? "w-full min-w-0 flex-1" : "shrink-0"}`}><NotesThemeContext.Provider value={{mode:notesMode,onModeChange:mode=>{const next={...workspaceThemes,notesMode:mode};setWorkspaceThemes(next);return savePreferences({workspaceThemes:next});}}}><React.Suspense fallback={<div role="status" className="h-full bg-white dark:bg-black p-4 text-xs text-neutral-400">Opening notes…</div>}>{board.largeMarkdown&&board.importedMarkdownId?<LargeMarkdownNotes initialView={markdownViewRequest?.id===board.id?markdownViewRequest.mode:undefined} viewToken={markdownViewRequest?.id===board.id?markdownViewRequest.token:undefined} key={board.importedMarkdownId} fileId={board.importedMarkdownId} onDownload={handleExportMarkdown}/>:<DocEditor saveStatus={saveError?"Not saved · retry from Board actions":"Saved on this device"} initialMarkdownView={markdownViewRequest?.id===board.id?markdownViewRequest.mode:undefined} markdownViewToken={markdownViewRequest?.id===board.id?markdownViewRequest.token:undefined} key={`${board.id}:${noteFocus?.token || 0}`} focusRange={noteFocus} noteId={board.id} title={board.title} getNotes={()=>getAllBoards().filter(summary=>!isRoomBoardId(summary.id)&&(summary.workspaceId||"personal")===workspaceId).map(summary=>getBoard(summary.id)).filter((note):note is Board=>!!note).map(({id,title,markdownNotes})=>({id,title,markdownNotes}))} onOpenNote={id=>{const note=getBoard(id);if(!note)return false;note.viewMode="notes";if(!saveBoard(note))return false;handleSelectBoard(id);return true;}} onCreateNote={title=>{const currentId=boardRef.current.id;try{const note=createBoard(title,undefined,workspaceId);note.viewMode="notes";if(!saveBoard(note))throw new Error("Could not save note");refreshBoardsList();return {id:note.id,title:note.title,markdownNotes:note.markdownNotes};}finally{setActiveBoardId(currentId);}}} value={board.markdownNotes || ""} onChange={markdownNotes => persist({ ...boardRef.current, markdownNotes })} onExportMarkdown={handleExportMarkdown} theme={notesMode} themeColors={notesPalette} />}</React.Suspense></NotesThemeContext.Provider></section>}
        {viewMode === "split" && !isPresentationOpen && !focusMode && <div role="separator" aria-label="Resize notes panel" aria-orientation={narrowSplit ? "horizontal" : "vertical"} aria-valuemin={narrowSplit ? 160 : 220} aria-valuemax={narrowSplit ? Math.max(160, splitBounds.height - 160) : Math.max(220, splitBounds.width - 280)} aria-valuenow={Math.round(narrowSplit ? notesHeight : notesWidth)} tabIndex={0} className={`split-handle z-30 shrink-0 touch-none bg-neutral-800 hover:bg-neutral-500 focus-visible:bg-neutral-500 focus-visible:outline-none ${narrowSplit ? "h-1.5 w-full cursor-row-resize" : "w-1.5 cursor-col-resize"}`} onDoubleClick={() => { setNotesWidth(360); setNotesHeight(300); }} onKeyDown={e => { if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) {
          e.preventDefault(); e.stopPropagation();
          const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 20 : -20;
          if (narrowSplit) setNotesHeight(h => Math.max(160, Math.min(e.key === "Home" ? 160 : e.key === "End" ? Infinity : h + delta, splitBounds.height - 160)));
          else setNotesWidth(w => clampNotesWidth(e.key === "Home" ? 220 : e.key === "End" ? Infinity : w + delta));
        } }} onPointerDown={beginSplitDrag} />}

        <div
          ref={containerRef}
          onDragOver={event=>{if(event.dataTransfer.types.includes("Files")){event.preventDefault();event.dataTransfer.dropEffect="copy";setDragFiles(true);}}}
          onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDragFiles(false);}}
          onDrop={event=>{if(!event.dataTransfer.files.length)return;event.preventDefault();setDragFiles(false);const r=canvasRef.current?.getBoundingClientRect();void uploadAssets(Array.from(event.dataTransfer.files),r?{x:event.clientX-r.left,y:event.clientY-r.top}:undefined);}}
          className={`relative min-h-0 min-w-0 flex-1 overflow-clip bg-white dark:bg-black ${!drawingView && !isPresentationOpen && !focusMode ? "hidden" : ""}`}
        >
            {dragFiles&&<div aria-hidden="true" className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-neutral-400 bg-neutral-500/10 text-sm text-neutral-200">Drop images or files onto this board</div>}
            <canvas ref={canvasRef} tabIndex={0} aria-label="Drawing canvas" data-theme={theme} data-background={displayBackground.fill} className="absolute inset-0 block h-full w-full touch-none select-none" style={{ backgroundColor: displayBackground.fill, backgroundImage: lightCanvas ? "conic-gradient(#e4e4e7 25%, transparent 0 50%, #e4e4e7 0 75%, transparent 0)" : "conic-gradient(#27272a 25%, transparent 0 50%, #27272a 0 75%, transparent 0)", backgroundSize: "16px 16px" }} />

            {showWelcome && <CanvasWelcome
              theme={theme}
              onStartSticky={() => startWelcomeTool("sticky", {})}
              onStartSketch={() => startWelcomeTool("pencil", {})}
              onInsertMindMap={insertWelcomeMindMap}
              onOpenTemplates={() => setIsTemplatesOpen(true)}
              onOpenThemes={() => setThemesOpen(true)}
              onChooseMood={chooseWelcomeMood}
              onDismiss={() => setWelcomeDismissedFor(board.id)}
            />}

            {codeElement?.type === "text" && <CodeEditor onReveal={revealCanvasEditor} viewport={{ ...stageSize, top: editorViewportTop }} initialView={codeInitialView} onViewChange={view=>{setCodeSelection(previous=>previous.start===view.selectionStart&&previous.end===view.selectionEnd?previous:{start:view.selectionStart,end:view.selectionEnd});codeViews.current.set(codeElement.id,view);if(codeViews.current.size>256)codeViews.current.delete(codeViews.current.keys().next().value!);engineRef.current?.setCodeScroll(codeElement.id,{x:view.scrollLeft,y:view.scrollTop});}} background={canvasElementAppearance(codeElement, lightCanvas, board.elements)} key={codeElement.id} formatting={codeElement} onResizeText={resizeCodeText} onHistory={redo=>{if(redo)engineRef.current?.redo();else engineRef.current?.undo();}} onFormat={patch=>{const key=Object.keys(patch)[0] as 'bold'|'italic'|'underline'|'strikethrough';const state=rangeFormattingState(codeElement.text,codeElement.textRanges,codeElement,codeSelection.start,codeSelection.end);applyCodeAppearance({[key]:state[key]!==true});}} value={codeElement.text} language={codeElement.codeLanguage || "auto"} fontSize={codeElement.fontSize} zoom={codeViewport.zoom} x={(codeElement.x - 16) * codeViewport.zoom + codeViewport.pan.x} y={(codeElement.y - 16) * codeViewport.zoom + codeViewport.pan.y} width={codeElement.width} height={codeElement.height} onChange={(text, language) => engineRef.current?.updateCode(codeElement.id, text, language)} onClose={() => { engineRef.current?.finishCode(); setCodeId(null); }} />}
            {inlineText && (
              <>
                {/* Document-specific list tools; ordinary canvas text stays unobstructed. */}
                {selectedElement?.type === "text" && selectedElement.isDocCard && <div
                  role="toolbar" aria-label="Document formatting"
                  onMouseDown={e=>e.preventDefault()}
                  style={{position:"absolute",left:`clamp(8px, ${inlineScreenX}px, calc(100% - 216px))`,top:Math.max(8,inlineScreenY-40),zIndex:40}}
                  className="flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-1 py-1 text-xs shadow-lg">
                  {[{label:"Heading",icon:Heading1,prefix:"#"},{label:"Bullet list",icon:List,prefix:"•"},{label:"Numbered list",icon:ListOrdered,prefix:"1."},{label:"Checklist",icon:CheckSquare,prefix:"[ ]"},{label:"Quote",icon:Quote,prefix:">"}].map(tool=><button type="button" key={tool.label} aria-label={tool.label} title={tool.label} className="note-tool" onClick={()=>handleInsertPrefix(tool.prefix)}><tool.icon className="h-4 w-4"/></button>)}
                  <button type="button" aria-label="Finish document editing" title="Finish · Ctrl/Cmd+Enter" className="note-tool text-neutral-400" onClick={commitInline}><Check className="h-4 w-4"/></button>
                </div>}

                <RangeTextEditor listLayout={inlineLayout?.lines.some(line => line.listTextOffset !== undefined) ? inlineLayout : undefined} onBeforeEdit={(start,end,changes)=>{inlineEditSelection.current??={start,end};inlineEditChanges.current=changes;}} onHistory={changeInlineHistory} light={lightCanvas} textRanges={inlineText.textRanges} fontScale={zoom} onSelect={event=>setTextSelection({start:event.currentTarget.selectionStart,end:event.currentTarget.selectionEnd})}
                  className="canvas-text-editor resize-none select-text"
                  data-surface={inlineText.kind === "sticky" ? "sticky" : "canvas"}
                  ref={inlineTextareaRef}
                  value={inlineText.text}
                  onScroll={event => { event.currentTarget.scrollLeft = 0; event.currentTarget.scrollTop = 0; }}
                  aria-label="Edit text"
                  onChange={(e) => { setTextSelection({start:e.currentTarget.selectionStart,end:e.currentTarget.selectionEnd}); setInlineText((prev) => (prev ? { ...prev, text: e.target.value } : null)); }}
                  onBlur={event => {
                    if (event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("[data-text-controls]")) return;
                    commitInline();
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if(handleInlineHistory(e))return;
                    const mod = e.ctrlKey || e.metaKey;
                    const key = e.key.toLowerCase();
                    const format = key === "b" ? "bold" : key === "i" ? "italic" : key === "u" ? "underline" : key === "x" && e.shiftKey ? "strikethrough" : null;
                    if (mod && format && isInlineTextual) {
                      e.preventDefault();
                      e.stopPropagation();
                      const current = inlineTextStateRef.current;
                      if (current) updateInlineStyle({[format]: rangeFormattingState(current.text,current.textRanges,current,e.currentTarget.selectionStart,e.currentTarget.selectionEnd)[format] !== true});
                      return;
                    }
                    // Size first: Mac browsers can report Cmd+Shift+Period as Escape.
                    const sizeDelta = textSizeShortcut(e.nativeEvent);
                    if (sizeDelta) {
                      e.preventDefault();
                      e.stopPropagation();
                      adjustInlineFontSize(sizeDelta);
                      return;
                    }
                    if (e.key === "Escape" || (e.key === "Enter" && mod)) {
                      e.preventDefault();
                      commitInline();
                      return;
                    }
                  }}
                  placeholder={inlinePlaceholder || undefined}
                  wrap={!inlineText.boxWidth && (inlineText.kind === "new-text" || inlineText.kind === "text" && selectedElement?.type === "text" && !selectedElement.isDocCard && !selectedElement.isCodeCard) ? "off" : "soft"}
                  spellCheck={false}
                  style={{
                    position: "absolute",
                    left: `${inlineScreenX}px`,
                    top: `${inlineScreenY}px`,
                    width: `${inlineText.screenWidth ?? Math.max(160, Math.max(...inlineText.text.split("\n").map((l) => l.length), 6) * inlineText.fontSize * zoom * 0.62 + 32)}px`,
                    minHeight: inlineText.screenHeight ? `${inlineText.screenHeight}px` : `${inlineText.fontSize * zoom * 1.5 + 16}px`,
                    fontSize: `${inlineText.fontSize * zoom}px`,
                    lineHeight: 1.35,
                    fontFamily: inlineFamily,
                    fontWeight: inlineText.bold ? 700 : 500,
                    fontStyle: inlineText.italic ? "italic" : "normal",
                    textDecoration: [inlineText.underline && "underline", inlineText.strikethrough && "line-through"].filter(Boolean).join(" ") || "none",
                    textAlign: inlineTextAlign,
                    color: selectedElement ? canvasElementAppearance({...selectedElement,stroke:inlineText.color || "#FFFFFF"},lightCanvas,board.elements).stroke : neutralInk(inlineText.color || "#FFFFFF",lightCanvas),
                    zIndex: 35,
                    background: "transparent",
                    border: "none",
                    borderRadius: 0,
                    padding: 0,
                    outline: inlineText.boxWidth && inlineText.kind !== "sticky" && !(selectedElement?.type === "text" && selectedElement.isDocCard) ? `1px solid ${uiAccent(lightCanvas)}` : "none",
                    outlineOffset: "3px",
                    resize: "none",
                    overflowX: "visible",
                    overflowY: "visible",
                    boxShadow: "none",
                    ...(inlineText.kind === "label" && selectedElement?.type === "arrow" ? arrowLabelEditorStyle(viewport.zoom, lightCanvas) : {}),
                  }}
                />
              </>
            )}

            {!isPresentationOpen && !focusMode && (
              <TopToolbar
                onUploadAssets={() => assetInputRef.current?.click()}
                uploadingAssets={assetBusy}
                onHeightChange={setToolbarHeight}
                selectedTool={selectedTool}
                setSelectedTool={tool => { engineRef.current?.setTool(tool); setSelectedTool(tool); }}
                onUndo={() => {if(inlineTextStateRef.current)changeInlineHistory(false);else engineRef.current?.undo();}}
                onRedo={() => {if(inlineTextStateRef.current)changeInlineHistory(true);else engineRef.current?.redo();}}
                canUndo={inlineText&&!initialRoomId?inlineHistoryAvailability.undo:canUndo}
                canRedo={inlineText&&!initialRoomId?inlineHistoryAvailability.redo:canRedo}
                onOpenIconPicker={() => setIsIconPickerOpen(true)}
                theme={theme}
                onOpenCommandPalette={() => setCommandOpen(true)}
                quickColors={recentColors}
                onQuickColor={applyQuickColor}
              />
            )}

            {!isPresentationOpen && !focusMode && selectedTool === "eraser" && <EraserControls size={eraserSize} mode={eraserMode} top={toolbarHeight+24} onChange={(size,mode)=>{setEraserSize(size);setEraserMode(mode);engineRef.current?.setEraserOptions(size,mode);}}/>}

            {!isPresentationOpen && !focusMode && (
              <div data-text-controls onKeyDown={handleInlineHistory} onBlur={event => {
                if (event.relatedTarget === inlineTextareaRef.current || event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("[data-text-controls]")) return;
                if (inlineTextStateRef.current) commitInline();
              }}><PropertiesPanel
                background={displayBackground}
                onBackgroundChange={background => persist({ ...boardRef.current, background })}
                isOpen={appearanceOpen}
                onOpenChange={setAppearanceOpen}
                topOffset={toolbarHeight + 24}
                canvasSize={stageSize}
                selectedTool={selectedTool}
                isTextEditing={textOptionsVisible}
                preserveTextFocus={isInlineTextual || !!codeElement}
                selectedElement={codeElement?.type==='text'?{...codeElement,...(codeSelection.end>codeSelection.start?rangeStyleAt(codeElement.textRanges,codeSelection.start):{})}:inlineText?.kind === "label" && selectedElement?.type === "arrow" ? {...selectedElement,label:inlineText.text} : isInlineTextual && selectedElement && (selectedElement.type === "text" || selectedElement.type === "sticky") ? { ...selectedElement, fontSize: inlineText!.fontSize, fontFamily: inlineText!.fontFamily, textAlign: inlineText!.align, stroke: inlineText!.color, bold: inlineText!.bold, italic: inlineText!.italic, underline: inlineText!.underline, strikethrough: inlineText!.strikethrough, text: inlineText!.text, ...selectedTextStyle, ...(selectedTextStyle.color?{stroke:selectedTextStyle.color}:{}) } : selectedTool === "text" ? null : selectedElement}
                selectionCount={selectedElements.length}
                formattingState={codeElement?.type==='text'?rangeFormattingState(codeElement.text,codeElement.textRanges,codeElement,...(codeSelection.end>codeSelection.start?[codeSelection.start,codeSelection.end] as const:[0,codeElement.text.length] as const)):formattingState}
                currentStyle={isInlineTextual ? { ...currentStyle, fontSize: inlineText!.fontSize, fontFamily: inlineText!.fontFamily, textAlign: inlineText!.align, stroke: inlineText!.color, bold: inlineText!.bold, italic: inlineText!.italic, underline: inlineText!.underline, strikethrough: inlineText!.strikethrough, ...selectedTextStyle, ...(selectedTextStyle.color?{stroke:selectedTextStyle.color}:{}) } : currentStyle}
                onUpdateStyle={(st) => {
                  if(codeElement){
                    if(st.fontFamily&&codeSelection.start===codeSelection.end){
                      const next={...(engineRef.current?.currentStyle||currentStyle),fontFamily:st.fontFamily};
                      setCurrentStyle(next);if(engineRef.current)engineRef.current.currentStyle=next;
                    }
                    return;
                  }
                  if (st.stroke) rememberColor(st.stroke);
                  if (isInlineTextual) updateInlineStyle(st);
                  const { stroke, fill, fillStyle, fillOpacity, ...otherStyle } = st;
                  const editingExisting = selectedElements.length > 0 || isInlineTextual && inlineText?.kind !== "new-text";
                  const defaults = editingExisting ? otherStyle : st;
                  const nextStyle = { ...(engineRef.current?.currentStyle || currentStyle), ...defaults };
                  if (editingExisting && selectedElements.length > 1) {
                    const colors = { ...("stroke" in st ? { stroke } : {}), ...("fill" in st ? { fill } : {}), ...("fillStyle" in st ? { fillStyle } : {}), ...("fillOpacity" in st ? { fillOpacity } : {}) };
                    if (Object.keys(colors).length) engineRef.current?.updateSelectedElement(colors);
                  }
                  const editedElement = isInlineTextual && inlineText?.elementId ? engineRef.current?.getElements().find(element=>element.id===inlineText.elementId) : undefined;
                  const tools: ColorTool[] = isInlineTextual
                    ? [editedElement ? colorToolForElement(editedElement) : inlineText?.kind === "sticky" ? "sticky" : "text"].filter((tool):tool is ColorTool=>!!tool)
                    : editingExisting ? selectedElements.map(colorToolForElement).filter((tool):tool is ColorTool=>!!tool) : [colorToolRef.current];
                  const remembered = rememberToolColors(toolColorsRef.current,tools,st);
                  if(remembered!==toolColorsRef.current){
                    toolColorsRef.current=remembered;
                    savePreferences({toolColors:remembered});
                    Object.assign(nextStyle,remembered[colorToolRef.current]);
                  }
                  setCurrentStyle(nextStyle);
                  if (engineRef.current) engineRef.current.currentStyle = nextStyle;
                }}
                onUpdateElement={(props) => {
                  if(codeElement){applyCodeAppearance(props as Partial<ElementStyleProps>);return;}
                  if (inlineText?.kind === "label" && selectedElement?.type === "arrow" && "label" in props) {
                    setInlineText(previous => previous ? {...previous,text:props.label || ""} : null);
                    const rest = Object.fromEntries(Object.entries(props).filter(([key]) => key !== "label"));
                    if (Object.keys(rest).length) engineRef.current?.updateSelectedElement(rest);
                    return;
                  }
                  if (isInlineTextual && "text" in props && typeof props.text === "string") setInlineText(previous => previous ? { ...previous, text: props.text! } : null);
                  if (isInlineTextual) {
                    const rest=Object.fromEntries(Object.entries(props).filter(([key])=>!["fontSize","fontFamily","stroke","bold","italic","underline","strikethrough","text"].includes(key)));
                    if(Object.keys(rest).length)engineRef.current?.updateSelectedElement(rest);
                  } else if (selectedElements.length) engineRef.current?.updateSelectedElement(props);
                }}
                onDuplicate={() => { commitInline(); engineRef.current?.duplicateSelected(); }}
                onDelete={() => { commitInline(); engineRef.current?.deleteSelected(); }}
                onBringToFront={() => { commitInline(); engineRef.current?.bringToFront(); }}
                onSendToBack={() => { commitInline(); engineRef.current?.sendToBack(); }}
                onSwapArrow={() => engineRef.current?.swapSelectedArrows()}
                onChangeFontSize={delta => {
                  if(codeElement?.type==='text')resizeCodeText(delta);
                  else if (isInlineTextual) adjustInlineFontSize(delta);
                  else {
                    engineRef.current?.changeFontSize(delta);
                  }
                }}
                theme={theme}
              /></div>
            )}

            {!isPresentationOpen && !focusMode && (viewMode === "canvas" || viewMode === "split") && selectedElements.length > 0 && !inlineText && !codeElement && (
              <SelectionActionBar
                selection={selectedElements}
                onColor={applyQuickColor}
                onDuplicate={() => { commitInline(); engineRef.current?.duplicateSelected(); }}
                onDelete={() => { commitInline(); engineRef.current?.deleteSelected(); }}
                onBringToFront={() => { commitInline(); engineRef.current?.bringToFront(); }}
                onSendToBack={() => { commitInline(); engineRef.current?.sendToBack(); }}
                onOpenAppearance={() => setAppearanceOpen(true)}
              />
            )}

            {!isPresentationOpen && !focusMode && selectedElements.length > 1 && <SelectionTools selection={selectedElements} onUndo={() => engineRef.current?.undo()} onRedo={() => engineRef.current?.redo()} onConnect={() => engineRef.current?.connectSelected()} onArrange={mode => engineRef.current?.arrangeSelected(mode)} />}

            {!isPresentationOpen && !focusMode && (viewMode === "canvas" || viewMode === "split") && <Minimap
              elements={board.elements}
              selected={selectedElements}
              viewport={viewport}
              width={stageSize.width}
              height={stageSize.height}
              open={minimapOpen}
              onToggle={() => setMinimapOpen(open => { const next = !open; savePreferences({ minimapOpen: next }); return next; })}
              onNavigate={point => engineRef.current?.centerOn(point)}
              onFit={() => engineRef.current?.fitToContent()}
              theme={theme}
            />}

            {!isPresentationOpen && !focusMode && (
              <ZoomBar
                zoom={zoom}
                onZoomIn={() => engineRef.current?.zoomIn()}
                onZoomOut={() => engineRef.current?.zoomOut()}
                onResetZoom={() => engineRef.current?.resetZoom()}
                onFitToContent={() => engineRef.current?.fitToContent()}
                onFitToSelection={() => engineRef.current?.fitToSelection()}
                hasSelection={selectedElements.length > 0}
                theme={theme}
              />
            )}
        </div>
      </main>

      {initialRoomId && !roomReady && <div role="status" className="fixed left-1/2 top-20 z-40 w-[min(400px,90vw)] -translate-x-1/2 rounded-xl border border-neutral-500/30 bg-neutral-900 p-4 text-center text-sm text-neutral-300"><p>{roomError || "Connecting to your room…"}</p><p className="mt-2 text-xs text-neutral-500">Start the collaboration server or check your connection. Drawing unlocks after the room syncs.</p><div className="mt-3 flex justify-center gap-4">{roomError && roomStatus !== "expired" && <button data-ui-tone="pending" onClick={() => { setRoomError(""); setRoomStatus("connecting"); setRoomAttempt(attempt => attempt + 1); }} className="text-xs text-neutral-400 underline">Retry connection</button>}<button data-ui-tone="danger" onClick={handleLeaveRoom} className="text-xs text-neutral-400 underline">Leave room</button></div></div>}
      {focusMode && <button onClick={exitFocus} aria-label="Show controls" aria-keyshortcuts="Escape Shift+Z" title="Show controls · Escape or Shift+Z" className="absolute right-2 top-2 z-40 flex h-8 w-8 items-center justify-center rounded-lg border border-neutral-700 bg-neutral-900/80 text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-white focus-visible:outline-2 focus-visible:outline-black dark:focus-visible:outline-white"><PanelsTopLeft className="h-4 w-4" /></button>}
      <input ref={assetInputRef} type="file" multiple aria-label="Upload files" className="hidden" onChange={event=>{const files=Array.from(event.target.files||[]);event.target.value="";void uploadAssets(files);}}/>
      {!isPresentationOpen&&!focusMode&&(assetBusy||assetError||assetNotice)&&<div role={assetError?"alert":"status"} className="absolute right-3 top-24 z-50 max-w-[min(360px,calc(100vw-24px))] rounded-xl border border-neutral-700 bg-neutral-900 p-3 text-xs text-neutral-300 shadow-sm"><div className="flex items-start gap-3"><p className={assetError?"text-neutral-300":""}>{assetBusy?"Uploading files…":assetError||assetNotice}</p>{!assetBusy&&<button data-ui-tone="neutral" type="button" aria-label="Dismiss upload message" className="note-tool shrink-0" onClick={()=>{setAssetError("");setAssetNotice("");}}><X className="h-3.5 w-3.5"/></button>}</div><p className="mt-2 text-[11px] text-neutral-500">Files stay on this device. Available space depends on your browser.</p></div>}
      {!isPresentationOpen&&!focusMode&&(viewMode==="canvas"||viewMode==="split")&&selectedElement?.type==="text"&&selectedElement.attachment&&<div className="absolute bottom-16 left-1/2 z-30 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs"><span className="max-w-48 truncate" title={selectedElement.attachment.name}>{selectedElement.attachment.name}</span><button data-ui-tone="info" type="button" aria-label="Download attachment" onClick={downloadSelectedAttachment} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-neutral-300 hover:bg-neutral-800"><Download className="h-3.5 w-3.5"/>Download</button></div>}
      <PresentationMode isActive={isPresentationOpen} onExit={endPresentation} title={board.title} theme={theme} frames={frames} index={presentationIndex} onIndex={setPresentationIndex} />
      {!isPresentationOpen && !focusMode && (drawingView || viewMode === "notes") && <button type="button" aria-label="Report bug" title="Report a bug" onClick={() => { setBoardToolsSection("report"); setBoardToolsOpen(true); }} className="absolute bottom-3 left-2 z-30 inline-flex h-8 items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900/95 px-1.5 text-[11px] text-neutral-400 hover:bg-neutral-800 hover:text-white focus-visible:outline-2 focus-visible:outline-black dark:focus-visible:outline-white"><Bug aria-hidden="true" className="h-3 w-3"/>Report bug</button>}
      <FileImportController ref={importCoordinator} onImport={handleImportFile}/>
      {uploadedFilesOpen&&<MarkdownFileLibrary open={uploadedFilesOpen} onClose={()=>setUploadedFilesOpen(false)} activeId={board.importedMarkdownId} onOpen={openUploadedFile} onDeleted={refreshAfterFileDelete}/>}
      <BoardTools initialSection={boardToolsSection} open={boardToolsOpen} onClose={() => setBoardToolsOpen(false)} board={board} selection={librarySelection} historyError={historyError} onHistorySaved={() => setHistoryError("")} onOpenCopy={(source, title) => { const copy = importBoardFile(JSON.stringify({ ...source, title })); if (!copy) throw new Error("Could not create a board. Check available browser storage."); copy.title = title; if (!saveBoard(copy)) throw new Error("Could not save the new board."); moveBoardToWorkspace(copy.id, workspaceId); handleSelectBoard(copy.id); }} onFind={(id, index, length) => {
        if (index !== undefined) {
          persist({ ...boardRef.current, viewMode: "notes" });
          setNoteFocus(previous => ({ start: index, end: index + (length || 0), token: (previous?.token || 0) + 1 }));
        } else { if (!drawingView) persist({ ...boardRef.current, viewMode: "canvas" }); requestAnimationFrame(() => { const element = containerRef.current; if (element) engineRef.current?.resize(element.clientWidth, element.clientHeight); engineRef.current?.focusElements([id]); }); }
      }} />

      <IconPickerModal
        isOpen={isIconPickerOpen}
        onClose={() => setIsIconPickerOpen(false)}
        onSelectIcon={(iconId) => engineRef.current?.addIconElement(iconId)}
        onSelectOnline={(name, id, svg, viewBox) => engineRef.current?.addOnlineIcon(name, id, svg, viewBox)}
        theme={theme}
      />

      <TemplatesModal isOpen={isTemplatesOpen} onClose={() => setIsTemplatesOpen(false)} onSelectTemplate={handleSelectTemplate} theme={theme} background={displayBackground} />

      <Reminders open={remindersOpen} onClose={()=>setRemindersOpen(false)}/>
      <WorkspaceThemes open={themesOpen} onClose={()=>setThemesOpen(false)} mode={theme} notesMode={notesMode} current={workspaceThemes} logoStyle={logoStyle} onLogoStyleChange={value=>{setLogoStyle(value);return savePreferences({logoStyle:value});}} onApply={(preset,scope,useThemeBackground)=>{const next=applyWorkspaceTheme(workspaceThemes,preset,scope);setWorkspaceThemes(next);if(scope!=="notes"&&useThemeBackground)persist({...boardRef.current,background:{fill:"#121212",fillStyle:"solid",fillOpacity:1}});return savePreferences({workspaceThemes:next});}} />
      {commandOpen && <CommandPalette onClose={() => setCommandOpen(false)} commands={commands} />}
      <ShortcutsModal isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} theme={theme} />

      <BoardsSidebar
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        workspaces={workspaces}
        workspaceId={workspaceId}
        onChangeWorkspace={setWorkspaceId}
        onCreateWorkspace={name => { const workspace = createWorkspace(name); setWorkspaces(getWorkspaces()); setWorkspaceId(workspace.id); }}
        onMoveBoard={(id, nextWorkspace) => { moveBoardToWorkspace(id, nextWorkspace); if (id === board.id) { const updated = getBoard(id); if (updated) { boardRef.current = updated; setBoard(updated); setWorkspaceId(updated.workspaceId || "personal"); } } refreshBoardsList(); }}
        boards={boardsList}
        activeBoardId={board.id}
        onSelectBoard={handleSelectBoard}
        onCreateBoard={handleCreateBoard}
        onDuplicateBoard={handleDuplicateBoard}
        onDeleteBoard={handleDeleteBoard}
        onImportFile={file=>importCoordinator.current?.start(file)||Promise.resolve()}
        theme={theme}
      />
    </div>
  );
}
