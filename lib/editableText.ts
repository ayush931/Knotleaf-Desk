export function editableCaretBounds(editor: HTMLTextAreaElement, value: string) {
  const selection = window.getSelection();
  if (!selection?.focusNode || !editor.contains(selection.focusNode)) return;
  const trailingLine = (!value || value.endsWith('\n')) && editor.selectionEnd === value.length;
  if (trailingLine) {
    const lastLine = editor.querySelector('[data-editor-caret]')?.getBoundingClientRect();
    if (lastLine?.height) return lastLine;
  }
  const range = document.createRange();
  range.setStart(selection.focusNode, selection.focusOffset);
  range.collapse(true);
  const caret = range.getBoundingClientRect();
  if (caret.height) return caret;
}
/** Read contenteditable text without losing browser-created block and BR line breaks. */
export function editableText(root: Node, prefix = false): string {
 const children = Array.from(root.childNodes).filter(node => !(node.nodeType === 1 && (node as Element).hasAttribute('data-editor-caret')));
 if (!prefix && children.length === 1 && children[0].nodeType === 1 && (children[0] as Element).tagName === 'BR') return '';
 let text = '', previous: {text:string;block:boolean}|undefined;
 for (const child of children) {
  const element = child.nodeType === 1 ? child as Element : null;
  const block = !!element && /^(DIV|P|LI)$/.test(element.tagName);
  const value = child.nodeType === 3 ? child.textContent || '' : element?.tagName === 'BR' ? '\n' : editableText(child);
  if (previous && (block || previous.block) && !previous.text.endsWith('\n')) text += '\n';
  text += value; previous = {text:value,block};
 }
 return text;
}

export interface TextChange {start:number;end:number;text:string}
export interface TextEdit { text:string;start:number;end:number;changes?:TextChange[] }

const LIST_MARKER = /^([ \t]*)((?:[-*+]\s+)?\[\s*[xX]?\s*\]|(\d+)[.)]|(?:--|->|[•○▪■◆◇–→▸*\-+]))(\s+)/;
const ORDERED_LINE = /^([ \t]*)(\d+)([.)]\s+)/;

export function indentWidth(indent: string): number {
 let width = 0;
 for (const ch of indent) width += ch === '\t' ? 2 : 1;
 return width;
}

function lineIndentWidth(line: string): number {
 return indentWidth(line.match(/^[ \t]*/)?.[0] || '');
}

function outdentPrefix(indent: string): string {
 const remove = indent.match(/(?: {1,2}|\t)$/)?.[0].length || 0;
 return indent.slice(0, indent.length - remove);
}

function applyChangesToText(text: string, changes: TextChange[]): string {
 let next = text;
 for (const change of [...changes].sort((a, b) => b.start - a.start)) {
  next = next.slice(0, change.start) + change.text + next.slice(change.end);
 }
 return next;
}

function mapOffset(position: number, changes: TextChange[]): number {
 let delta = 0;
 for (const change of [...changes].sort((a, b) => a.start - b.start)) {
  if (change.start > position) break;
  const removed = change.end - change.start;
  delta += change.text.length - Math.min(removed, Math.max(0, position - change.start));
 }
 return position + delta;
}

function lineOffsets(lines: string[]): number[] {
 const offsets: number[] = [];
 let pos = 0;
 for (const line of lines) {
  offsets.push(pos);
  pos += line.length + 1;
 }
 return offsets;
}

/**
 * Compute sequential renumbering edits for contiguous ordered list blocks
 * touching any of the given (lineIndex, targetIndentWidth) seeds.
 */
export function renumberOrderedListChanges(
 text: string,
 seeds: { line: number; width: number; resetToOne?: boolean }[]
): TextChange[] {
 if (!seeds.length) return [];
 const lines = text.split('\n');
 const offsets = lineOffsets(lines);
 const visitedBlocks = new Set<string>();
 const edits = new Map<number, TextChange>();

 for (const seed of seeds) {
  if (seed.line < 0 || seed.line >= lines.length) continue;
  let i = seed.line;
  while (i > 0) {
   const prev = lines[i - 1];
   if (!prev.trim()) break;
   const w = lineIndentWidth(prev);
   if (w > seed.width) { i--; continue; }
   if (w < seed.width) break;
   if (!ORDERED_LINE.test(prev)) break;
   i--;
  }
  let first = i;
  while (first < lines.length) {
   const line = lines[first];
   if (!line.trim()) { first = -1; break; }
   const w = lineIndentWidth(line);
   if (w > seed.width) { first++; continue; }
   if (w < seed.width) { first = -1; break; }
   if (ORDERED_LINE.test(line)) break;
   first = -1; break;
  }
  if (first < 0) continue;
  const blockKey = `${first}:${seed.width}`;
  if (visitedBlocks.has(blockKey)) continue;
  visitedBlocks.add(blockKey);

  const firstMatch = ORDERED_LINE.exec(lines[first]);
  if (!firstMatch) continue;
  let expected = seed.resetToOne && first === seed.line ? 1 : Number(firstMatch[2]);

  for (let j = first; j < lines.length; j++) {
   const line = lines[j];
   if (!line.trim()) break;
   const w = lineIndentWidth(line);
   if (w > seed.width) continue;
   if (w < seed.width) break;
   const m = ORDERED_LINE.exec(line);
   if (!m) break;
   const currentNum = m[2];
   const nextNum = String(expected);
   if (currentNum !== nextNum) {
    const numStart = offsets[j] + m[1].length;
    edits.set(numStart, { start: numStart, end: numStart + currentNum.length, text: nextNum });
   }
   expected++;
  }
 }

 return [...edits.values()].sort((a, b) => a.start - b.start);
}

/** The same Enter/Tab transaction is used for hardware and software keyboard input. */
export function textEdit(text:string,start:number,end:number,command:'enter'|'indent'|'outdent',soft=false): TextEdit {
 start=Math.max(0,Math.min(text.length,start));end=Math.max(start,Math.min(text.length,end));
 const lineStart=start===0?0:text.lastIndexOf('\n',start-1)+1;
 if(command==='enter'){
  const lineEndIndex = text.indexOf('\n', end);
  const lineEnd = lineEndIndex < 0 ? text.length : lineEndIndex;
  const fullLine = text.slice(lineStart, lineEnd);
  const match = !soft ? LIST_MARKER.exec(fullLine) : null;
  const markerEnd = match ? lineStart + match[0].length : -1;

  if (match && start >= markerEnd) {
   const indent = match[1];
   const marker = match[2];
   const orderedNum = match[3];
   const restAfterMarker = fullLine.slice(match[0].length);

   // Empty list item (with collapsed selection): outdent one level if nested, or exit list at top level.
   if (start === end && !restAfterMarker.trim()) {
    if (indent.length > 0) {
     const nextIndent = outdentPrefix(indent);
     const nextWidth = indentWidth(nextIndent);
     const normalizedMarker = orderedNum
      ? `1${marker.slice(-1)}`
      : marker.includes('[')
       ? marker.replace(/\[\s*[xX]?\s*\]/, '[ ]')
       : marker;
     const replacement = `${nextIndent}${normalizedMarker} `;
     const primary: TextChange = { start: lineStart, end: lineEnd, text: replacement };
     const midText = applyChangesToText(text, [primary]);
     const lineIdx = text.slice(0, lineStart).split('\n').length - 1;
     const renumber = orderedNum
      ? renumberOrderedListChanges(midText, [
         { line: lineIdx, width: nextWidth },
         { line: lineIdx + 1, width: indentWidth(indent), resetToOne: true },
        ])
      : [];
     const finalText = applyChangesToText(midText, renumber);
     const caret = mapOffset(lineStart + replacement.length, renumber);
     const changes = combineLineChanges(text, finalText);
     return { text: finalText, start: caret, end: caret, changes };
    }
    return { text: text.slice(0, lineStart) + text.slice(lineEnd), start: lineStart, end: lineStart };
   }

   // Continue list item.
   const nextMarker = orderedNum
    ? `${Number(orderedNum) + 1}${marker.slice(-1)} `
    : marker.includes('[')
     ? `${marker.replace(/\[\s*[xX]?\s*\]/, '[ ]')} `
     : `${marker} `;
   // Avoid leaving a double space when splitting right before a space in a list item.
   const consumeEnd = end < lineEnd && text[end] === ' ' && start > markerEnd && text[end - 1] !== ' ' ? end + 1 : end;
   const insert = '\n' + indent + nextMarker;
   const primary: TextChange = { start, end: consumeEnd, text: insert };
   const midText = applyChangesToText(text, [primary]);
   const midCaret = start + insert.length;
   if (orderedNum) {
    const newLineIdx = midText.slice(0, midCaret).split('\n').length - 1;
    const renumber = renumberOrderedListChanges(midText, [{ line: newLineIdx, width: indentWidth(indent) }]);
    if (renumber.length) {
     const finalText = applyChangesToText(midText, renumber);
     const caret = mapOffset(midCaret, renumber);
     const delta = insert.length - (consumeEnd - start);
     const originalChanges: TextChange[] = [
      primary,
      ...renumber.map(c => ({ start: c.start - delta, end: c.end - delta, text: c.text })),
     ];
     return { text: finalText, start: caret, end: caret, changes: originalChanges };
    }
   }
   return { text: midText, start: midCaret, end: midCaret };
  }

  const insert='\n',caret=start+1;
  return {text:text.slice(0,start)+insert+text.slice(end),start:caret,end:caret};
 }

 return indentTextLines(text, start, end, command, true);
}

export function indentTextLines(text: string, start: number, end: number, command: 'indent' | 'outdent', renumberLists = false): TextEdit {
 const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
 const last=end>start&&text[end-1]==='\n'?end-1:end;
 const rawChanges:{at:number;remove:number;insert:string;lineIdx:number;oldWidth:number;newWidth:number;isOrdered:boolean}[]=[];
 const allLines = text.split('\n');
 let lineIdx = text.slice(0, lineStart).split('\n').length - 1;
 for(let at=lineStart;at<=last;lineIdx++){
  const lineText = allLines[lineIdx];
  const oldWidth = lineIndentWidth(lineText);
  const remove=command==='outdent'?(lineText.match(/^( {1,2}|\t)/)?.[0].length||0):0;
  if(command==='indent'||remove){
   const insert = command==='indent'?'  ':'';
   const newWidth = command==='indent' ? oldWidth + 2 : Math.max(0, oldWidth - (lineText[0] === '\t' ? 2 : remove));
   rawChanges.push({at,remove,insert,lineIdx,oldWidth,newWidth,isOrdered:ORDERED_LINE.test(lineText)});
  }
  const next=text.indexOf('\n',at);if(next<0||next>=last)break;at=next+1;
 }
 const primaryChanges: TextChange[] = rawChanges.map(c => ({ start: c.at, end: c.at + c.remove, text: c.insert }));
 const midText = applyChangesToText(text, primaryChanges);
 const midStart = mapOffset(start, primaryChanges);
 const midEnd = mapOffset(end, primaryChanges);

 const orderedTouched = renumberLists ? rawChanges.filter(c => c.isOrdered && c.lineIdx >= 0) : [];
 if (orderedTouched.length) {
  const seeds: { line: number; width: number; resetToOne?: boolean }[] = [];
  for (const c of orderedTouched) {
   seeds.push({ line: c.lineIdx, width: c.newWidth, resetToOne: true });
   if (c.lineIdx > 0) seeds.push({ line: c.lineIdx - 1, width: c.oldWidth });
   seeds.push({ line: c.lineIdx + 1, width: c.oldWidth });
  }
  const renumber = renumberOrderedListChanges(midText, seeds);
  if (renumber.length) {
   const finalText = applyChangesToText(midText, renumber);
   const finalStart = mapOffset(midStart, renumber);
   const finalEnd = mapOffset(midEnd, renumber);
   return {
    text: finalText,
    start: finalStart,
    end: finalEnd,
    changes: combineLineChanges(text, finalText),
   };
  }
 }

 return {text:midText,start:midStart,end:midEnd,changes:primaryChanges};
}

/** Express combined primary + renumber edits as non-overlapping line-level changes in original coordinates. */
function combineLineChanges(original: string, finalText: string): TextChange[] {
 const oldLines = original.split('\n');
 const newLines = finalText.split('\n');
 if (oldLines.length !== newLines.length) return [{ start: 0, end: original.length, text: finalText }];
 const offsets = lineOffsets(oldLines);
 const changes: TextChange[] = [];
 for (let i = 0; i < oldLines.length; i++) {
  if (oldLines[i] === newLines[i]) continue;
  let prefix = 0;
  while (prefix < oldLines[i].length && prefix < newLines[i].length && oldLines[i][prefix] === newLines[i][prefix]) prefix++;
  let suffix = 0;
  while (
   suffix < oldLines[i].length - prefix &&
   suffix < newLines[i].length - prefix &&
   oldLines[i][oldLines[i].length - 1 - suffix] === newLines[i][newLines[i].length - 1 - suffix]
  ) suffix++;
  changes.push({
   start: offsets[i] + prefix,
   end: offsets[i] + oldLines[i].length - suffix,
   text: newLines[i].slice(prefix, newLines[i].length - suffix),
  });
 }
 return changes;
}
