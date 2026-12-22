import { indentWidth, renumberOrderedListChanges, type TextChange } from './editableText';

export interface NoteEdit { value: string; start: number; end: number }
export type NoteFormat = 'heading' | 'bold' | 'italic' | 'bullet' | 'ordered' | 'checklist' | 'code' | 'quote';

const NOTE_LIST_MARKER = /^([ \t]*)([-*+]\s+(?:\[\s*[xX]?\s*\]\s+)?|(\d+)\.\s+)/;
const NOTE_ORDERED_LINE = /^([ \t]*)(\d+)\.\s+/;

function replace(value:string,start:number,end:number,text:string,selectionStart=start+text.length,selectionEnd=selectionStart):NoteEdit {
  return {value:value.slice(0,start)+text+value.slice(end),start:selectionStart,end:selectionEnd};
}

function applyNoteChanges(value: string, changes: TextChange[]): string {
  let next = value;
  for (const change of [...changes].sort((a, b) => b.start - a.start)) {
    next = next.slice(0, change.start) + change.text + next.slice(change.end);
  }
  return next;
}

function shiftOffset(position: number, changes: TextChange[]): number {
  let delta = 0;
  for (const change of [...changes].sort((a, b) => a.start - b.start)) {
    if (change.start > position) break;
    const removed = change.end - change.start;
    delta += change.text.length - Math.min(removed, Math.max(0, position - change.start));
  }
  return position + delta;
}

export function formatNotes(value:string,start:number,end:number,format:NoteFormat):NoteEdit {
  const selected=value.slice(start,end);
  if(format==='bold'||format==='italic'){
    const mark=format==='bold'?'**':'*';
    if(value.slice(Math.max(0,start-mark.length),start)===mark&&value.slice(end,end+mark.length)===mark&&start>=mark.length)
      return replace(value,start-mark.length,end+mark.length,selected,start-mark.length,end-mark.length);
    return replace(value,start,end,mark+selected+mark,start+mark.length,end+mark.length);
  }
  const lineStart=(start===0?0:value.lastIndexOf('\n',start-1)+1);
  const last=end>start&&value[end-1]==='\n'?end-1:end;
  const nextBreak=value.indexOf('\n',last),lineEnd=nextBreak<0?value.length:nextBreak;
  if(format==='code'){
    const content=selected||value.slice(lineStart,lineEnd),from=selected?start:lineStart,to=selected?end:lineEnd;
    const before=(from>0&&value[from-1]!=='\n'?'\n':'')+'```\n';
    const after='\n```'+(to<value.length&&value[to]!=='\n'?'\n':'');
    return replace(value,from,to,before+content+after,from+before.length,from+before.length+content.length);
  }
  const lines=value.slice(lineStart,lineEnd).split('\n');
  const strip=(line:string)=>line.replace(/^([ \t]*)(?:#{1,6}\s+|[-*+]\s+(?:\[\s*[xX]?\s*\]\s+)?|\d+\.\s+|>\s?)/,'$1');
  if(format==='ordered'){
    const all=lines.every(line=>NOTE_ORDERED_LINE.test(line));
    const text=lines.map((line,idx)=>{const plain=strip(line);return all?plain:plain.replace(/^([ \t]*)/,`$1${idx+1}. `);}).join('\n');
    const result=replace(value,lineStart,lineEnd,text,lineStart,lineStart+text.length);
    if(start===end){result.start=result.end=Math.max(lineStart,start+(text.length-(lineEnd-lineStart)));}
    return result;
  }
  const prefix={heading:'# ',bullet:'- ',checklist:'- [ ] ',quote:'> '}[format];
  const all=lines.every(line=>line.trimStart().startsWith(prefix));
  const text=lines.map(line=>{const plain=strip(line);return all?plain:plain.replace(/^([ \t]*)/,`$1${prefix}`);}).join('\n');
  const result=replace(value,lineStart,lineEnd,text,lineStart,lineStart+text.length);
  if(start===end){result.start=result.end=Math.max(lineStart,start+(text.length-(lineEnd-lineStart)));}
  return result;
}

export function indentNotes(value:string,start:number,end:number,outdent=false):NoteEdit {
  const from=(start===0?0:value.lastIndexOf('\n',start-1)+1),last=end>start&&value[end-1]==='\n'?end-1:end;
  const next=value.indexOf('\n',last),to=next<0?value.length:next;
  if(!outdent&&start===end&&!NOTE_LIST_MARKER.test(value.slice(from,to)))return replace(value,start,end,'  ');
  const lines=value.slice(from,to).split('\n');
  const firstLineIndex=value.slice(0,from).split('\n').length-1;
  const changes=lines.map(line=>outdent?-(line.match(/^(?: {1,2}|\t)/)?.[0].length||0):2);
  const text=lines.map((line,i)=>outdent?line.slice(-changes[i]):'  '+line).join('\n');
  const mid=replace(value,from,to,text,Math.max(from,start+changes[0]),Math.max(from,end+changes.reduce((a,b)=>a+b,0)));

  const seeds:{line:number;width:number;resetToOne?:boolean}[]=[];
  lines.forEach((line,i)=>{
    if(!NOTE_ORDERED_LINE.test(line)||changes[i]===0)return;
    const oldIndent=line.match(/^[ \t]*/)?.[0]||'';
    const oldWidth=indentWidth(oldIndent);
    const newWidth=outdent?Math.max(0,oldWidth-(line[0]==='\t'?2:-changes[i])):oldWidth+2;
    const lineIdx=firstLineIndex+i;
    seeds.push({line:lineIdx,width:newWidth,resetToOne:true});
    if(lineIdx>0)seeds.push({line:lineIdx-1,width:oldWidth});
    seeds.push({line:lineIdx+1,width:oldWidth});
  });
  if(seeds.length){
    const renumber=renumberOrderedListChanges(mid.value,seeds);
    if(renumber.length){
      return {
        value:applyNoteChanges(mid.value,renumber),
        start:shiftOffset(mid.start,renumber),
        end:shiftOffset(mid.end,renumber),
      };
    }
  }
  return mid;
}

export function continueNoteList(value:string,start:number,end:number):NoteEdit|null {
  const from=(start===0?0:value.lastIndexOf('\n',start-1)+1);
  const lineEndIdx=value.indexOf('\n',end);
  const lineEnd=lineEndIdx<0?value.length:lineEndIdx;
  const fullLine=value.slice(from,lineEnd);
  const match=NOTE_LIST_MARKER.exec(fullLine);
  if(!match)return null;
  const markerEnd=from+match[0].length;
  // A caret in the marker itself must keep normal Enter behavior.
  if(start<markerEnd)return null;
  const indent=match[1];
  const rawMarker=match[2];
  const orderedNum=match[3];
  const restAfterMarker=fullLine.slice(match[0].length);

  if(start===end&&!restAfterMarker.trim()){
    if(indent.length>0){
      const remove=indent.match(/(?: {1,2}|\t)$/)?.[0].length||0;
      const nextIndent=indent.slice(0,indent.length-remove);
      const nextMarker=orderedNum?'1. ':rawMarker.replace(/\[\s*[xX]?\s*\]/,'[ ]');
      const mid=replace(value,from,lineEnd,nextIndent+nextMarker);
      if(orderedNum){
        const lineIdx=value.slice(0,from).split('\n').length-1;
        const renumber=renumberOrderedListChanges(mid.value,[
          {line:lineIdx,width:indentWidth(nextIndent)},
          {line:lineIdx+1,width:indentWidth(indent),resetToOne:true},
        ]);
        if(renumber.length){
          return {
            value:applyNoteChanges(mid.value,renumber),
            start:shiftOffset(mid.start,renumber),
            end:shiftOffset(mid.end,renumber),
          };
        }
      }
      return mid;
    }
    return replace(value,from,lineEnd,'');
  }

  let prefix=rawMarker.replace(/\[\s*[xX]?\s*\]/,'[ ]');
  if(orderedNum)prefix=`${parseInt(orderedNum,10)+1}. `;
  const consumeEnd=end<lineEnd&&value[end]===' '&&start>markerEnd&&value[end-1]!==' '?end+1:end;
  const mid=replace(value,start,consumeEnd,'\n'+indent+prefix);
  if(orderedNum){
    const newLineIdx=mid.value.slice(0,mid.start).split('\n').length-1;
    const renumber=renumberOrderedListChanges(mid.value,[{line:newLineIdx,width:indentWidth(indent)}]);
    if(renumber.length){
      return {
        value:applyNoteChanges(mid.value,renumber),
        start:shiftOffset(mid.start,renumber),
        end:shiftOffset(mid.end,renumber),
      };
    }
  }
  return mid;
}

/** Match the Markdown renderer: headings inside fenced code are not document sections. */
export function noteHeadings(value:string){
  const result:{text:string;start:number;end:number;level:number}[]=[];let offset=0,fence='';
  for(const line of value.split('\n')){
    const marker=line.match(/^ {0,3}(`{3,}|~{3,})/);
    if(fence){if(new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(line))fence='';}
    else if(marker)fence=marker[1];
    else {const heading=line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*$/);if(heading)result.push({text:heading[2].replace(/\s+#+\s*$/,''),start:offset,end:offset+line.length,level:heading[1].length});}
    offset+=line.length+1;
  }
  return result;
}
